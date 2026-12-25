// Regenerates src/assemblyscript/presetFunctions.wasm.js from the published butterchurn bundle.
//
//   node vendor/butterchurn/tools/extract-preset-functions.mjs <path to butterchurn@3.0.0-beta.5/dist/butterchurn.js>
//
// The bundle embeds the compiled AssemblyScript helper module as a base64 string. This script
// copies that string unchanged, so the AssemblyScript toolchain is not needed to build SUBGRID.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXPECTED_BUNDLE_SHA256 = '2cb04a2d6ce9b84fbae3f9a5ce9261730b696997e0c91b5eff4e5a213f39f1d3';
const EXPECTED_MODULE_SHA256 = '5ec36b0a59811f90c4be8743975a3a9183a9ceb22c80d91e92bf4fdc360f3362';
const WASM_MAGIC_BASE64 = 'AGFzbQ';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

async function main() {
  const bundlePath = process.argv[2];
  if (!bundlePath) throw new Error('Pass the path to dist/butterchurn.js of butterchurn@3.0.0-beta.5.');
  const bundle = await readFile(bundlePath);
  const bundleHash = sha256(bundle);
  if (bundleHash !== EXPECTED_BUNDLE_SHA256) {
    throw new Error(`Unexpected bundle (sha256 ${bundleHash}). This script was written for butterchurn@3.0.0-beta.5.`);
  }

  const matches = [...bundle.toString('utf8').matchAll(new RegExp(`"(${WASM_MAGIC_BASE64}[A-Za-z0-9+/=]+)"`, 'g'))];
  if (matches.length !== 1) throw new Error(`Expected one embedded WebAssembly module, found ${matches.length}.`);
  const base64 = matches[0][1];
  const bytes = Buffer.from(base64, 'base64');
  const moduleHash = sha256(bytes);
  if (moduleHash !== EXPECTED_MODULE_SHA256) throw new Error(`Unexpected module (sha256 ${moduleHash}).`);
  if (!WebAssembly.validate(bytes)) throw new Error('The embedded module is not valid WebAssembly.');

  const lines = base64.match(/.{1,96}/g).map((line) => `  "${line}"`);
  const output = `// GENERATED FILE, do not edit. Regenerate with vendor/butterchurn/tools/extract-preset-functions.mjs.
//
// Compiled AssemblyScript helper module of butterchurn: the per-vertex equation loop and the
// save/restore of q, t and shape variables. Its source is presetFunctions.ts in this folder
// (AssemblyScript, upstream commit fbac2f6).
//
// The binary was not rebuilt. It is the module embedded in the published npm package
// butterchurn@3.0.0-beta.5, file dist/butterchurn.js (sha256 ${bundleHash}),
// copied unchanged: ${bytes.length} bytes, sha256 ${moduleHash}.
export const PRESET_FUNCTIONS_WASM_BASE64 = [
${lines.join(',\n')},
].join("");
`;
  const target = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'assemblyscript', 'presetFunctions.wasm.js');
  await writeFile(target, output, 'utf8');
  process.stdout.write(`Wrote ${target} (${bytes.length} bytes of WebAssembly).\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
