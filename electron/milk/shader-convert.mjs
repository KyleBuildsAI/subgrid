// MilkDrop warp / composite HLSL -> butterchurn "shader_body" GLSL, fully local:
// source pre-pass (hlsl-prepass.mjs) + hlslparser-js (WASM) + a post-pass that fits the
// shader template of butterchurn 3.
import hlslparser from 'hlslparser-js';
import { findAssigned, KEEP_FUNCTION, parenthesize, tokenize } from './hlsl-prepass.mjs';
import { textureNameOf } from './preset-keys.mjs';

const ENTRY_POINT = 'main_shader_sentinel';
const PARSER_FAILURES = new Set(['parsing failed', 'code generation failed']);
const MAX_MESSAGE_LENGTH = 200;

/** Samplers the butterchurn template declares itself. */
const NATIVE_SAMPLERS = [
  'main', 'fw_main', 'fc_main', 'pw_main', 'pc_main', 'blur1', 'blur2', 'blur3',
  'noise_lq', 'noise_lq_lite', 'noise_mq', 'noise_hq', 'pw_noise_lq', 'noisevol_lq', 'noisevol_hq',
];
const VOLUME_SAMPLERS = new Set(['noisevol_lq', 'noisevol_hq']);
/** Built-in textures; a filter/wrap prefix on one of these that the template lacks falls back to the plain sampler. */
const BUILTIN_TEXTURES = new Set(['main', 'blur1', 'blur2', 'blur3', 'noise_lq', 'noise_lq_lite', 'noise_mq', 'noise_hq', 'noisevol_lq', 'noisevol_hq']);

/** MilkDrop names that are locals of main() in the butterchurn template; the shader sees them through globals. */
const LOCAL_RENAMES = { rad: '_md_rad', ang: '_md_ang', uv_orig: '_md_uv_orig', hue_shader: '_md_hue_shader' };

/** Globals the template already provides as uniforms or #defines; they are dropped from the output header. */
const FLOAT4_GLOBALS = [
  'texsize_noise_lq', 'texsize_noise_mq', 'texsize_noise_hq', 'texsize_noise_lq_lite', 'texsize_noisevol_lq', 'texsize_noisevol_hq',
  '_qa', '_qb', '_qc', '_qd', '_qe', '_qf', '_qg', '_qh',
  'slow_roam_cos', 'roam_cos', 'slow_roam_sin', 'roam_sin', 'rand_preset', 'rand_frame', 'texsize', 'aspect',
];
const FLOAT_GLOBALS = [
  'blur1_min', 'blur1_max', 'blur2_min', 'blur2_max', 'blur3_min', 'blur3_max',
  'scale1', 'scale2', 'scale3', 'bias1', 'bias2', 'bias3',
  'time', 'frame', 'fps', 'bass', 'mid', 'treb', 'vol', 'bass_att', 'mid_att', 'treb_att', 'vol_att',
  ...Array.from({ length: 32 }, (_unused, index) => `q${index + 1}`),
];
const PROVIDED_GLOBALS = new Set([...FLOAT4_GLOBALS, ...FLOAT_GLOBALS]);

/** Globals MilkDrop offers that the template lacks for a stage: kept as plain globals with a neutral value. */
const STAGE_DEFAULTS = { warp: { progress: '0.0' }, comp: { progress: '0.0', decay: '1.0' } };

/** Functions hlslparser-js does not know, supplied in terms of ones it does. */
const MISSING_FUNCTIONS = [
  '#define fwidth(x) (abs(ddx(x)) + abs(ddy(x)))',
  '#define ldexp(x,e) ((x) * exp2(e))',
  '#define log10(x) (log(x) * 0.4342945)',
  '#define tex2d tex2D',
  '#define tex3d tex3D',
  '#define round(x) floor((x) + 0.5)',
  '#define refract md_refract',
  '#define faceforward md_faceforward',
  'float3 md_refract(float3 i, float3 n, float eta) { float d = dot(n, i); float k = 1.0 - ((eta * eta) * (1.0 - (d * d))); float3 r = float3(0.0, 0.0, 0.0); if (k >= 0.0) { r = (eta * i) - (((eta * d) + sqrt(k)) * n); } return r; }',
  'float3 md_faceforward(float3 n, float3 i, float3 ng) { float3 r = n; if (dot(ng, i) >= 0.0) { r = -n; } return r; }',
];

const DEFAULT_TEXTURE_SIZE = [256, 256];
const GLSL_VALUE_TYPE = '(float|int|bool|vec[234]|ivec[234]|bvec[234]|mat[234])';
const PLAIN_GLOBAL = new RegExp(`^(?:const )?${GLSL_VALUE_TYPE} (\\w+);$`);
const INITIALISED_GLOBAL = new RegExp(`^(const )?${GLSL_VALUE_TYPE} (\\w+ = .*);$`);

/** Removes comments while keeping line breaks, so line-anchored patterns still work. */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, '')).replace(/\/\/[^\n]*/g, '');
}

/** Splits MilkDrop shader text into what precedes `shader_body` and the statements inside its braces. */
export function splitShader(text) {
  const index = text.indexOf('shader_body');
  if (index === -1) return { header: '', body: text };
  const after = text.slice(index);
  const first = after.indexOf('{');
  const last = after.lastIndexOf('}');
  return { header: text.slice(0, index), body: after.slice(first + 1, last) };
}

/**
 * Finds sampler declarations in the header and removes them. A declaration may go through a macro:
 * `#define sampler_pic sampler_cells` (or `#define PIC sampler_cells`) followed by `sampler2D sampler_pic;`
 * (or `sampler PIC;`) declares sampler_cells.
 */
function collectSamplers(header) {
  const alias = {};
  for (const define of header.matchAll(/^[ \t]*#\s*define\s+(\w+)\s+(sampler_\w+)\s*$/gm)) alias[define[1]] = define[2];
  const declared = [];
  const stripped = header.replace(/\b(?:uniform\s+)?(?:sampler2D|sampler3D|sampler|texture)\s+(\w+)\s*;/gi, (declaration, name) => {
    let resolved = name;
    for (let hops = 0; hops < 4 && alias[resolved]; hops += 1) resolved = alias[resolved];
    if (!/^sampler_/i.test(resolved)) return declaration;
    declared.push(resolved.slice('sampler_'.length));
    return '';
  });
  return { declared, header: stripped };
}

/**
 * Wraps a MilkDrop shader into a complete HLSL program hlslparser-js accepts.
 * @param {string} shaderText
 * @param {'warp' | 'comp'} stage
 * @param {Record<string, readonly [number, number]>} textureSizes pixel sizes by texture name (lower case)
 */
export function buildHlsl(shaderText, stage, textureSizes) {
  const parts = splitShader(shaderText);
  const { declared, header } = collectSamplers(stripComments(parts.header));

  const renames = { ...LOCAL_RENAMES };
  const userSamplers = [];
  const builtinAliases = [];
  for (const name of declared) {
    const lower = name.toLowerCase();
    if (NATIVE_SAMPLERS.includes(lower)) continue;
    const texture = textureNameOf(name);
    if (BUILTIN_TEXTURES.has(texture)) {
      builtinAliases.push([name, texture]);
      continue;
    }
    // Sampler names are emitted in lower case so the engine can match them to texture files without regard to case.
    if (name !== lower) renames[`sampler_${name}`] = `sampler_${lower}`;
    if (!userSamplers.includes(lower)) userSamplers.push(lower);
  }

  const lines = ['#define M_PI 3.14159265359', '#define M_PI_2 6.28318530718', '#define M_INV_PI_2 0.159154943091895'];
  for (const name of NATIVE_SAMPLERS) lines.push(`uniform ${VOLUME_SAMPLERS.has(name) ? 'sampler3D' : 'sampler2D'} sampler_${name};`);
  for (const name of userSamplers) lines.push(`uniform sampler2D sampler_${name};`);
  for (const [name, texture] of builtinAliases) lines.push(`#define sampler_${name} sampler_${texture}`);
  for (const name of FLOAT4_GLOBALS) lines.push(`float4 ${name};`);
  for (const name of FLOAT_GLOBALS) lines.push(`float ${name};`);
  for (const name of Object.keys(STAGE_DEFAULTS[stage])) lines.push(`float ${name};`);
  lines.push('float _md_rad;', 'float _md_ang;', 'float2 _md_uv_orig;', 'float3 _md_hue_shader;');

  // The template exposes these as uniforms (q1..q32 as #defines onto uniforms); a shader that writes to one gets a private copy.
  const copies = [];
  for (const name of findAssigned(`${header}\n${parts.body}`, PROVIDED_GLOBALS)) {
    renames[name] = `_md_${name}`;
    lines.push(`${FLOAT4_GLOBALS.includes(name) ? 'float4' : 'float'} _md_${name};`);
    copies.push(`_md_${name} = ${name};`);
  }
  lines.push(...MISSING_FUNCTIONS);

  const program = `${header}\nfloat4 ${ENTRY_POINT} (float2 uv : TEXCOORD0) : COLOR0\n{\nfloat3 ret;\n${parts.body}\nreturn float4(ret, 1.0);\n}\n`;
  const rewritten = parenthesize(program, renames);
  for (const size of ['2', '3', '4']) {
    if (rewritten.includes(`${KEEP_FUNCTION}${size}(`)) lines.push(`float${size} ${KEEP_FUNCTION}${size}(float${size} v) { return v; }`);
  }
  const hlsl = `${lines.join('\n')}\n${rewritten}`;

  // A texsize_<texture> the preset declares stays a plain global; it gets the real size of that texture.
  const texsizeInit = [];
  const seen = new Set();
  for (const match of header.matchAll(/\bfloat4\s+texsize_(\w+)\s*;/g)) {
    const name = match[1];
    if (PROVIDED_GLOBALS.has(`texsize_${name}`) || seen.has(name)) continue;
    seen.add(name);
    const [width, height] = textureSizes[textureNameOf(name)] ?? DEFAULT_TEXTURE_SIZE;
    texsizeInit.push(`texsize_${name} = vec4(${width}.0, ${height}.0, ${1 / width}, ${1 / height});`);
  }
  return { hlsl, userSamplers, texsizeInit, copies };
}

function splitDeclarators(text) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

/**
 * Turns the GLSL program hlslparser-js printed into butterchurn's `<header> shader_body { ... }` form:
 * drops what the template declares, hoists global initialisers into the body (GLSL ES wants
 * constant initialisers) and fills the globals that stand in for the template's locals.
 */
export function fitTemplate(glsl, stage, info) {
  const header = [];
  const hoisted = [];
  let depth = 0;
  for (const line of glsl.split('\n')) {
    const trimmed = line.trim();
    if (depth === 0) {
      if (/^void main\(\)/.test(trimmed)) break;
      if (trimmed.startsWith('#version') || trimmed.startsWith('precision ') || /^(in|out) /.test(trimmed)) continue;
      if (trimmed.startsWith('uniform ')) {
        const sampler = /^uniform sampler2D sampler_(\w+);$/.exec(trimmed);
        if (sampler && info.userSamplers.includes(sampler[1])) header.push(trimmed);
        continue;
      }
      const plain = PLAIN_GLOBAL.exec(trimmed);
      if (plain && PROVIDED_GLOBALS.has(plain[2])) continue;
      const initialised = INITIALISED_GLOBAL.exec(trimmed);
      if (initialised) {
        for (const declarator of splitDeclarators(initialised[3])) {
          const equals = declarator.indexOf('=');
          const name = (equals === -1 ? declarator : declarator.slice(0, equals)).trim();
          header.push(`${initialised[2]} ${name};`);
          if (equals !== -1) hoisted.push(`${name} = ${declarator.slice(equals + 1).trim()};`);
        }
        continue;
      }
    }
    for (const char of line) {
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
    }
    header.push(line);
  }
  const prefix = [
    '_md_rad = rad;',
    '_md_ang = ang;',
    '_md_uv_orig = uv_orig;',
    `_md_hue_shader = ${stage === 'comp' ? 'hue_shader' : 'vec3(1.0)'};`,
    ...Object.entries(STAGE_DEFAULTS[stage]).map(([name, value]) => `${name} = ${value};`),
    ...info.copies,
    ...info.texsizeInit,
    ...hoisted,
  ];
  const body = `${prefix.join('\n')}\nvec4 result = ${ENTRY_POINT}(uv);\nret = result.rgb;`;
  return `${header.join('\n')}\n shader_body {\n${body}\n}`;
}

// hlslparser-js reports diagnostics only through console.log / console.warn, which it binds anew on
// every call. Swapping them for the duration of one call is the only way to read the reason for a
// failure, so calls are serialised to keep two captures from overlapping.
let parserQueue = Promise.resolve();

function runParser(hlsl) {
  const run = parserQueue.then(async () => {
    const diagnostics = [];
    const original = { log: console.log, warn: console.warn, error: console.error };
    const capture = (...args) => diagnostics.push(args.map(String).join(' ').trim());
    console.log = capture;
    console.warn = capture;
    console.error = capture;
    try {
      const glsl = await hlslparser.convertHLSLShader(hlsl, ENTRY_POINT, 'fs');
      return { glsl, diagnostics };
    } finally {
      Object.assign(console, original);
    }
  });
  parserQueue = run.catch(() => undefined);
  return run;
}

function failureMessage(stage, status, diagnostics) {
  const detail = diagnostics.find((line) => line.length > 0)?.replace(/^filename\.hlsl\(\d+\) : /, '') ?? status;
  return `${stage} shader: ${detail}`.slice(0, MAX_MESSAGE_LENGTH);
}

/**
 * Converts one MilkDrop shader.
 * @param {string} shaderText HLSL as stored in the preset; empty means "use the default shader"
 * @param {'warp' | 'comp'} stage
 * @param {Record<string, readonly [number, number]>} [textureSizes]
 * @returns {Promise<{ glsl: string, samplers: string[] }>} glsl is '' for an empty shader; samplers are the user samplers it declares
 */
export async function convertShader(shaderText, stage, textureSizes = {}) {
  if (!shaderText || !shaderText.trim()) return { glsl: '', samplers: [] };
  const info = buildHlsl(shaderText, stage, textureSizes);
  const { glsl, diagnostics } = await runParser(info.hlsl);
  if (!glsl) throw new Error(failureMessage(stage, 'the shader parser returned nothing', diagnostics));
  if (PARSER_FAILURES.has(glsl)) throw new Error(failureMessage(stage, glsl, diagnostics));
  return { glsl: fitTemplate(glsl, stage, info), samplers: info.userSamplers };
}

/** A macro whose replacement text mentions uv expands inside the body, where that means the mesh uv, unless uv is its own parameter. */
function macroReadsUv(line) {
  const define = /^#\s*define\s+\w+(\([^)]*\))?(.*)$/.exec(line);
  if (!define) return false;
  const parameters = (define[1] ?? '').replace(/[()\s]/g, '').split(',');
  return !parameters.includes('uv') && /(?<![.\w])uv(?!\w)/.test(define[2]);
}

/**
 * True when the statements of a warp shader read the mesh-warped `uv`. A shader that only ever uses
 * `uv_orig` (or overwrites `uv` before reading it) builds its own coordinates, so the motion of the
 * warp mesh says nothing about how its image moves.
 * @param {string} shaderText
 */
export function readsMeshUv(shaderText) {
  const { header, body } = splitShader(shaderText);
  const isMeshUv = (tokens, index) => tokens[index].type === 'id' && tokens[index].value === 'uv' && !(tokens[index - 1]?.type === 'op' && tokens[index - 1].value === '.');
  if (tokenize(header).some((token) => token.type === 'pp' && macroReadsUv(token.value))) return true;

  const tokens = tokenize(body);
  const first = tokens.findIndex((_token, index) => isMeshUv(tokens, index));
  if (first === -1) return false;
  // `uv = <expression without uv>;` as a top-level statement replaces the mesh uv before anything read it.
  let depth = 0;
  for (let index = 0; index < first; index += 1) {
    const token = tokens[index];
    if (token.type !== 'op') continue;
    if (token.value === '{' || token.value === '(') depth += 1;
    else if (token.value === '}' || token.value === ')') depth -= 1;
  }
  const previous = tokens[first - 1];
  const startsStatement = !previous || (previous.type === 'op' && (previous.value === ';' || previous.value === '}'));
  const plainAssignment = tokens[first + 1]?.type === 'op' && tokens[first + 1].value === '=';
  if (depth !== 0 || !startsStatement || !plainAssignment) return true;
  for (let index = first + 2; index < tokens.length; index += 1) {
    if (tokens[index].type === 'op' && tokens[index].value === ';') return false;
    if (isMeshUv(tokens, index)) return true;
  }
  return false;
}
