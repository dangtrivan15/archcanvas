// The demo host page (demo/): a host that mounts <ArchCanvas> from the built package (dist-lib/, from `build:lib`), for
// the embed E2E suite. Never part of the website build, and never deployed. Only the `@archcanvas/react` alias says
// where the package comes from; the demo's `@/` oracle imports stay on source.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { shadowCss } from "./src-web/embed/shadowCssPlugin";

export default defineConfig({
  // Vite resolves a relative cacheDir against `root`; these stay at the repo root.
  root: path.resolve(__dirname, "demo"),
  publicDir: false,
  cacheDir: path.resolve(__dirname, "node_modules/.vite-demo"),
  plugins: [react(), tailwindcss(), ...shadowCss()],
  resolve: {
    alias: {
      "@archcanvas/react": path.resolve(__dirname, "dist-lib/index.js"),
      "@": path.resolve(__dirname, "src-web"),
    },
  },
  build: {
    outDir: path.resolve(__dirname, "dist-demo"),
    emptyOutDir: true,
  },
  preview: {
    port: 4180,
    strictPort: true,
  },
});
