// Writes synthetic bass-music test tracks to test-audio/ for development and smoke tests.
// Usage: npm run test-audio
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeWav, synthTrack } from '../tests/fixtures/synth.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'test-audio');
const sampleRate = 44100;

const tracks = [
  { file: 'demo-dnb-174.wav', style: 'dnb', bpm: 174, bars: 52, introBars: 16 },
  { file: 'demo-dubstep-140.wav', style: 'dubstep', bpm: 140, bars: 40, introBars: 8 },
  { file: 'demo-house-128.wav', style: 'house', bpm: 128, bars: 36, introBars: 8 },
];

await mkdir(outDir, { recursive: true });
for (const t of tracks) {
  const mono = synthTrack({ style: t.style, bpm: t.bpm, bars: t.bars, introBars: t.introBars, sampleRate, seed: 11 });
  const wav = encodeWav([mono, mono], sampleRate);
  await writeFile(path.join(outDir, t.file), wav);
  console.log(`wrote ${t.file} (${(mono.length / sampleRate).toFixed(1)} s)`);
}
