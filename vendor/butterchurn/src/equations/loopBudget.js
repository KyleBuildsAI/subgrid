/**
 * Presets come from anywhere and their equations run on the page's thread. eel-wasm ends a single
 * loop after 2^20 rounds, but nested loops multiply, and two of them already freeze the window for
 * half an hour. All loops of a preset therefore share one budget of rounds, refilled every tick:
 * when it is used up, the remaining loops of that tick do nothing and the preset runs on.
 */
export const LOOP_BUDGET_VAR = "sg_loop_budget";
export const LOOPS_PER_TICK = 1000000;
/** Init code runs once and may fill all of megabuf. */
export const LOOPS_AT_INIT = 8000000;

const COMMENT = /\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const LOOP_CALL = /(^|[^a-z0-9_.$])(loop|while)\s*\(/gi;

/** Index of the parenthesis that closes the one at `open`, and of the first comma between them. */
function findArguments(code, open) {
  let depth = 0;
  let comma = -1;
  for (let i = open; i < code.length; i++) {
    const char = code[i];
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") {
      depth -= 1;
      if (depth === 0) return { close: i, comma };
    } else if (char === "," && depth === 1 && comma < 0) comma = i;
  }
  return null;
}

function limit(code) {
  let result = "";
  let rest = 0;
  LOOP_CALL.lastIndex = 0;
  for (let match = LOOP_CALL.exec(code); match; match = LOOP_CALL.exec(code)) {
    const open = LOOP_CALL.lastIndex - 1;
    const found = findArguments(code, open);
    // Unbalanced code is left to the compiler, which refuses it.
    if (!found) break;
    const spend = `${LOOP_BUDGET_VAR} = ${LOOP_BUDGET_VAR} - 1;`;
    if (match[2].toLowerCase() === "loop") {
      if (found.comma < 0) continue;
      const count = limit(code.slice(open + 1, found.comma));
      const body = limit(code.slice(found.comma + 1, found.close));
      result += `${code.slice(rest, open + 1)}max(0, min(${count}, ${LOOP_BUDGET_VAR})), ${spend} ${body}`;
    } else {
      const body = limit(code.slice(open + 1, found.close));
      result += `${code.slice(rest, open + 1)}${spend} if(above(${LOOP_BUDGET_VAR}, 0), ${body}, 0)`;
    }
    rest = found.close;
    LOOP_CALL.lastIndex = found.close;
  }
  return result + code.slice(rest);
}

/** The same equations with every loop drawing on the shared budget. */
export function limitLoops(code) {
  if (code.toLowerCase().includes(LOOP_BUDGET_VAR)) {
    throw new Error(`Preset equations must not use the name ${LOOP_BUDGET_VAR}.`);
  }
  LOOP_CALL.lastIndex = 0;
  if (!LOOP_CALL.test(code)) return code;
  return limit(code.replace(COMMENT, " "));
}
