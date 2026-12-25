import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  resolve: {
    // three.js addons import from 'three'. Point that at the WebGPU build so only one
    // copy of the core is bundled (same rule as the importmap in single-file builds).
    alias: [{ find: /^three$/, replacement: 'three/webgpu' }],
  },
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 3000,
  },
  worker: { format: 'es' },
  server: { port: 5199, strictPort: true },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30000,
  },
});
