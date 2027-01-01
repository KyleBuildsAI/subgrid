// A generator yields between bounded pieces of CPU work. Share the result
// across renderers without scheduling any work during module evaluation.
const SLICE_MS = 3;

function scheduleSlice(job: () => void, delay = 0) {
  const scheduler = (globalThis as { scheduler?: { postTask(cb: () => void, options: { delay: number }): Promise<void> } }).scheduler;
  if (scheduler) void scheduler.postTask(job, { delay });
  else setTimeout(job, delay);
}

// Wait a little between submissions. A chain of ready tasks can otherwise
// run ahead of both animation frames and an already-pending timer.
export function nextSubmission(): Promise<void> {
  return new Promise<void>(resume => scheduleSlice(resume, 8));
}

export function sceneModel<T extends object>(build: () => Generator<void, T>) {
  let model: T | undefined;
  let work: Generator<void, T> | undefined;
  let pending: Promise<void> | undefined;

  function advance(deadline: number) {
    if (model) return model;
    const steps = work ??= build();
    try {
      do {
        const step = steps.next();
        if (step.done) {
          work = undefined;
          return model = step.value;
        }
      } while (performance.now() < deadline);
    } catch (error) {
      work = undefined;
      throw error;
    }
  }

  function prepare(): Promise<void> {
    if (model) return Promise.resolve();
    return pending ??= new Promise<void>((resolve, reject) => {
      function slice() {
        try {
          if (advance(performance.now() + SLICE_MS)) resolve();
          else scheduleSlice(slice);
        } catch (error) {
          pending = undefined;
          reject(error);
        }
      }
      scheduleSlice(slice);
    });
  }

  // Playback awaits prepare(). Synchronous geometry inspections can also
  // construct the scene directly or finish work started by a second view.
  return { prepare, get: () => advance(Infinity)! };
}
