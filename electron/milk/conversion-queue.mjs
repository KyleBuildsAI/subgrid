// Runs preset conversions on worker threads, so the calling thread only ever posts a message
// and receives a string.
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const WORKER_FILE = fileURLToPath(new URL('./convert-worker.mjs', import.meta.url));
/** A conversion normally takes 10 to 30 ms; one that runs this long is stuck in the shader parser. */
const JOB_TIMEOUT_MS = 15000;
/** The workers hold the parser's WebAssembly memory, so they are released once conversions stop. */
const IDLE_SHUTDOWN_MS = 30000;

/** A failure of the converter itself, not a verdict on the preset: the same preset may convert next time. */
function transientError(message) {
  return Object.assign(new Error(message), { transient: true });
}

const logStopFailure = (error) => console.warn('[subgrid] preset converter did not stop cleanly:', error.message);

export class ConversionQueue {
  /** One entry per worker thread: the worker (started on first use) and the job it is running. */
  #slots;
  #waiting = [];
  #nextJob = 1;
  #idleTimer = null;
  #disposed = false;

  /** @param {{ workers?: number }} [options] how many conversions may run at the same time */
  constructor({ workers = 1 } = {}) {
    this.#slots = Array.from({ length: Math.max(1, workers) }, () => ({ worker: null, job: null }));
  }

  /**
   * @param {string} text .milk text
   * @param {Record<string, readonly [number, number]>} textureSizes
   * @param {{ urgent?: boolean }} [options] urgent jobs run before queued background jobs
   * @returns {Promise<string>} the MilkPresetBody as JSON text; rejects with the converter's message, or with an
   *   error marked `transient` when the converter went away before it reached a verdict
   */
  convert(text, textureSizes, options = {}) {
    if (this.#disposed) return Promise.reject(transientError('The preset converter has shut down.'));
    return new Promise((resolve, reject) => {
      const job = { id: this.#nextJob, text, textureSizes, resolve, reject, timer: null };
      this.#nextJob += 1;
      if (options.urgent) this.#waiting.unshift(job);
      else this.#waiting.push(job);
      this.#pump();
    });
  }

  /** Stops the workers. Jobs that have not finished reject with a transient error. */
  async dispose() {
    this.#disposed = true;
    clearTimeout(this.#idleTimer);
    const stopped = transientError('The preset converter has shut down.');
    for (const job of this.#waiting.splice(0)) job.reject(stopped);
    for (const slot of this.#slots) this.#finish(slot, (job) => job.reject(stopped));
    await this.#stopWorkers();
  }

  #pump() {
    while (this.#waiting.length > 0) {
      // A slot whose worker is already running is preferred, so occasional requests keep to one thread.
      const slot = this.#slots.find((candidate) => !candidate.job && candidate.worker) ?? this.#slots.find((candidate) => !candidate.job);
      if (!slot) return;
      clearTimeout(this.#idleTimer);
      const job = this.#waiting.shift();
      slot.job = job;
      const worker = slot.worker ?? this.#startWorker(slot);
      worker.ref();
      job.timer = setTimeout(() => this.#abandon(slot, job), JOB_TIMEOUT_MS);
      worker.postMessage({ job: job.id, text: job.text, textureSizes: job.textureSizes });
    }
  }

  #startWorker(slot) {
    const worker = new Worker(WORKER_FILE);
    worker.on('message', (message) => {
      if (worker !== slot.worker || message.job !== slot.job?.id) return;
      this.#finish(slot, (job) => (typeof message.json === 'string' ? job.resolve(message.json) : job.reject(new Error(message.error))));
    });
    worker.on('error', (error) => this.#workerGone(slot, worker, `The preset converter failed: ${error.message}`));
    worker.on('exit', () => this.#workerGone(slot, worker, 'The preset converter stopped unexpectedly.'));
    slot.worker = worker;
    return worker;
  }

  /** Settles the job of a slot and moves on to the next one. */
  #finish(slot, settle) {
    const job = slot.job;
    if (!job) return;
    slot.job = null;
    clearTimeout(job.timer);
    settle(job);
    if (this.#disposed) return;
    this.#pump();
    // An idle worker must not keep a script or a test run alive.
    if (!slot.job) slot.worker?.unref();
    if (this.#slots.some((candidate) => candidate.job)) return;
    this.#idleTimer = setTimeout(() => this.#stopWorkers().catch(logStopFailure), IDLE_SHUTDOWN_MS);
    this.#idleTimer.unref();
  }

  #workerGone(slot, worker, message) {
    if (worker !== slot.worker) return;
    slot.worker = null;
    this.#finish(slot, (job) => job.reject(transientError(message)));
  }

  /** A job that never answers takes its worker with it; the slot starts a fresh one for the next job. */
  #abandon(slot, job) {
    if (job !== slot.job) return;
    const worker = slot.worker;
    slot.worker = null;
    worker?.terminate().catch(logStopFailure);
    this.#finish(slot, (stuck) => stuck.reject(new Error('The conversion did not finish.')));
  }

  async #stopWorkers() {
    const workers = this.#slots.map((slot) => slot.worker).filter(Boolean);
    for (const slot of this.#slots) slot.worker = null;
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}
