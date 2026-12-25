# eel-wasm, vendored for SUBGRID

Upstream: https://github.com/captbaritone/eel-wasm, npm package `eel-wasm@0.0.17`, by Jordan Eldredge.
Licence: MIT, as stated in its `package.json` (the package has no licence file; `LICENSE` here is the
standard text with the author's name). `index.js` is the published `dist/index.js` with one change.

## Changed

- **Loops with a count below one.** The jump that skips such a loop left one block too many (`br_if 1`
  instead of `br_if 0` in the code for `loop`). Inside another loop it started that loop again without
  counting, which froze the window for good. At the top level it skipped the rest of the equations, and
  inside `if()` the preset did not compile.
