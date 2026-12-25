// Source-level pre-pass that makes MilkDrop HLSL digestible by hlslparser-js 0.1.1.
//
// hlslparser-js mis-parses the second binary operator of an operator chain: `uv * 2.0 + 0.5`
// comes out as `bvec2(uv * vec2(2.0)) && bvec2(0.5)`. Explicit parentheses avoid the defect, so
// every binary expression is rewritten with its own pair. The pass is lexical and structural;
// it never needs type information.

const MULTI_CHAR_OPERATORS = [
  '<<=', '>>=', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '==', '!=', '<=', '>=', '&&', '||', '<<', '>>',
];
const BINARY_PRECEDENCE = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7,
  '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
};
const ASSIGNMENT_OPERATORS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
const PREFIX_OPERATORS = new Set(['-', '+', '!', '~', '++', '--']);
const STATEMENT_KEYWORDS = new Set(['if', 'for', 'while', 'do', 'else', 'return', 'discard', 'break', 'continue']);
const TYPE_WORD = /^(?:float|half|double|int|uint|bool|void|vec|sampler)(?:[1-4](?:x[1-4])?)?$|^float[1-4]x[1-4]$/;
const NUMBER = /(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)[fFhHuUlL]?)/y;
const IDENTIFIER = /[A-Za-z_]\w*/y;
const CLOSERS = { '(': ')', '[': ']', '{': '}' };
const VECTOR_CONSTRUCTOR = /^(?:float|half|double)([234])$/;
/** Identity functions (one per vector size) that shader-convert.mjs defines when the pre-pass used them. */
export const KEEP_FUNCTION = 'md_keep';

/** MilkDrop's include.fx helper macros, expanded here instead of by the hlslparser-js preprocessor. */
const HELPER_CALLS = {
  GetMain: (arg) => `(tex2D(sampler_main, ${arg}).xyz)`,
  GetPixel: (arg) => `(tex2D(sampler_main, ${arg}).xyz)`,
  GetBlur1: (arg) => `((tex2D(sampler_blur1, ${arg}).xyz * scale1) + bias1)`,
  GetBlur2: (arg) => `((tex2D(sampler_blur2, ${arg}).xyz * scale2) + bias2)`,
  GetBlur3: (arg) => `((tex2D(sampler_blur3, ${arg}).xyz * scale3) + bias3)`,
  lum: (arg) => `dot(${arg}, float3(0.32, 0.49, 0.29))`,
};

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isOperator = (item, value) => Boolean(item) && item.type === 'op' && item.value === value;
const isGroup = (item, open) => Boolean(item) && item.type === 'group' && item.open === open;

/**
 * hlslparser-js prints float literals with six decimals, so 0.0000152 would come out as 0.000015
 * and 1e-7 as 0.000000. Small or exponent literals become an exact ratio of two printable numbers.
 */
export function preciseLiteral(literal) {
  const match = /^(\d*)\.?(\d*)(?:[eE]([-+]?\d+))?[fFhH]?$/.exec(literal);
  if (!match || /^0[xX]/.test(literal)) return literal;
  const integerPart = match[1] || '';
  const fractionPart = match[2] || '';
  const exponent = match[3] ? Number(match[3]) : 0;
  const significantFraction = fractionPart.replace(/0+$/, '');
  if (!match[3] && significantFraction.length <= 6) return literal.replace(/[fFhH]$/, '');
  const digits = (integerPart + significantFraction).replace(/^0+(?=\d)/, '') || '0';
  const scale = exponent - significantFraction.length;
  if (digits.length > 15) return literal.replace(/[fFhH]$/, '');
  if (scale >= 0) return scale === 0 ? `${digits}.0` : `(${digits}.0 * 1${'0'.repeat(scale)}.0)`;
  return `(${digits}.0 / 1${'0'.repeat(-scale)}.0)`;
}

function matchAt(pattern, text, index) {
  pattern.lastIndex = index;
  const match = pattern.exec(text);
  return match ? match[0] : null;
}

/** Splits shader text into number, identifier, operator and preprocessor-line tokens; comments are dropped. */
export function tokenize(text) {
  const tokens = [];
  let index = 0;
  let atLineStart = true;
  while (index < text.length) {
    const char = text[index];
    if (char === '\n') {
      atLineStart = true;
      index += 1;
      continue;
    }
    if (char === ' ' || char === '\t' || char === '\r') {
      index += 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      index = end === -1 ? text.length : end + 2;
      continue;
    }
    if (char === '#' && atLineStart) {
      let end = index;
      while (end < text.length && text[end] !== '\n') {
        if (text[end] === '\\' && text[end + 1] === '\n') end += 1;
        end += 1;
      }
      const line = text.slice(index, end).replace(/\\\r?\n/g, ' ').replace(/\/\/.*$/, '').trimEnd();
      tokens.push({ type: 'pp', value: line });
      index = end;
      continue;
    }
    atLineStart = false;
    const number = /\d/.test(char) || char === '.' ? matchAt(NUMBER, text, index) : null;
    if (number) {
      tokens.push({ type: 'num', value: number });
      index += number.length;
      continue;
    }
    const identifier = matchAt(IDENTIFIER, text, index);
    if (identifier) {
      tokens.push({ type: 'id', value: identifier });
      index += identifier.length;
      continue;
    }
    const operator = MULTI_CHAR_OPERATORS.find((candidate) => text.startsWith(candidate, index)) ?? char;
    tokens.push({ type: 'op', value: operator });
    index += operator.length;
  }
  return tokens;
}

/** Groups bracketed runs into nested nodes. Unbalanced closers are ignored, as hlslparser-js will report them. */
function nest(tokens) {
  const root = { type: 'group', open: '', close: '', items: [] };
  const stack = [root];
  for (const token of tokens) {
    const top = stack[stack.length - 1];
    if (token.type === 'op' && hasOwn(CLOSERS, token.value)) {
      const group = { type: 'group', open: token.value, close: CLOSERS[token.value], items: [] };
      top.items.push(group);
      stack.push(group);
    } else if (token.type === 'op' && (token.value === ')' || token.value === ']' || token.value === '}')) {
      if (stack.length > 1) stack.pop();
    } else {
      top.items.push(token);
    }
  }
  return root;
}

function splitTopLevel(items, separators) {
  const parts = [[]];
  const used = [];
  for (const item of items) {
    if (item.type === 'op' && separators.includes(item.value)) {
      used.push(item.value);
      parts.push([]);
    } else {
      parts[parts.length - 1].push(item);
    }
  }
  return { parts, used };
}

function isCastGroup(item) {
  return isGroup(item, '(') && item.items.length === 1 && item.items[0].type === 'id' && TYPE_WORD.test(item.items[0].value);
}

function stripOuterParens(text) {
  if (!text.startsWith('(') || !text.endsWith(')')) return text;
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')') {
      depth -= 1;
      if (depth === 0 && index < text.length - 1) return text;
    }
  }
  return text;
}

/** Re-emits a nested token tree with every binary operation parenthesised. */
class Emitter {
  /** @param {Record<string, (arg: string) => string>} helperCalls names that expand like MilkDrop's helper macros */
  constructor(helperCalls) {
    this.helperCalls = helperCalls;
  }

  statements(items) {
    const { parts, used } = splitTopLevel(items, [';', ',']);
    let out = '';
    parts.forEach((part, index) => {
      out += this.run(part);
      if (index < used.length) out += used[index] === ';' ? ';\n' : ', ';
    });
    return out;
  }

  /** Contents of ( ) or [ ]: comma or semicolon separated expressions. */
  list(group) {
    const { parts, used } = splitTopLevel(group.items, [',', ';']);
    let out = '';
    parts.forEach((part, index) => {
      out += this.run(part);
      if (index < used.length) out += `${used[index]} `;
    });
    return group.open + out + group.close;
  }

  block(group) {
    return `{\n${this.statements(group.items)}}\n`;
  }

  /** A run of items that contains no top-level ';' or ','. */
  run(items) {
    let out = '';
    let index = 0;
    while (index < items.length) {
      const item = items[index];
      const next = items[index + 1];
      if (item.type === 'pp') {
        out += `\n${item.value}\n`;
        index += 1;
        continue;
      }
      if (isGroup(item, '{')) {
        out += this.block(item);
        index += 1;
        continue;
      }
      if (item.type === 'id' && STATEMENT_KEYWORDS.has(item.value)) {
        out += `${item.value} `;
        index += 1;
        const takesCondition = item.value === 'if' || item.value === 'for' || item.value === 'while';
        if (takesCondition && isGroup(items[index], '(')) {
          out += `${this.list(items[index])} `;
          index += 1;
        }
        continue;
      }
      // Declaration prefix: a run of identifiers followed by another identifier (`static const float3 name`).
      if (item.type === 'id' && next && next.type === 'id') {
        out += `${item.value} `;
        index += 1;
        continue;
      }
      // Semantic annotations such as `: TEXCOORD0`.
      if (isOperator(item, ':') && next && next.type === 'id') {
        out += `: ${next.value} `;
        index += 2;
        continue;
      }
      const expression = this.assignment(items, index);
      if (expression && expression.next > index) {
        out += `${stripOuterParens(expression.text)} `;
        index = expression.next;
        continue;
      }
      out += `${item.type === 'group' ? this.list(item) : item.value} `;
      index += 1;
    }
    return out.trim();
  }

  /** One primary with its prefix operators, casts and postfix chain. Returns { text, next } or null. */
  primary(items, start) {
    let index = start;
    let prefix = '';
    for (;;) {
      const item = items[index];
      const after = items[index + 1];
      if (item && item.type === 'op' && PREFIX_OPERATORS.has(item.value)) {
        prefix += item.value;
        index += 1;
        continue;
      }
      const castApplies = after && !(after.type === 'op' && !PREFIX_OPERATORS.has(after.value) && !isGroup(after, '('));
      if (isCastGroup(item) && castApplies) {
        prefix += `(${item.items[0].value})`;
        index += 1;
        continue;
      }
      break;
    }
    const base = items[index];
    if (!base) return null;
    let text;
    if (base.type === 'id' && hasOwn(this.helperCalls, base.value) && isGroup(items[index + 1], '(')) {
      text = this.helperCalls[base.value](this.list(items[index + 1]));
      index += 1;
    } else if (base.type === 'num') {
      text = preciseLiteral(base.value);
    } else if (base.type === 'id') {
      text = base.value;
    } else if (isGroup(base, '(')) {
      text = this.list(base);
    } else if (isGroup(base, '{')) {
      text = `{${this.list({ open: '', close: '', items: base.items })}}`;
    } else {
      return null;
    }
    index += 1;
    for (;;) {
      const item = items[index];
      const after = items[index + 1];
      if (isGroup(item, '(') && base.type === 'id') {
        const constructorSize = text === base.value ? VECTOR_CONSTRUCTOR.exec(base.value)?.[1] : undefined;
        text += this.list(item);
        index += 1;
        // hlslparser-js takes a parenthesis that opens on a constructor for a cast, so `(float3(a, b, c).zyx * k)`
        // does not parse. A swizzled or indexed constructor is passed through an identity function instead.
        const next = items[index];
        if (constructorSize && (isOperator(next, '.') || isGroup(next, '['))) text = `${KEEP_FUNCTION}${constructorSize}(${text})`;
      } else if (isGroup(item, '[')) {
        text += this.list(item);
        index += 1;
      } else if (isOperator(item, '.') && after && after.type === 'id') {
        text += `.${after.value}`;
        index += 2;
      } else if (isOperator(item, '++') || isOperator(item, '--')) {
        text += item.value;
        index += 1;
      } else {
        break;
      }
    }
    if (prefix) text = `(${prefix}${text})`;
    return { text, next: index };
  }

  /** Precedence climbing; every binary node is emitted with its own parentheses. */
  binary(items, start, minPrecedence) {
    let left = this.primary(items, start);
    if (!left) return null;
    for (;;) {
      const operator = items[left.next];
      if (!operator || operator.type !== 'op') break;
      const precedence = BINARY_PRECEDENCE[operator.value];
      if (!precedence || precedence < minPrecedence) break;
      const right = this.binary(items, left.next + 1, precedence + 1);
      if (!right) break;
      // HLSL `%` on floats is fmod; hlslparser-js would emit an integer modulo.
      const text = operator.value === '%' ? `fmod(${left.text}, ${right.text})` : `(${left.text} ${operator.value} ${right.text})`;
      left = { text, next: right.next };
    }
    return left;
  }

  ternary(items, start) {
    const condition = this.binary(items, start, 1);
    if (!condition) return null;
    if (!isOperator(items[condition.next], '?')) return condition;
    const whenTrue = this.assignment(items, condition.next + 1);
    if (!whenTrue || !isOperator(items[whenTrue.next], ':')) return condition;
    const whenFalse = this.assignment(items, whenTrue.next + 1);
    if (!whenFalse) return condition;
    return { text: `(${condition.text} ? ${whenTrue.text} : ${whenFalse.text})`, next: whenFalse.next };
  }

  assignment(items, start) {
    const left = this.ternary(items, start);
    if (!left) return null;
    const operator = items[left.next];
    if (operator && operator.type === 'op' && ASSIGNMENT_OPERATORS.has(operator.value)) {
      const right = this.assignment(items, left.next + 1);
      if (right) return { text: `${left.text} ${operator.value} ${right.text}`, next: right.next };
    }
    return left;
  }

  define(line) {
    const match = /^#\s*define\s+([A-Za-z_]\w*)(\([^)]*\))?\s*(.*)$/.exec(line);
    if (!match) return line;
    const body = match[3].trim();
    if (!body) return line;
    const rewritten = this.statements(nest(tokenize(body)).items).replace(/\s*\n\s*/g, ' ').trim();
    return `#define ${match[1]}${match[2] || ''} ${rewritten}`;
  }
}

function renameIdentifiers(tokens, renames) {
  tokens.forEach((token, index) => {
    if (token.type !== 'id' || !hasOwn(renames, token.value)) return;
    if (isOperator(tokens[index - 1], '.')) return;
    token.value = renames[token.value];
  });
}

function renameInLine(line, renames) {
  let renamed = line;
  for (const [from, to] of Object.entries(renames)) {
    renamed = renamed.replace(new RegExp(`(?<![.\\w])${from}(?!\\w)`, 'g'), to);
  }
  return renamed;
}

/**
 * Names from `candidates` that the shader writes to (`name = ...`, `name.xy *= ...`, `name++`).
 * @param {string} text
 * @param {Set<string>} candidates
 * @returns {Set<string>}
 */
export function findAssigned(text, candidates) {
  const tokens = tokenize(text);
  const assigned = new Set();
  tokens.forEach((token, index) => {
    if (token.type !== 'id' || !candidates.has(token.value)) return;
    if (isOperator(tokens[index - 1], '.')) return;
    let cursor = index + 1;
    if (isOperator(tokens[cursor], '.') && tokens[cursor + 1] && tokens[cursor + 1].type === 'id') cursor += 2;
    const next = tokens[cursor];
    if (next && next.type === 'op' && (ASSIGNMENT_OPERATORS.has(next.value) || next.value === '++' || next.value === '--')) {
      assigned.add(token.value);
    }
  });
  return assigned;
}

/**
 * Rewrites HLSL so that every binary operation carries explicit parentheses, expands MilkDrop's
 * helper macros, replaces `%` with fmod and keeps small float literals exact.
 * @param {string} text HLSL source
 * @param {Record<string, string>} [renames] identifiers to rename (member accesses are left alone)
 * @returns {string}
 */
export function parenthesize(text, renames = {}) {
  // `#define MyGet GetPixel` makes MyGet(...) an alias of a helper macro.
  const helperCalls = { ...HELPER_CALLS };
  const tokens = tokenize(text).filter((token) => {
    if (token.type !== 'pp') return true;
    const alias = /^#\s*define\s+([A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*$/.exec(token.value);
    if (!alias || !hasOwn(HELPER_CALLS, alias[2])) return true;
    helperCalls[alias[1]] = HELPER_CALLS[alias[2]];
    return false;
  });
  const emitter = new Emitter(helperCalls);
  renameIdentifiers(tokens, renames);
  for (const token of tokens) {
    if (token.type === 'pp') token.value = emitter.define(renameInLine(token.value, renames));
  }
  return emitter.statements(nest(tokens).items);
}
