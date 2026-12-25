import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  convertMilk,
  convertShader,
  failureReason,
  imageSize,
  MILK_CONVERTER_VERSION,
  MilkLibrary,
  parenthesize,
  preciseLiteral,
  presetCacheKey,
  presetId,
  readsMeshUv,
  registerMilkIpc,
  shimEel,
  textureNameOf,
} from '../electron/milk/index.mjs';
import { BUILTIN_PRESETS } from '../src/milk/builtin';
import { MILK_BUILTIN_GROUP, type MilkLibraryStatus, type MilkPresetBody, type MilkPresetEntry } from '../src/milk/milk-types';
import { PresetLibrary } from '../src/milk/preset-library';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = path.join(root, 'tests', 'fixtures', 'milk');
/** MilkDrop writes presets in the Windows ANSI code page; the shell reads them as latin1. */
const fixture = (name: string): string => readFileSync(path.join(fixtureDir, name), 'latin1');
const TEXTURE_SIZES = { clouds: [128, 64], cells: [256, 256] } as const;

interface EelPart {
  baseVals: Record<string, number>;
  init_eqs_eel: string;
  frame_eqs_eel: string;
  point_eqs_eel?: string;
}

/** The converted preset with the fields the tests look at typed. */
interface ConvertedPreset {
  version: number;
  baseVals: Record<string, number>;
  init_eqs_eel: string;
  frame_eqs_eel: string;
  pixel_eqs_eel: string;
  shapes: EelPart[];
  waves: EelPart[];
  warp: string;
  comp: string;
}

const presetOf = (body: MilkPresetBody): ConvertedPreset => body.preset as unknown as ConvertedPreset;
const body = (statements: string): string => `shader_body\n{\n${statements}\n}`;

describe('shader pre-pass', () => {
  const renames = { rad: '_md_rad', ang: '_md_ang' };

  it('gives every binary operation of a chain its own parentheses', () => {
    expect(parenthesize('ret = uv * 2.0 + 0.5;')).toBe('ret = ((uv * 2.0) + 0.5);\n');
    expect(parenthesize('float a = b + c * d - e / f;')).toBe('float a = ((b + (c * d)) - (e / f));\n');
    expect(parenthesize('bool hit = a > 0.5 && b < 0.2 || c == d;')).toBe('bool hit = (((a > 0.5) && (b < 0.2)) || (c == d));\n');
  });

  it('keeps prefix operators, casts and ternaries intact', () => {
    expect(parenthesize('x = -a * b;')).toBe('x = ((-a) * b);\n');
    expect(parenthesize('float2 p = (float2)a + (float)b * c;')).toBe('float2 p = (((float2)a) + (((float)b) * c));\n');
    expect(parenthesize('ret = a > b ? c : d + e;')).toBe('ret = ((a > b) ? c : (d + e));\n');
  });

  it('handles statements, loops and branches', () => {
    expect(parenthesize('if (a < b + c) ret = 1 - ret; else ret = ret * 2 - 1;')).toBe('if ((a < (b + c))) ret = (1 - ret);\nelse ret = ((ret * 2) - 1);\n');
    expect(parenthesize('for (int i = 0; i < 4; i++) { ret += tex2D(sampler_main, uv + i * 0.01).xyz * 0.25; }')).toBe(
      'for (int i = 0; (i < 4); i++) {\nret += (tex2D(sampler_main, (uv + (i * 0.01))).xyz * 0.25);\n}',
    );
  });

  it('turns % into fmod', () => {
    expect(parenthesize('float m = a % b + 1;')).toBe('float m = (fmod(a, b) + 1);\n');
  });

  it('expands the helper macros of MilkDrop, also through an alias', () => {
    expect(parenthesize('ret = GetBlur1(uv) * 2.0 + GetPixel(uv + 0.01);')).toBe(
      'ret = ((((tex2D(sampler_blur1, (uv)).xyz * scale1) + bias1) * 2.0) + (tex2D(sampler_main, ((uv + 0.01))).xyz));\n',
    );
    expect(parenthesize('float l = lum(ret) * 0.5;')).toBe('float l = (dot((ret), float3(0.32, 0.49, 0.29)) * 0.5);\n');
    expect(parenthesize('#define MyGet GetPixel\nret = MyGet(uv) + 1;')).toBe('ret = ((tex2D(sampler_main, (uv)).xyz) + 1);\n');
  });

  it('rewrites the body of a macro definition', () => {
    expect(parenthesize('#define K(x) (x*2.0 + 1.0)\nret = K(uv.x);')).toBe('#define K(x) (((x * 2.0) + 1.0))\nret = K(uv.x);\n');
  });

  it('drops comments, renames identifiers but not members, and keeps small literals exact', () => {
    const source = 'ret.xy *= rad + ang;  // comment\n/* block */ ret += 1e-7 + 0.0000152 + 2.0f;';
    expect(parenthesize(source, renames)).toBe('ret.xy *= (_md_rad + _md_ang);\nret += (((1.0 / 10000000.0) + (152.0 / 10000000.0)) + 2.0);\n');
    expect(parenthesize('ret = pos.rad + rad;', renames)).toBe('ret = (pos.rad + _md_rad);\n');
  });

  it('passes a swizzled constructor through an identity function', () => {
    expect(parenthesize('ret = float3(a, b, c).zyx * 0.37;')).toBe('ret = (md_keep3(float3(a, b, c)).zyx * 0.37);\n');
    expect(parenthesize('float s = float2(a, b)[0];')).toBe('float s = md_keep2(float2(a, b))[0];\n');
    expect(parenthesize('ret = float3(a, b, c) * normalize(v).zyx;')).toBe('ret = (float3(a, b, c) * normalize(v).zyx);\n');
  });

  it('writes literals the parser would round as exact ratios', () => {
    expect(preciseLiteral('0.5')).toBe('0.5');
    expect(preciseLiteral('2.0f')).toBe('2.0');
    expect(preciseLiteral('0.0000152')).toBe('(152.0 / 10000000.0)');
    expect(preciseLiteral('1e-7')).toBe('(1.0 / 10000000.0)');
    expect(preciseLiteral('1.5e3')).toBe('(15.0 * 100.0)');
    expect(preciseLiteral('0x1F')).toBe('0x1F');
  });
});

describe('shader conversion', () => {
  it('converts an operator chain without the boolean-vector defect of the parser', async () => {
    const { glsl, samplers } = await convertShader(body('ret = tex2D(sampler_main, uv * 2.0 + 0.5).xyz * 0.9 - 0.01;'), 'comp');
    expect(glsl).toContain('(ret = (((texture(sampler_main, ((uv * vec2 (2.000000)) + vec2 (0.500000)))).xyz * vec3 (0.900000)) - vec3 (0.010000)));');
    expect(glsl).not.toMatch(/bvec\d\s*\(/);
    expect(samplers).toEqual([]);
  });

  it('supplies the functions the parser lacks', async () => {
    const source = body(
      'float3 n = faceforward(float3(0,0,1), float3(uv,1), float3(0,0,1));\n' +
        'ret = refract(n, float3(0,0,1), 0.9) + round(uv.x*4)/4 + fwidth(uv.y) + ldexp(uv.x, 2) + log10(uv.y + 2);',
    );
    const { glsl } = await convertShader(source, 'comp');
    expect(glsl).toContain('md_faceforward(');
    expect(glsl).toContain('md_refract(n, vec3(0, 0, 1), 0.900000)');
    expect(glsl).toContain('floor((((uv).x * float (4)) + 0.500000))');
    expect(glsl).toContain('(abs(dFdx((uv).y)) + abs(dFdy((uv).y)))');
    expect(glsl).toContain('((uv).x * exp2(float (2)))');
    expect(glsl).toContain('(log(((uv).y + float (2))) * 0.434294)');
  });

  it('converts % to a float modulo', async () => {
    const { glsl } = await convertShader(body('float stripe = (uv.x * 10) % 2;\nret = float3(stripe, stripe, stripe);'), 'comp');
    expect(glsl).toContain('float stripe = float( mod(((uv).x * float (10)), float (2)) );');
  });

  it('fits the shader template: locals through globals, stage defaults, shader_body last', async () => {
    const source = body('ret = float3(rad, ang, uv_orig.x) * hue_shader;');
    const warp = (await convertShader(source, 'warp')).glsl;
    const comp = (await convertShader(source, 'comp')).glsl;
    expect(warp).toContain('(ret = (vec3(_md_rad, _md_ang, (_md_uv_orig).x) * _md_hue_shader));');
    expect(warp).toMatch(/\n shader_body \{\n_md_rad = rad;\n_md_ang = ang;\n_md_uv_orig = uv_orig;\n_md_hue_shader = vec3\(1\.0\);\nprogress = 0\.0;\nvec4 result = main_shader_sentinel\(uv\);\nret = result\.rgb;\n\}$/);
    expect(comp).toMatch(/_md_hue_shader = hue_shader;\nprogress = 0\.0;\ndecay = 1\.0;\nvec4 result/);
    // Nothing the template declares itself may be declared again.
    for (const glsl of [warp, comp]) {
      expect(glsl).not.toMatch(/^#version|^precision |^uniform |^(in|out) |void main\(\)/m);
      expect(glsl).not.toMatch(/^float (time|q1|bass|scale1);$/m);
    }
  });

  it('hoists global initialisers into the body', async () => {
    const { glsl } = await convertShader(`static const float speed = q7, res = 128;\n${body('ret = float3(speed, res, 0) * 0.01;')}`, 'comp');
    expect(glsl).toMatch(/^float speed;\nfloat res;$/m);
    expect(glsl).toContain('speed = float( q7 );\nres = float( 128 );\nvec4 result');
  });

  it('gives a uniform the shader writes to a private copy', async () => {
    const { glsl } = await convertShader(body('q25 = q25 * 2;\nrand_preset.x = 0.5;\nret = float3(q25, rand_preset.x, time);'), 'comp');
    expect(glsl).toMatch(/^float _md_q25;\nvec4 _md_rand_preset;$/m);
    expect(glsl).toContain('_md_q25 = q25;\n_md_rand_preset = rand_preset;\nvec4 result');
    expect(glsl).toContain('(ret = vec3(_md_q25, (_md_rand_preset).x, time));');
  });

  it('declares user samplers in lower case and bakes in texture sizes', async () => {
    const source = `sampler sampler_fw_Clouds;\nfloat4 texsize_Clouds;\n${body('ret = tex2D(sampler_fw_Clouds, uv * texsize_Clouds.zw).xyz;')}`;
    const { glsl, samplers } = await convertShader(source, 'warp', TEXTURE_SIZES);
    expect(samplers).toEqual(['fw_clouds']);
    expect(glsl).toMatch(/^uniform sampler2D sampler_fw_clouds;$/m);
    expect(glsl).toContain('texture(sampler_fw_clouds,');
    expect(glsl).toContain('texsize_Clouds = vec4(128.0, 64.0, 0.0078125, 0.015625);');
  });

  it('resolves sampler aliases and maps prefixed built-in samplers onto the plain ones', async () => {
    const source = `#define sampler_pic sampler_cells\nsampler2D sampler_pic;\nsampler sampler_pw_noise_hq;\n${body('ret = tex2D(sampler_pic, uv).xyz + tex2D(sampler_pw_noise_hq, uv).xyz;')}`;
    const { glsl, samplers } = await convertShader(source, 'comp');
    expect(samplers).toEqual(['cells']);
    expect(glsl).toContain('texture(sampler_cells, uv)');
    expect(glsl).toContain('texture(sampler_noise_hq, uv)');
  });

  it('follows a sampler declared through a macro of any name', async () => {
    const source = `#define MYSAMP sampler_rand00_smalltiled      // was sampler_cells\nsampler MYSAMP;\n${body('ret = tex2D(MYSAMP, uv).xyz;')}`;
    const { glsl, samplers } = await convertShader(source, 'warp');
    expect(samplers).toEqual(['rand00_smalltiled']);
    expect(glsl).toMatch(/^uniform sampler2D sampler_rand00_smalltiled;$/m);
    expect(glsl).toContain('texture(sampler_rand00_smalltiled, uv)');
  });

  it('converts a swizzled constructor inside a larger expression', async () => {
    const { glsl } = await convertShader(body('ret = float3(uv.x * 5 - 1, uv.y * 5, 0.5).zyx * 0.37;'), 'comp');
    expect(glsl).toMatch(/^vec3 md_keep3\(vec3 v\) \{$/m);
    expect(glsl).toContain('(md_keep3(vec3((((uv).x * float (5)) - float (1)), ((uv).y * float (5)), 0.500000))).zyx * vec3 (0.370000)');
    expect((await convertShader(body('ret = GetPixel(uv);'), 'comp')).glsl).not.toContain('md_keep');
  });

  it('ignores sampler declarations inside comments', async () => {
    const { samplers } = await convertShader(`// sampler sampler_ghost;\n/* sampler sampler_other; */\n${body('ret = GetPixel(uv);')}`, 'comp');
    expect(samplers).toEqual([]);
  });

  it('treats an empty shader as "use the default"', async () => {
    expect(await convertShader('', 'warp')).toEqual({ glsl: '', samplers: [] });
    expect(await convertShader('  \n ', 'comp')).toEqual({ glsl: '', samplers: [] });
  });

  it('throws a short message naming the stage when the shader does not parse', async () => {
    await expect(convertShader(body('ret = tex2D(sampler_main, uv.).xyz;'), 'warp')).rejects.toThrow("warp shader: Syntax error: expected identifier near ')'");
    await expect(convertShader(body('ret = undefined_thing(uv);'), 'comp')).rejects.toThrow("comp shader: Undeclared identifier 'undefined_thing'");
  });

  it('keeps the console of the caller intact after a failure', async () => {
    const log = console.log;
    const warn = console.warn;
    await expect(convertShader(body('float3 a = ;'), 'comp')).rejects.toThrow(/^comp shader: /);
    expect(console.log).toBe(log);
    expect(console.warn).toBe(warn);
  });
});

describe('mesh uv detection', () => {
  const reads = (statements: string, header = ''): boolean => readsMeshUv(`${header}${body(statements)}`);

  it('sees a warp shader that samples at the mesh uv', () => {
    expect(reads('ret = tex2D(sampler_main, uv).xyz;')).toBe(true);
    expect(reads('uv.x += 0.1; ret = tex2D(sampler_main, uv_orig).xyz;')).toBe(true);
    expect(reads('uv = uv * 2; ret = tex2D(sampler_main, uv).xyz;')).toBe(true);
    expect(reads('float2 p = uv_orig; if (p.x > 0.5) { uv = p; } ret = tex2D(sampler_main, uv).xyz;')).toBe(true);
    expect(reads('ret = float3(P, 0);', '#define P (uv - 0.5)\n')).toBe(true);
  });

  it('sees a warp shader that builds its own coordinates', () => {
    expect(reads('ret = tex2D(sampler_main, uv_orig).xyz;')).toBe(false);
    expect(reads('uv = uv_orig * 2; ret = tex2D(sampler_main, uv).xyz;')).toBe(false);
    expect(reads('ret = tex2D(sampler_main, pos.uv).xyz; // uv')).toBe(false);
    expect(reads('ret = float3(F(uv_orig), 0);', '#define F(uv) (uv * 2)\n')).toBe(false);
  });
});

describe('preset conversion', () => {
  it('converts a classic preset without shaders', async () => {
    const converted = await convertMilk(fixture('classic-no-shader.milk'));
    const preset = presetOf(converted);
    expect(preset.version).toBe(1);
    expect(preset.warp).toBe('');
    expect(preset.comp).toBe('');
    expect(converted.flags).toEqual({ hasWarpShader: false, hasCompShader: false, warpIgnoresMeshUv: false });
    expect(converted.textures).toEqual([]);
    expect(preset.baseVals).toMatchObject({ decay: 0.97, gammaadj: 1.9, wave_mode: 6, additivewave: 1, zoom: 1.02, warp: 0.1, wave_g: 0.9, mv_a: 0 });
    expect(preset.init_eqs_eel).toBe('');
    expect(preset.frame_eqs_eel).toBe('wave_r = 0.5 + 0.5*sin(time*1.1);\nzoom = 1.02 + 0.03*bass_att;\nrot = 0.02*sin(time*0.3);');
    expect(preset.pixel_eqs_eel).toBe('zoom = zoom + 0.05*rad;');
    expect(preset.shapes).toHaveLength(4);
    expect(preset.waves).toHaveLength(4);
    expect(preset.waves[0]).toEqual({ baseVals: {}, init_eqs_eel: '', frame_eqs_eel: '', point_eqs_eel: '' });
  });

  it('leaves out a value MilkDrop cannot parse instead of passing NaN on', async () => {
    const preset = presetOf(await convertMilk(fixture('classic-no-shader.milk')));
    expect(fixture('classic-no-shader.milk')).toMatch(/\nrot=-\r?\n/);
    expect(preset.baseVals).not.toHaveProperty('rot');
    expect(JSON.stringify(preset)).not.toContain('null');
  });

  it('converts a preset in the pixel shader 2 style', async () => {
    const converted = await convertMilk(fixture('ps2-shaders.milk'), { textureSizes: TEXTURE_SIZES });
    const preset = presetOf(converted);
    expect(preset.version).toBe(2);
    expect(converted.flags).toEqual({ hasWarpShader: true, hasCompShader: true, warpIgnoresMeshUv: false });
    expect(converted.textures).toEqual(['cells', 'clouds']);
    expect(preset.init_eqs_eel).toBe('seed = rand(100);');
    expect(preset.frame_eqs_eel).toBe('q1 = bass_att;\nzoom = 1.01;');
    expect(preset.waves[0]).toEqual({
      baseVals: { enabled: 1, samples: 128, usedots: 1, thick: 1, additive: 1, g: 0.5, b: 0.2 },
      init_eqs_eel: 't1 = 0.3;',
      frame_eqs_eel: 't2 = t2 + bass*0.01;',
      point_eqs_eel: 'x = 0.5 + t1*cos(sample*6.2832 + t2);\ny = 0.5 + t1*sin(sample*6.2832 + t2);',
    });
    expect(preset.shapes[0]).toEqual({
      baseVals: { enabled: 1, sides: 5, additive: 1, thickoutline: 1, num_inst: 3, rad: 0.2, g: 1, a: 0.5, g2: 0, b2: 1, border_a: 0.8 },
      init_eqs_eel: 'spin = 0;',
      frame_eqs_eel: 'spin = spin + 0.02;\nang = spin + instance*2.0944;',
    });
    expect(preset.waves[1].baseVals).toEqual({});
    expect(preset.warp).toMatch(/^uniform sampler2D sampler_fw_clouds;$/m);
    expect(preset.warp).toContain('vec2 drift = vec2( ((texture(sampler_fw_clouds, ((uv * vec2 (2.000000)) + vec2 ((time * 0.010000))))).xy * (texsize_Clouds).zw) );');
    expect(preset.warp).toContain('texsize_Clouds = vec4(128.0, 64.0, 0.0078125, 0.015625);');
    expect(preset.comp).toMatch(/^uniform sampler2D sampler_cells;$/m);
    expect(preset.comp).toContain('((texture(sampler_blur1, uv)).xyz * vec3 (scale1)) + vec3 (bias1))');
    expect(preset.comp).toContain('(ret = ((ret * vec3 (1.200000)) - vec3 ((0.020000 * _md_rad))));');
  });

  it('converts a preset in the pixel shader 3 style', async () => {
    const converted = await convertMilk(fixture('ps3-shaders.milk'));
    const preset = presetOf(converted);
    expect(preset.version).toBe(2);
    expect(converted.flags).toEqual({ hasWarpShader: true, hasCompShader: true, warpIgnoresMeshUv: true });
    expect(converted.textures).toEqual([]);
    expect(preset.warp).toMatch(/^float cells;\nfloat gain;\nvec3 tint\(vec3 c, float k\) \{$/m);
    expect(preset.warp).toContain('cells = float( 6.000000 );\ngain = float( 0.970000 );');
    expect(preset.warp).toContain('float band = float( mod(floor((length(p) * cells)), float (2)) );');
    expect(preset.comp).toContain('texture(sampler_noisevol_hq, vec3((uv * vec2 (2)), ((time * 0.100000) + q3)))');
    expect(preset.comp).toContain('(152.000000 / 10000000.000000)');
    expect(preset.comp).toContain('md_refract(vec3(uv, 1), vec3(0, 0, 1), 0.900000)');
  });

  it('keeps every byte of a latin1 file', async () => {
    const bytes = readFileSync(path.join(fixtureDir, 'ps3-shaders.milk'));
    expect(bytes.includes(0xe9)).toBe(true);
    expect(bytes.includes(0xa9)).toBe(true);
    const text = bytes.toString('latin1');
    expect(text).toHaveLength(bytes.length);
    const preset = presetOf(await convertMilk(text));
    expect(preset.frame_eqs_eel).toBe('q3 = time*0.1; // café timing\nzoom = 1.0;');
    // The comment with the byte above 127 sits in the warp shader and must not disturb it.
    expect(preset.warp).toContain('vec2 p = vec2( (_md_uv_orig - vec2 (0.500000)) );');
    expect(presetCacheKey(text)).toBe(presetCacheKey(Buffer.from(bytes).toString('latin1')));
    expect(presetCacheKey(text)).not.toBe(presetCacheKey(text.replace('é', 'e')));
  });

  it('gives the same result for CRLF and LF line endings', async () => {
    // A checkout may hand the fixture over with either kind of line ending.
    const lf = fixture('ps2-shaders.milk').replace(/\r\n/g, '\n');
    const crlf = lf.replace(/\n/g, '\r\n');
    expect(crlf).not.toBe(lf);
    expect(await convertMilk(lf, { textureSizes: TEXTURE_SIZES })).toEqual(await convertMilk(crlf, { textureSizes: TEXTURE_SIZES }));
  });

  it('fails with the message of the shader that does not convert', async () => {
    await expect(convertMilk(fixture('broken-shader.milk'))).rejects.toThrow("comp shader: Syntax error: expected identifier near ')'");
  });

  it('refuses text that is not a preset', async () => {
    await expect(convertMilk('fDecay=0.98\nzoom=1.0\n')).rejects.toThrow('Not a MilkDrop preset: the [preset00] section is missing.');
    await expect(convertMilk('')).rejects.toThrow(/^Not a MilkDrop preset/);
  });
});

describe('equation shim', () => {
  it('leaves equations without memcpy untouched', () => {
    const code = 'q1 = bass_att; megabuf(4) = q1*2; // memcopy is not a call';
    expect(shimEel(code)).toBe(code);
    expect(shimEel('')).toBe('');
  });

  it('rewrites memcpy into a loop that tolerates overlapping ranges', () => {
    const copy =
      '(mcpy_d = (n+1); mcpy_s = (n); mcpy_n = (ringsize-5); mcpy_i = 0; ' +
      'loop(mcpy_n, mcpy_k = if(below(mcpy_d, mcpy_s), mcpy_i, mcpy_n - 1 - mcpy_i); ' +
      'megabuf(mcpy_d + mcpy_k) = megabuf(mcpy_s + mcpy_k); mcpy_i = mcpy_i + 1); mcpy_d)';
    expect(shimEel('n = 10;\n  memcpy (n+1,n,ringsize-5); // shift the ring\nq1 = 1;')).toBe(`n = 10;\n  ${copy}; // shift the ring\nq1 = 1;`);
    expect(shimEel('MemCpy(max(a, b), c, 3)')).toContain('mcpy_d = (max(a, b)); mcpy_s = (c); mcpy_n = (3);');
  });

  it('leaves a call it does not understand for the engine to report', () => {
    expect(shimEel('memcpy(a, b);')).toBe('memcpy(a, b);');
    expect(shimEel('memcpy(a, b, c')).toBe('memcpy(a, b, c');
  });

  it('is applied to every equation block of a preset', async () => {
    const text = fixture('classic-no-shader.milk').replace('per_frame_1=', 'per_frame_1=memcpy(1, 0, 8); ');
    const preset = presetOf(await convertMilk(text));
    expect(preset.frame_eqs_eel).toContain('loop(mcpy_n,');
    expect(preset.frame_eqs_eel).not.toMatch(/memcpy/i);
  });
});

describe('ids and cache keys', () => {
  it('derives a stable id from the relative path', () => {
    expect(presetId('Geiss - Example.milk')).toBe('lib:326278c248ee9c0d');
    expect(presetId('misc/sub folder/name.milk')).toBe('lib:276f147ad4e3d45a');
    expect(presetId('misc\\Sub Folder\\Name.milk')).toBe('lib:276f147ad4e3d45a');
    expect(presetId('MISC/sub folder/NAME.MILK')).toBe('lib:276f147ad4e3d45a');
    expect(presetId('misc/name.milk')).not.toBe(presetId('name.milk'));
    expect(presetId(`${'a'.repeat(141)}.milk`)).toMatch(/^lib:[0-9a-f]{16}$/);
  });

  it('keys the cache by converter version and content', () => {
    const text = fixture('classic-no-shader.milk');
    const expected = createHash('sha256').update(`subgrid-milk-v${MILK_CONVERTER_VERSION}\n`).update('\n').update(text, 'utf8').digest('hex');
    expect(presetCacheKey(text)).toBe(expected);
    expect(presetCacheKey(text)).toMatch(/^[0-9a-f]{64}$/);
    expect(presetCacheKey(`${text} `)).not.toBe(expected);
    expect(presetCacheKey(text, { clouds: [512, 512] })).toBe(expected);
  });

  it('includes the size of a texture only where the preset bakes it in', () => {
    const text = fixture('ps2-shaders.milk');
    const key = presetCacheKey(text, TEXTURE_SIZES);
    expect(presetCacheKey(text, { ...TEXTURE_SIZES, cells: [64, 64] })).toBe(key);
    expect(presetCacheKey(text, { ...TEXTURE_SIZES, clouds: [256, 256] })).not.toBe(key);
    expect(presetCacheKey(text)).not.toBe(key);
  });

  it('names textures in lower case without the filter and wrap prefix', () => {
    expect(textureNameOf('fw_Clouds')).toBe('clouds');
    expect(textureNameOf('pc_smalltiled_colors3')).toBe('smalltiled_colors3');
    expect(textureNameOf('ADC')).toBe('adc');
    expect(textureNameOf('rand00_smalltiled')).toBe('rand00_smalltiled');
  });
});

function pngHeader(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function jpegHeader(width: number, height: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const frame = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, frame]);
}

describe('image sizes', () => {
  it('reads PNG, JPEG and BMP headers', () => {
    expect(imageSize(pngHeader(500, 300))).toEqual([500, 300]);
    expect(imageSize(jpegHeader(1200, 99))).toEqual([1200, 99]);
    const bmp = Buffer.alloc(30);
    bmp.write('BM', 0, 'latin1');
    bmp.writeInt32LE(64, 18);
    bmp.writeInt32LE(-32, 22);
    expect(imageSize(bmp)).toEqual([64, 32]);
  });

  it('returns null for anything else', () => {
    expect(imageSize(Buffer.from('not an image at all, just text'))).toBeNull();
    expect(imageSize(Buffer.alloc(0))).toBeNull();
  });
});

describe('preset library', () => {
  const LONG_NAME = `${'long name '.repeat(14)}x`;
  let work: string;
  let presets: string;
  let userData: string;
  const open: MilkLibrary[] = [];

  async function library(options: { userDataDir?: string; overrideFolder?: string | null; defaultFolder?: string | null; useSavedFolder?: boolean } = {}): Promise<MilkLibrary> {
    const instance = new MilkLibrary({ userDataDir: userData, overrideFolder: presets, ...options });
    open.push(instance);
    await instance.start();
    return instance;
  }

  beforeAll(() => {
    work = mkdtempSync(path.join(tmpdir(), 'subgrid-milk-'));
    presets = path.join(work, 'library', 'presets');
    userData = path.join(work, 'user-data');
    mkdirSync(path.join(presets, 'Sub Folder'), { recursive: true });
    mkdirSync(path.join(work, 'library', 'textures'));
    for (const name of readdirSync(fixtureDir)) copyFileSync(path.join(fixtureDir, name), path.join(presets, name));
    copyFileSync(path.join(fixtureDir, 'classic-no-shader.milk'), path.join(presets, 'Sub Folder', 'Nested.MILK'));
    copyFileSync(path.join(fixtureDir, 'classic-no-shader.milk'), path.join(presets, `${LONG_NAME}.milk`));
    writeFileSync(path.join(presets, 'notes.txt'), 'not a preset');
    writeFileSync(path.join(work, 'library', 'textures', 'Clouds.PNG'), pngHeader(128, 64));
    writeFileSync(path.join(work, 'library', 'textures', 'cells.jpg'), jpegHeader(256, 256));
    writeFileSync(path.join(work, 'library', 'textures', 'readme.txt'), 'not a texture');
  });

  afterAll(async () => {
    await Promise.all(open.map((instance) => instance.dispose()));
    rmSync(work, { recursive: true, force: true });
  });

  it('lists the presets of the folder with ids, names and groups', async () => {
    const list = await (await library()).list();
    expect(LONG_NAME).toHaveLength(141);
    expect(list.map((entry) => `${entry.group}|${entry.name}`)).toEqual([
      '|broken-shader',
      '|classic-no-shader',
      `|${LONG_NAME}`,
      '|ps2-shaders',
      '|ps3-shaders',
      'Sub Folder|Nested',
    ]);
    expect(list.find((entry) => entry.name === 'ps2-shaders')?.id).toBe(presetId('ps2-shaders.milk'));
    expect(list.find((entry) => entry.name === 'Nested')?.id).toBe(presetId('sub folder/nested.milk'));
    expect(new Set(list.map((entry) => entry.id)).size).toBe(list.length);
  });

  it('converts on demand, fills the rest in the background and reports progress', async () => {
    const instance = await library();
    const seen: number[] = [];
    instance.on('status', (status) => seen.push(status.converted + status.failed));
    const loaded = await instance.load(presetId('ps2-shaders.milk'));
    expect(loaded).toEqual(await convertMilk(fixture('ps2-shaders.milk'), { textureSizes: TEXTURE_SIZES }));
    await instance.idle();
    expect(await instance.status()).toEqual({ folder: presets, source: 'custom', total: 6, converted: 5, failed: 1, busy: false });
    expect(seen.length).toBeGreaterThan(0);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(await instance.failures()).toEqual([
      { id: presetId('broken-shader.milk'), name: 'broken-shader', group: '', message: "comp shader: Syntax error: expected identifier near ')'" },
    ]);
    await expect(instance.load(presetId('broken-shader.milk'))).rejects.toThrow("comp shader: Syntax error: expected identifier near ')'");
  });

  it('gives the page the failed presets by list id, each with a reason that fits one line', async () => {
    const instance = await library();
    await instance.idle();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    registerMilkIpc({
      ipcMain: { handle: (channel, listener) => void handlers.set(channel, listener) },
      library: instance,
      pickFolder: async () => null,
      windows: () => [],
    });
    expect(await handlers.get('milk:failures')?.(null)).toEqual([
      { id: presetId('broken-shader.milk'), message: "comp shader: Syntax error: expected identifier near ')'" },
    ]);
    const listed = (await handlers.get('milk:list')?.(null)) as MilkPresetEntry[];
    expect(listed.map((entry) => entry.id)).toContain(presetId('broken-shader.milk'));

    expect(failureReason('warp shader:  line one\r\n\tline two ')).toBe('warp shader: line one line two');
    const cut = failureReason(`comp shader: ${'x'.repeat(300)}`);
    expect(cut).toHaveLength(160);
    expect(cut.endsWith('…')).toBe(true);
    expect(failureReason('')).toBe('The preset could not be converted.');
  });

  it('has the folder list in the page before the page restores its preset, also when the page asks during the scan', async () => {
    // What the shell sends reaches the page in the order it was sent, one message per task, as over the IPC pipe.
    const sent: { label: string; deliver: () => void }[] = [];
    const order: string[] = [];
    let pumping = false;
    const pump = (): void => {
      const next = sent.shift();
      if (!next) {
        pumping = false;
        return;
      }
      order.push(next.label);
      next.deliver();
      setImmediate(pump);
    };
    const send = (label: string, deliver: () => void): void => {
      sent.push({ label, deliver });
      if (pumping) return;
      pumping = true;
      setImmediate(pump);
    };

    const shell = new MilkLibrary({ userDataDir: path.join(work, 'user-data-start-up'), overrideFolder: presets, useSavedFolder: false });
    open.push(shell);
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    let statusListener: ((status: MilkLibraryStatus) => void) | null = null;
    registerMilkIpc({
      ipcMain: { handle: (channel, listener) => void handlers.set(channel, listener) },
      library: shell,
      pickFolder: async () => null,
      windows: () => [{ isDestroyed: () => false, webContents: { send: (_channel, status) => send('status', () => statusListener?.(status as MilkLibraryStatus)) } }],
    });
    const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
      new Promise((resolve, reject) => {
        // The request reaches the shell a task later; the answer comes back through the pipe.
        setImmediate(() => {
          Promise.resolve(handlers.get(channel)?.(null, ...args)).then(
            (value) => send('answer', () => resolve(value as T)),
            (error: unknown) => send('answer', () => reject(error)),
          );
        });
      });
    const page = new PresetLibrary({
      source: {
        milkStatus: () => invoke('milk:status'),
        milkList: () => invoke('milk:list'),
        milkFailures: () => invoke('milk:failures'),
        milkLoad: async (id) => {
          const result = await invoke<{ ok: true; body: MilkPresetBody } | { ok: false; message: string }>('milk:load', id);
          if (!result.ok) throw new Error(result.message);
          return result.body;
        },
        milkTextures: async () => [],
        onMilkStatus: (listener) => {
          statusListener = listener;
          return () => {
            statusListener = null;
          };
        },
      },
      onChange: () => undefined,
      onError: () => undefined,
    });

    // As in the app: the scan starts, the window follows without waiting for it, and the page
    // starts its library and enters MilkDrop with the preset of the last session.
    const scanning = shell.start();
    const started = page.start();
    const saved = presetId('ps2-shaders.milk');
    await page.ready;
    const preset = await page.load(saved);
    await started;
    await scanning;
    page.dispose();
    // The case this guards: the shell's status overtook the answers to the page's first read.
    expect(order.slice(0, 4)).toEqual(['status', 'answer', 'answer', 'answer']);
    expect(page.entry(saved)?.id).toBe(saved);
    expect(preset.id).toBe(saved);
  });

  it('names cache files by content hash and serves later loads from them', async () => {
    const first = await library();
    await first.idle();
    const key = presetCacheKey(fixture('ps2-shaders.milk'), TEXTURE_SIZES);
    const cacheFile = path.join(userData, 'milk-cache', `${key}.json`);
    expect(existsSync(cacheFile)).toBe(true);
    // Identical content shares one cache file, whatever the preset is called.
    const cached = readdirSync(path.join(userData, 'milk-cache')).filter((name) => /^[0-9a-f]{64}\.json$/.test(name));
    expect(cached).toHaveLength(4);
    await first.dispose();

    // A marker in the cached file shows that the next run reads the cache instead of converting again.
    const marked = JSON.parse(readFileSync(cacheFile, 'utf8')) as MilkPresetBody;
    marked.textures = ['from-cache'];
    writeFileSync(cacheFile, JSON.stringify(marked));
    const second = await library();
    expect(await second.status()).toMatchObject({ total: 6, converted: 5, failed: 1, busy: false });
    expect((await second.load(presetId('ps2-shaders.milk'))).textures).toEqual(['from-cache']);
    expect((await second.load(presetId(`${LONG_NAME}.milk`))).flags.hasWarpShader).toBe(false);
  });

  it('accepts only ids it has listed', async () => {
    const instance = await library();
    for (const id of ['lib:0123456789abcdef', '..\\..\\textures\\cells.jpg', path.join(presets, 'ps2-shaders.milk'), 'ps2-shaders.milk', '', 42, null, { id: presetId('ps2-shaders.milk') }]) {
      await expect(instance.load(id)).rejects.toThrow('Unknown preset.');
    }
  });

  it('serves textures by name from the textures folder only', async () => {
    const instance = await library();
    const files = await instance.textures(['CLOUDS', 'cells', 'missing', '..\\presets\\notes', 'readme', 7]);
    expect(files.map((file) => [file.name, file.mime, file.bytes.byteLength])).toEqual([
      ['clouds', 'image/png', 33],
      ['cells', 'image/jpeg', 39],
    ]);
    const random = await instance.textures(['rand00', 'rand03_cel', 'rand01_nothing']);
    expect(random.map((file) => file.name)).toEqual(['rand00', 'rand03_cel']);
    expect(random[1].mime).toBe('image/jpeg');
    expect(await instance.textures('clouds')).toEqual([]);
  });

  it('remembers a chosen folder, and goes back to detection on reset', async () => {
    const settings = path.join(work, 'settings-data');
    const other = path.join(presets, 'Sub Folder');
    const first = await library({ userDataDir: settings, overrideFolder: null });
    expect(await first.status()).toMatchObject({ folder: null, source: 'none', total: 0 });
    expect(await first.chooseFolder(other)).toMatchObject({ folder: other, source: 'custom', total: 1 });
    await expect(first.chooseFolder(path.join(work, 'does-not-exist'))).rejects.toThrow('That folder cannot be opened.');
    await first.dispose();

    const second = await library({ userDataDir: settings, overrideFolder: null, defaultFolder: presets });
    expect(await second.status()).toMatchObject({ folder: other, source: 'custom', total: 1 });
    const ignoring = await library({ userDataDir: settings, overrideFolder: null, useSavedFolder: false });
    expect(await ignoring.status()).toMatchObject({ folder: null, source: 'none' });
    expect(await second.resetFolder()).toMatchObject({ folder: presets, source: 'wacup', total: 6 });
    await second.dispose();

    const third = await library({ userDataDir: settings, overrideFolder: null });
    expect(await third.status()).toMatchObject({ folder: null, source: 'none', total: 0 });
  });
});

describe('built-in presets', () => {
  it('are in sync with assets/milk', async () => {
    const script = pathToFileURL(path.join(root, 'scripts', 'milk-build-builtin.mjs')).href;
    const { generateBuiltin } = (await import(/* @vite-ignore */ script)) as { generateBuiltin(): Promise<Map<string, string>> };
    const generated = await generateBuiltin();
    const builtinDir = path.join(root, 'src', 'milk', 'builtin');
    expect(readdirSync(builtinDir).sort()).toEqual([...generated.keys()].sort());
    for (const [name, content] of generated) {
      expect(readFileSync(path.join(builtinDir, name), 'utf8').replace(/\r\n/g, '\n'), `${name} is stale: run npm run milk:builtin`).toBe(content);
    }
  });

  it('carry builtin ids, the SUBGRID group and no image textures', () => {
    const slugs = readdirSync(path.join(root, 'assets', 'milk')).filter((file) => file.endsWith('.milk'))
      .map((file) => file.slice(0, -'.milk'.length).toLowerCase().replace(/[^a-z0-9]+/g, '-')).sort();
    expect(slugs[0]).toBe('acid-lattice');
    expect(BUILTIN_PRESETS.map((preset) => preset.entry.id)).toEqual(slugs.map((slug) => `builtin:${slug}`));
    for (const preset of BUILTIN_PRESETS) {
      expect(preset.entry.group).toBe(MILK_BUILTIN_GROUP);
      expect(preset.entry.name).not.toBe('');
      expect(preset.textures).toEqual([]);
    }
  });

  it('keeps the six shader presets on mesh interpolation and within the texture budget', () => {
    for (const slug of ['aurora-veil', 'coral-growth', 'ink-storm', 'liquid-chrome', 'neon-mandala', 'star-drive']) {
      const data = BUILTIN_PRESETS.find(({ entry }) => entry.id === `builtin:${slug}`);
      if (!data) throw new Error(`Missing preset ${slug}`);
      expect(data.flags, slug).toEqual({ hasWarpShader: true, hasCompShader: true, warpIgnoresMeshUv: false });
      const { baseVals, pixel_eqs_eel, warp, comp } = presetOf(data);
      expect(baseVals, slug).toMatchObject({ wave_a: 0, mv_a: 0, wrap: 0 });
      expect(pixel_eqs_eel, slug).not.toBe('');
      for (const [stage, shader, limit] of [['warp', warp, 12], ['comp', comp, 24]] as const) {
        const label = `${slug} ${stage}`;
        // These shaders use straight-line code. Count the actual lookups after macro expansion.
        expect(shader, label).not.toMatch(/\b(?:for|while)\s*\(/);
        expect(shader, label).toContain('texture(sampler_main,');
        expect(shader.match(/\btexture\s*\(/g)?.length, label).toBeLessThanOrEqual(limit);
      }
    }
  });

  it('cover the kinds of preset the engine has to handle', () => {
    const enabled = (parts: EelPart[]): number => parts.filter((part) => part.baseVals.enabled === 1).length;
    const byId = new Map(BUILTIN_PRESETS.map((preset) => [preset.entry.id, preset]));
    const tunnel = byId.get('builtin:ice-tunnel');
    const shaded = byId.get('builtin:magma-corona');
    const waves = byId.get('builtin:violet-halo');
    const shapes = byId.get('builtin:prism-gate');
    const signature = byId.get('builtin:acid-lattice');
    if (!tunnel || !shaded || !waves || !shapes || !signature) throw new Error('a built-in preset is missing');

    expect(presetOf(tunnel).version).toBe(2);
    expect(tunnel.flags).toEqual({ hasWarpShader: true, hasCompShader: false, warpIgnoresMeshUv: false });
    expect(presetOf(tunnel).baseVals).toMatchObject({ wrap: 0, decay: 0.955, gammaadj: 1.5, wave_a: 0.9 });
    expect(presetOf(tunnel).pixel_eqs_eel).not.toBe('');
    expect(shaded.flags).toEqual({ hasWarpShader: true, hasCompShader: true, warpIgnoresMeshUv: false });
    expect(enabled(presetOf(waves).waves)).toBe(3);
    expect(enabled(presetOf(shapes).shapes)).toBe(3);
    expect(presetOf(shapes).shapes[0].baseVals.textured).toBe(1);
    expect(enabled(presetOf(signature).waves)).toBe(4);
    expect(signature.flags.hasCompShader).toBe(true);
  });
});
