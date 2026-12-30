import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// A host that bundles every dependency into one `vendor` chunk, as some do. The manifest lets the smoke test check that
// every emitted chunk is reachable from the entry through static imports.
export default defineConfig({
  plugins: [react()],
  build: {
    manifest: true,
    outDir: 'dist-vendor',
    rollupOptions: {
      output: {
        manualChunks: (id) => (id.includes('/node_modules/') && !id.endsWith('.css') ? 'vendor' : undefined),
      },
    },
  },
});
