import { compileModule } from "../../../eel-wasm/index.js";

// Parsing and emitting a large EEL script is synchronous. Only the bytecode leaves this worker.
self.onmessage = ({ data: { id, source } }) => {
  try {
    const binary = compileModule(source);
    self.postMessage({ id, binary }, [binary.buffer]);
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
