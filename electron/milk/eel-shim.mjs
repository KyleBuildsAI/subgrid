// Equation text is passed on to the engine as written, with one exception: eel-wasm, the compiler
// the engine uses for it, has no memcpy(). The call is rewritten into the loop it stands for.

const CALL = /\bmemcpy\s*\(/gi;

/** Splits the text between a call's parentheses at its top-level commas. Returns null when they do not close. */
function readArguments(code, start) {
  const parts = [''];
  let depth = 0;
  for (let index = start; index < code.length; index += 1) {
    const char = code[index];
    if (char === '(') depth += 1;
    if (char === ')') {
      if (depth === 0) return { parts: parts.map((part) => part.trim()), end: index + 1 };
      depth -= 1;
    }
    if (char === ',' && depth === 0) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return null;
}

/**
 * memcpy(dest, source, length) copies megabuf entries and allows the ranges to overlap, so the copy
 * runs from whichever end keeps the source intact. Like the original, the expression yields dest.
 */
function copyLoop(dest, source, length) {
  return (
    `(mcpy_d = (${dest}); mcpy_s = (${source}); mcpy_n = (${length}); mcpy_i = 0; ` +
    'loop(mcpy_n, mcpy_k = if(below(mcpy_d, mcpy_s), mcpy_i, mcpy_n - 1 - mcpy_i); ' +
    'megabuf(mcpy_d + mcpy_k) = megabuf(mcpy_s + mcpy_k); mcpy_i = mcpy_i + 1); mcpy_d)'
  );
}

/**
 * @param {string} code EEL as stored in the preset
 * @returns {string} the same code with every memcpy() call replaced; text without one is returned unchanged
 */
export function shimEel(code) {
  let result = '';
  let cursor = 0;
  CALL.lastIndex = 0;
  for (let match = CALL.exec(code); match; match = CALL.exec(code)) {
    const call = readArguments(code, CALL.lastIndex);
    // Anything that is not a three-argument call is left for the engine to report.
    if (!call || call.parts.length !== 3) continue;
    result += code.slice(cursor, match.index) + copyLoop(...call.parts.map(shimEel));
    cursor = call.end;
    CALL.lastIndex = call.end;
  }
  return result + code.slice(cursor);
}
