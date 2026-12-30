// The `@archcanvas/react` package: builds src-web/embed/index.ts into dist-lib/ as an ES module, with the
// declarations, manifest, README and both license files beside it. The peers (react, react-dom, @xyflow/react) stay external.
// The three font faces come out inlined as `data:` URLs, on purpose (P6b-R1): the package is one folder a host
// installs, with no font files for it to serve.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { shadowCss } from "./src-web/embed/shadowCssPlugin";
import { isPeerImport, libPackage } from "./src-web/embed/libPackage";

const outDir = path.resolve(__dirname, "dist-lib");

export default defineConfig({
  publicDir: false,
  plugins: [react(), tailwindcss(), ...shadowCss(), libPackage({ root: __dirname, outDir })],
  // Bundled deps (immer, framer-motion) read `process.env.NODE_ENV` at module top level, and a host's bundler or a
  // browser module graph may not define it: without this the import would throw. React itself stays the host's (a peer).
  define: { "process.env.NODE_ENV": '"production"' },
  // A public bundle carries no environment value (P6b-R9): no variable matches this prefix.
  envPrefix: "ARCHCANVAS_LIB_EXPOSES_NO_ENV_",
  resolve: {
    alias: { "@": path.resolve(__dirname, "src-web") },
  },
  build: {
    outDir,
    emptyOutDir: true,
    lib: {
      entry: path.resolve(__dirname, "src-web/embed/index.ts"),
      formats: ["es"],
      fileName: "index",
    },
    rollupOptions: {
      external: isPeerImport,
      output: { chunkFileNames: "chunks/[name]-[hash].js" },
    },
  },
});
