// Runs every preset of a folder through the shipped converter and reports what does not convert.
// The folder is only read. Converted presets stay in memory unless --keep names a place for them.
// Usage: npm run milk:sweep                          WACUP's preset folder, when it exists
//        npm run milk:sweep -- --dir <folder>        any preset folder (textures are looked up beside it)
//        npm run milk:sweep -- --keep <folder>       also write the converted presets there, one <id>.json each
//        npm run milk:sweep -- --min-converted 1480  exit with 1 when fewer presets convert
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertMilk, imageSize, MILK_CONVERTER_VERSION, presetId } from '../electron/milk/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const SLOWEST_LISTED = 10;
const round = (value) => Math.round(value * 10) / 10;

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

async function isDirectory(target) {
  try {
    return (await stat(target)).isDirectory();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

async function defaultFolder() {
  const wacup = process.env.APPDATA ? path.join(process.env.APPDATA, 'WACUP', 'Plugins', 'Milkdrop2', 'presets') : null;
  return wacup && (await isDirectory(wacup)) ? wacup : null;
}

/** Every .milk file under the folder, with the id, name and group the app would give it. */
async function collectPresets(folder) {
  const presets = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.milk')) {
        const relative = path.relative(folder, full);
        const group = path.dirname(relative) === '.' ? '' : path.dirname(relative).split(path.sep).join('/');
        presets.push({ id: presetId(relative), name: entry.name.slice(0, -'.milk'.length), group, file: full });
      }
    }
  };
  await walk(folder);
  return presets.sort((a, b) => collator.compare(a.group, b.group) || collator.compare(a.name, b.name));
}

/** Pixel sizes of the images in the textures folder beside (or inside) the preset folder. */
async function readTextureSizes(folder) {
  const sizes = {};
  for (const dir of [path.join(folder, '..', 'textures'), path.join(folder, 'textures')]) {
    if (!(await isDirectory(dir))) continue;
    for (const file of await readdir(dir)) {
      const size = imageSize(await readFile(path.join(dir, file)));
      if (size) sizes[path.parse(file).name.toLowerCase()] = size;
    }
    break;
  }
  return sizes;
}

/**
 * A sweep is a list of stages. Each one visits every preset and adds its own entry to the preset's
 * row; a later stage may read what an earlier one left (the conversion keeps the body in
 * `preset.body`), so a render check is one more function in this list.
 */
const stages = [
  {
    name: 'convert',
    async run(presets, context) {
      for (const preset of presets) {
        const text = await readFile(preset.file, 'latin1');
        const started = performance.now();
        try {
          preset.body = await convertMilk(text, { textureSizes: context.textureSizes });
          const milliseconds = performance.now() - started;
          const { hasWarpShader, hasCompShader, warpIgnoresMeshUv } = preset.body.flags;
          preset.row.convert = { ok: true, ms: round(milliseconds), hasWarpShader, hasCompShader, warpIgnoresMeshUv, textures: preset.body.textures };
        } catch (error) {
          preset.row.convert = { ok: false, ms: round(performance.now() - started), message: error.message };
        }
      }
    },
    summarise(rows) {
      const done = rows.filter((row) => row.convert.ok);
      const times = rows.map((row) => row.convert.ms).sort((a, b) => a - b);
      const slowest = [...rows].sort((a, b) => b.convert.ms - a.convert.ms).slice(0, SLOWEST_LISTED);
      return {
        converted: done.length,
        failed: rows.length - done.length,
        withWarpShader: done.filter((row) => row.convert.hasWarpShader).length,
        withCompShader: done.filter((row) => row.convert.hasCompShader).length,
        warpIgnoresMeshUv: done.filter((row) => row.convert.warpIgnoresMeshUv).length,
        withTextures: done.filter((row) => row.convert.textures.length > 0).length,
        timing: {
          totalMs: round(times.reduce((sum, value) => sum + value, 0)),
          meanMs: round(times.reduce((sum, value) => sum + value, 0) / Math.max(1, times.length)),
          p95Ms: times.length > 0 ? times[Math.floor(times.length * 0.95)] : 0,
          maxMs: times.length > 0 ? times[times.length - 1] : 0,
          slowest: slowest.map((row) => ({ name: row.name, group: row.group, ms: row.convert.ms })),
        },
        failures: rows.filter((row) => !row.convert.ok).map((row) => ({ name: row.name, group: row.group, message: row.convert.message })),
      };
    },
  },
];

async function keepBodies(presets, folder) {
  await mkdir(folder, { recursive: true });
  const index = {};
  for (const preset of presets) {
    if (!preset.body) continue;
    index[preset.id] = { name: preset.name, group: preset.group };
    await writeFile(path.join(folder, `${preset.id.replace(':', '-')}.json`), JSON.stringify(preset.body));
  }
  await writeFile(path.join(folder, 'index.json'), JSON.stringify(index, null, 2));
}

async function main() {
  const folder = option('--dir') ? path.resolve(option('--dir')) : await defaultFolder();
  if (!folder || !(await isDirectory(folder))) {
    console.error('[milk:sweep] no preset folder: pass --dir <folder> (WACUP was not found)');
    process.exit(1);
  }
  const started = performance.now();
  const presets = (await collectPresets(folder)).map((preset) => ({ ...preset, body: null, row: { id: preset.id, name: preset.name, group: preset.group } }));
  const context = { folder, textureSizes: await readTextureSizes(folder) };
  console.log(`[milk:sweep] ${presets.length} presets in ${folder}`);

  const summary = {};
  for (const stage of stages) {
    await stage.run(presets, context);
    summary[stage.name] = stage.summarise(presets.map((preset) => preset.row));
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(root, 'smoke-out', `milk-sweep-${stamp}`);
  await mkdir(outDir, { recursive: true });
  const report = {
    folder,
    converterVersion: MILK_CONVERTER_VERSION,
    textures: Object.keys(context.textureSizes).length,
    total: presets.length,
    wallMs: Math.round(performance.now() - started),
    ...summary,
    presets: presets.map((preset) => preset.row),
  };
  await writeFile(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  const keep = option('--keep');
  if (keep) await keepBodies(presets, path.resolve(keep));

  const { converted, failed, timing, failures } = summary.convert;
  console.log(`[milk:sweep] converted ${converted} of ${presets.length}, ${failed} failed, ${report.wallMs} ms in all`);
  console.log(`[milk:sweep] per preset: mean ${timing.meanMs} ms, p95 ${timing.p95Ms} ms, max ${timing.maxMs} ms`);
  for (const failure of failures) console.log(`  FAILED ${failure.group ? `${failure.group}/` : ''}${failure.name}: ${failure.message}`);
  console.log(`[milk:sweep] report: ${path.join(outDir, 'report.json')}`);

  const minimum = Number(option('--min-converted') ?? 0);
  if (converted < minimum) {
    console.error(`[milk:sweep] FAIL: ${converted} converted, ${minimum} required`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`[milk:sweep] ${error.message}`);
  process.exit(1);
});
