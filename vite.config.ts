import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
  base: './',
  // Match the reviewed portable build in every packaged distribution.
  // Leave the ordinary development and test catalogue intact.
  define: mode === 'verified' ? { 'import.meta.env.VITE_VERIFIED_ONLY': JSON.stringify('1') } : {},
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
}));
