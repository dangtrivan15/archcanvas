import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { themeFlashPlugin } from "./src-web/core/theme/viteFlashPlugin";
import { PROJECT_FOLDER } from "./src-web/core/projectFolder";
import path from "path";
import fs from "fs";

/**
 * Prevents duplicate dev server instances.
 * Writes a PID file on startup, checks for existing instances,
 * and cleans up on exit. Works regardless of how Vite is started
 * (npm run dev, npx vite, etc.).
 */
function serverGuard(): Plugin {
  const lockDir = path.join(__dirname, "tmp");
  fs.mkdirSync(lockDir, { recursive: true });
  const pidFile = path.join(lockDir, "archcanvas-dev-server.pid");

  function isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  function cleanup() {
    try {
      const content = fs.readFileSync(pidFile, "utf-8").trim();
      if (parseInt(content, 10) === process.pid) {
        fs.unlinkSync(pidFile);
      }
    } catch {
      // Already gone
    }
  }

  return {
    name: "archcanvas-server-guard",
    configureServer(server) {
      // Check for existing instance
      try {
        const existing = parseInt(
          fs.readFileSync(pidFile, "utf-8").trim(),
          10,
        );
        if (!isNaN(existing) && existing !== process.pid && isAlive(existing)) {
          console.error(
            `\n  Dev server already running (PID ${existing}).` +
              `\n  Stop it first, or remove tmp/archcanvas-dev-server.pid if stale.\n`,
          );
          process.exit(1);
        }
      } catch {
        // No PID file or unreadable — proceed
      }

      // Claim this instance
      fs.writeFileSync(pidFile, process.pid.toString());

      // Clean up on exit
      server.httpServer?.on("close", cleanup);
      process.on("SIGINT", () => {
        cleanup();
        process.exit(0);
      });
      process.on("SIGTERM", () => {
        cleanup();
        process.exit(0);
      });
    },
  };
}

/** The files the service worker saves: everything the app needs to start, nothing else. */
const PRECACHED = /^(assets|fonts|icons)\/|^(index\.html|manifest\.webmanifest|favicon\.svg)$/;

/**
 * Writes `precache-manifest.json` (this build's id, when it was built and the files
 * `public/sw.js` saves) and stamps the id into `sw.js`, so each build's worker differs from the
 * last and browsers install it. `index.html` carries the id too, for the page to compare.
 */
function precacheManifest(): Plugin {
  const builtAt = new Date();
  const build = builtAt.getTime().toString(36);
  let outDir = "";
  return {
    name: "archcanvas-precache-manifest",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    transformIndexHtml() {
      return [{ tag: "meta", attrs: { name: "archcanvas-build", content: build }, injectTo: "head" }];
    },
    writeBundle() {
      const files = fs
        .readdirSync(outDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
        .map((entry) => path.relative(outDir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
        .filter((file) => PRECACHED.test(file))
        .sort()
        .map((file) => `/${file}`);
      const manifest = { build, savedAt: builtAt.toISOString(), files };
      fs.writeFileSync(path.join(outDir, "precache-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

      const worker = path.join(outDir, "sw.js");
      const source = fs.readFileSync(worker, "utf-8");
      const placeholder = "'__ARCHCANVAS_BUILD__'";
      if (source.split(placeholder).length !== 2) {
        throw new Error(`sw.js must hold ${placeholder} exactly once, for the build to stamp`);
      }
      fs.writeFileSync(worker, source.replace(placeholder, JSON.stringify(build)));
    },
  };
}

/** Folders at the repo root the dev server doesn't watch: tests, docs, scratch space and the repo's own project. */
const UNWATCHED = ["test", "docs", "bak", "tmp", "scripts", "playwright-report", "test-results", PROJECT_FOLDER];

/**
 * True for a path in one of `root`'s UNWATCHED folders. The watcher matches globs against absolute
 * paths, so a glob such as `**\/archcanvas/**` would also match a checkout that is itself named
 * `archcanvas` and stop every reload; each folder is anchored to the root instead. The watcher hands
 * over paths with forward slashes on every platform.
 */
export function unwatched(root: string): (file: string) => boolean {
  const dirs = UNWATCHED.map((name) => path.join(root, name).split(path.sep).join("/"));
  return (file) => dirs.some((dir) => file === dir || file.startsWith(`${dir}/`));
}

export default defineConfig({
  plugins: [serverGuard(), themeFlashPlugin(), react(), tailwindcss(), precacheManifest()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src-web"),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: [unwatched(__dirname)],
    },
  },
});
