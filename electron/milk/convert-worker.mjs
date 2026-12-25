// Worker thread behind ConversionQueue. The shader parser instantiates a WebAssembly module on
// every call and runs synchronously (about 90 ms the first time, 10 to 30 ms afterwards), which is
// too long for the shell's main thread.
import { parentPort } from 'node:worker_threads';
import { convertMilk } from './convert.mjs';

parentPort.on('message', async ({ job, text, textureSizes }) => {
  try {
    const body = await convertMilk(text, { textureSizes });
    parentPort.postMessage({ job, json: JSON.stringify(body) });
  } catch (error) {
    parentPort.postMessage({ job, error: error instanceof Error ? error.message : String(error) });
  }
});
