// Development: Vite dev server with hot reload + Electron pointed at it.
// Usage: npm run dev [-- path\to\track.flac]
import { spawn } from 'node:child_process';
import electronPath from 'electron';
import { createServer } from 'vite';

const PORT = 5200;
const server = await createServer({ server: { port: PORT, strictPort: true } });
await server.listen();
const url = `http://localhost:${PORT}/`;
console.log(`[dev] renderer at ${url}`);

const child = spawn(electronPath, ['.', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, SUBGRID_DEV_URL: url },
});
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
