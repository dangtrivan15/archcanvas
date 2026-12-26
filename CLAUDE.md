# CLAUDE.md

## Commands

All build, test, and lint commands are centralized in `package.json` scripts. Always use `npm run <script>` rather than invoking tools directly — scripts encode the correct flags, configs, and sequencing.

There is no default `playwright.config.ts`. Playwright configs are explicitly named (`playwright.config.no-bridge.ts` for E2E, `playwright.config.visual.ts` for visual tests, `playwright.config.embed.ts` for the embed suite) to make the test environment clear. Always use the npm scripts to run them. `npm run test:e2e:embed` runs the embed suite (`test/e2e-embed/`) against the demo host page that mounts `<ArchCanvas>` from the built package (`dist-lib/`), served on port 4180.

`npm run build:lib` builds the `@archcanvas/react` package into `dist-lib/` (`vite.config.lib.ts`), and `npm run test:package` installs it into a scratch host that typechecks and builds it (needs network).

## Debugging

For UI issues, use the `playwright-cli` skill to interact with the running app in a real browser — navigate, inspect elements, take screenshots. This is a web app, so visual verification is often the fastest way to diagnose problems.

## Architecture

- Design doc: [docs/archcanvas-v2-design.md](docs/archcanvas-v2-design.md)
- Progress history: [docs/progress/](docs/progress)
