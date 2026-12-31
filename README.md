<p align="center">
  <img src="public/favicon.svg" alt="ArchCanvas logo" width="128" height="128">
</p>

<h1 align="center">ArchCanvas</h1>

<p align="center"><strong>You design the architecture. AI writes the code.</strong></p>

ArchCanvas is a visual architecture tool built for the AI era of software development. You think in systems — services, databases, queues, connections — and express your design on an interactive canvas. AI reads your architecture as the source of truth and turns it into working code.

No more translating between diagrams and implementation. **The diagram _is_ the spec.**

## Why ArchCanvas?

Software development is changing. AI can write code — but it still needs an architect. The bottleneck is no longer typing code. It's **designing the right system**.

Most architecture tools weren't built for this world. They produce static diagrams that rot in Figma or Miro, disconnected from the codebase. ArchCanvas is different:

- **Your architecture drives the code** — design visually, commit to git, and let AI implement from your diagram. The canvas is the single source of truth, not an afterthought.
- **Infinite depth** — dive into any service to see its internals, then zoom back out to the full system. Subsystems nest recursively, just like real architectures.
- **Community-driven catalog** — 40+ built-in component types (services, databases, queues, gateways, AI pipelines). Define custom types for your team. Share them across the community.
- **Git-native** — human-readable YAML files in `archcanvas/`, committed alongside your source code. Meaningful diffs in PRs. Architecture changes reviewed like code changes.

## Features

### Visual Canvas
- Interactive graph editor with pan, zoom, drag, and connect
- Five built-in outlines that each mean one job (box runs code, cylinder keeps data, pipe carries messages, stadium takes requests, container holds other nodes); custom types can use more outlines
- 3 edge protocols (sync, async, data flow) with labels and entity annotations
- Nestable canvases — any node can contain child nodes, creating infinite depth
- Cross-scope edges connecting nodes across different nesting levels
- Zones are drawn as frames around the nodes they list in `contains`, nested as the zones nest. A zone that sets `trust` is a trust boundary and gets a heavy line; a zone that only groups gets a thin one. A zone holds exactly what its `contains` lists. Membership a frame can't show (the zone a subsystem's ref node sits in) is an "In zone" label beside the breadcrumb
- Dragging a node into or out of a frame (or creating, pasting or duplicating one inside a frame) changes the zone's `contains` only after you confirm, as one undo step. A node sitting inside a frame that doesn't list it is shown moved out; nothing is saved until you next move something
- Nodes without a position are placed automatically (ELK), a zone's members beside the rest of their zone; dragging or Auto Layout (which keeps each zone's members together) saves positions
- Command palette (`Cmd+K`) with fuzzy search across nodes, actions, types, and entities

### Working with coding agents
- Your coding agent edits the `archcanvas/*.yaml` files directly; the files are the only integration point
- The `archcanvas` CLI helps it along: `archcanvas guide` (format reference), `archcanvas validate` (check the result) and `archcanvas catalog` (available node types)
- The running app watches the files and reloads them when they change. If you have unsaved edits, you choose between Keep mine, Load from disk and Compare; saving over a newer version on disk asks before overwriting
- A project that extends another opens as one combined canvas: the base's nodes with their types, and what this project adds or changes marked. Edits to base nodes are saved as patch entries in this project's own files, and the base is never written
- Onboarding offers "Set up with your agent": a prompt to copy into any coding agent, including the format guide, so it can map your codebase. "Blank Canvas" and "Start from Template" are the other options

### Data Model
- Human-readable YAML file format (`archcanvas/` directory)
- One file per canvas scope — clean git diffs, no monolithic blobs
- Entities (domain objects) as first-class concepts on edges
- Cross-scope references (`@<ref>/<node-id>`) for connecting across subsystem boundaries

### NodeDef System
- ~40 built-in node types across 9 namespaces (compute, data, messaging, network, client, integration, security, observability, AI)
- Project-local custom node definitions in `archcanvas/nodedefs/`
- Each NodeDef specifies shape, icon, configurable args, ports, nesting rules, and AI hints
- Validated with Zod schemas at all boundaries

### Editor Experience
- Undo/redo (patch-based via Immer)
- Keyboard shortcuts for all common operations
- Context menus for nodes and edges
- Detail panels with properties, notes, and code reference tabs
- Open/save/save-as with dirty tracking and recent files
- Dark theme support

### Built for Architects and Senior Engineers

ArchCanvas is purpose-built for the people who design systems — not another general-purpose diagramming tool. It is a **web app** at [app.archcanvas.dev](https://app.archcanvas.dev) for Chromium browsers (Chrome, Edge, Brave) and the **`archcanvas` CLI** for agents and CI. In Chrome you can install the web app into its own window from the address bar ("Install app").

## Getting Started

> **End users**: open [app.archcanvas.dev](https://app.archcanvas.dev) in Chrome, Edge or Brave and open a project folder; nothing to install. The prerequisites below are for **developers building from source**.

### Prerequisites

| Requirement | Version |
|-------------|---------|
| **Node.js** | 20+ |
| **npm** | 10+ (ships with Node 20) |

### Setup

```bash
# Clone the repository
git clone https://github.com/dangtrivan15/archcanvas.git
cd archcanvas

# Install dependencies
npm install
pre-commit install  # once per clone: runs the AGENTS.md checks before each commit
```

### Running the Web App

```bash
npm run dev
```

Opens at [http://localhost:5173](http://localhost:5173).

### Building for Production

```bash
# Outputs to dist/
npm run build
```

### Command-line Tool

`archcanvas` is a command-line tool for AI agents and CI. It checks a project's `archcanvas/` files and describes what they contain. The commands that can change canvas files are `update`, `fmt` and `migrate`. Installing a type writes its definition and lockfile entry. Downloaded projects go to `archcanvas/vendor/`, which it lists in `archcanvas/.gitignore`. Agents edit the YAML, then run it to see whether the result is sound. Its agent-facing format reference is [src-web/core/agentGuide.ts](src-web/core/agentGuide.ts) (also printed by `archcanvas guide`).

```bash
# Requires Bun. Builds dist-cli/archcanvas for this machine
npm run build:cli

# macOS and Linux binaries (arm64 and x64) as dist-cli/archcanvas-<os>-<arch>
npm run build:cli:all
```

**Install.** Each release publishes standalone binaries (no runtime needed):

```bash
# macOS (Homebrew). On Homebrew 7 or later, first run `brew trust --formula dangtrivan15/tap/archcanvas-cli`.
brew install dangtrivan15/tap/archcanvas-cli

# Any platform: download, then make it executable
curl -fsSL -o archcanvas https://github.com/dangtrivan15/archcanvas/releases/latest/download/archcanvas-linux-x64
chmod +x archcanvas

# Optional: verify against the release's checksums. If the file is still named
# archcanvas, compare its hash with the matching line of SHA256SUMS. Or keep the
# release name and check just that file (sha256sum on Linux, shasum -a 256 on macOS):
curl -fsSL -O https://github.com/dangtrivan15/archcanvas/releases/latest/download/SHA256SUMS
curl -fsSL -O https://github.com/dangtrivan15/archcanvas/releases/latest/download/archcanvas-linux-x64
sha256sum --ignore-missing -c SHA256SUMS      # Linux
shasum -a 256 --ignore-missing -c SHA256SUMS  # macOS
```

`linux-x64` above is one of four names: `archcanvas-darwin-arm64`, `archcanvas-darwin-x64`, `archcanvas-linux-x64` and `archcanvas-linux-arm64`. On macOS, a binary downloaded in a browser is quarantined; `xattr -d com.apple.quarantine archcanvas` clears it. Homebrew and curl downloads aren't quarantined.

A project can extend another project: its canvas files are then patches over the base's, and the commands that read a project work on the resolved view, with every patch applied down the `extends` chain. Zones (any node with `contains` or `trust`) say where things run and how trusted each place is, the CLI derives the trust crossings from them, and the app draws each zone as a frame around its members. The guide covers both.

| Command | Purpose |
|---------|---------|
| `validate` | Check the resolved project; `--fail-on error\|critical\|warning`, `--require-projects`, `--min-severity error\|critical\|warning\|info` (hides lower findings from the list; the summary and exit code still count them) |
| `catalog` | List node types, including those inherited from a base project (`source: base`) |
| `search [query] [--implements namespace/name]` | Find official types, for example `archcanvas search --implements data/database`. Add `--include-community` to include community results. |
| `install <namespace/name>` | Install one type, for example `archcanvas install postgres/server` or `archcanvas install postgres/pgbouncer`. Community types require `--include-community`. The app updates installed official types automatically. |
| `guide` | Print the format guide for agents |
| `zones` | Show the zone tree, trust levels and `extends` chain |
| `crossings` | List derived trust crossings and what enforces them (`--unenforced`) |
| `placement <address>` | Show the zone a node sits in, and why (text: a header row, then `ADDRESS  ZONE  TRUST-ZONE  TRUST  VIA`) |
| `resolve` | Print a resolved canvas as YAML (`--canvas <name>`; the root by default) |
| `update <name>` | Move the `projects:` entry `<name>` to the latest commit of its repo's default branch (adds a missing `rev`); it, `fmt` and the one-time `migrate` are the only commands that write `main.yaml` |
| `fmt` | Rewrite this project's canvas files in the one form the app saves, so later app saves change only the lines they edit. It never changes data: a file with YAML comments (which that form cannot hold), or with YAML the form would change (a tag, an integer past 2^53, a non-string key), is listed and left as it is; exits 1 when it left a file |
| `migrate` | One-time: move a project from the old folder (`archcanvas/` with a leading dot) to `archcanvas/`, put `apiVersion: archcanvas/v1` in its `main.yaml` and delete the old `vendor/` copies; also turns a root `default: <zone>` into that zone's explicit `contains` list; prints "Already migrated." when there is nothing to do |
| `migrate --postgres-stack [--write]` | Preview removal of retired database engine, version and replica settings, vector-store engine values and obsolete replication port references. Add `--write` to apply. Arrows stay in place. This never chooses a replacement technology. |
| `version` | Print the version |

Global flags: `--root <dir>`, `--json` (one JSON document on stdout), `--help`.

`projects:` entries are git pins (`git: https://github.com/<owner>/<repo>`, `rev: <40-hex commit>`, optional `path:` folder in the repo). The CLI downloads pinned projects from GitHub into `archcanvas/vendor/` and adds `vendor/` to `archcanvas/.gitignore` (creating the file if needed); set `GH_TOKEN` (or `GITHUB_TOKEN`, or log in with `gh auth login`) for private repos. The web app never holds a GitHub token, since scripts and extensions on a web page could read it: it downloads public repos itself, and for a private repo it uses the copy the CLI downloaded into the project folder (run `archcanvas validate` there, then Retry). Never commit `archcanvas/vendor/`: a copy present in a checkout is trusted, in CI too.

Exit codes: `0` nothing at or above the threshold, `1` findings at or above it (`validate`), a file `fmt` left as it is, or pending or skipped PostgreSQL cleanup, `2` the project cannot be evaluated (usage error, missing, unmarked or invalid `main.yaml`, or a base project that cannot be used).

With `--json`, an exit-`2` failure prints an `error` object instead of `result`. Its `code` is one of:

| Code | Meaning |
|------|---------|
| `usage` | A bad command, flag or argument, or no command |
| `project-not-found` | No `archcanvas/main.yaml` that starts with `apiVersion: archcanvas/v1` at `--root` or above the working directory (a `main.yaml` without that line is not a project) |
| `project-unloadable` | `main.yaml` is missing, unparseable or invalid, or the registry files cannot be read |
| `base-unreachable` | The base named by `extends` cannot be downloaded or is not a project (no network, a private repo without a token, a repo, commit or folder that does not exist, or a `main.yaml` without `apiVersion: archcanvas/v1`) |
| `base-unloadable` | The base's `main.yaml` is unparseable or invalid, or `extends` names no `projects:` entry or an entry that is not a valid pin |
| `extends-cycle` | The `extends` chain loops back on itself |
| `canvas-unknown` | `resolve --canvas` names no canvas in the resolved project |
| `address-invalid` | `placement` got a malformed address |
| `address-unknown` | `placement` got an address that names no node |
| `pin-invalid` | `update` got a name that `projects:` does not declare, or an entry that is not a valid pin |
| `pin-unreachable` | `update` could not reach the repository, download the new commit, or write `main.yaml` or the copy |
| `registry` | A registry request or installation failed |
| `community-opt-in` | The requested type lacks verified official status and requires explicit opt-in |
| `internal` | An unexpected failure inside the CLI |

### Running Tests

```bash
# Unit tests (Vitest)
npm test

# Unit tests in watch mode
npx vitest

# E2E tests (Playwright — builds first, runs against vite preview)
npm run test:e2e

# Type checking
npm run typecheck

# Linting
npm run lint
```

## Project Structure

```
archcanvas/
  src-web/
    components/       # React UI — canvas, nodes, edges, panels, toolbar, onboarding
    store/            # Zustand stores — graph, file, canvas, navigation, history, UI
    core/             # Pure TypeScript — graph engine, registry, layout, validation
    storage/          # YAML codec, file resolver, multi-file project loading
    platform/         # FileSystem abstraction — Web, Node.js, InMemory impls
    types/            # Zod schemas and TypeScript types
  test/               # Unit tests (Vitest) + E2E tests (Playwright)
  docs/
    archcanvas-v2-design.md   # Product & architecture design spec
    specs/                    # Technical specs for each initiative
    plans/                    # Implementation plans
    progress/                 # Recap/retrospective for each milestone
```

### Architecture Layers

The codebase follows strict layering — each layer only depends on the one below it:

| Layer | Purpose | Key constraint |
|-------|---------|---------------|
| **Presentation** | React components, hooks, Tailwind styles | Depends on State layer only |
| **State** | Zustand stores (thin, delegate to Core) | No business logic — orchestration only |
| **Core** | Graph engine, registry, layout, history | **Zero** React/DOM/platform dependencies |
| **Storage** | YAML read/write, file resolution | Pure I/O transformation |
| **Platform** | Web APIs, file system adapters | Abstraction boundary for OS features |

> For the full design rationale, see [docs/archcanvas-v2-design.md](docs/archcanvas-v2-design.md).

## Roadmap

### v1 — Current (pre-release)

- [x] Nestable canvas with dive-in/go-up navigation
- [x] YAML file format (`archcanvas/` folder, one file per canvas)
- [x] ~40 built-in NodeDefs across 9 namespaces
- [x] Project-local custom NodeDefs
- [x] Files-only agent integration: `archcanvas` CLI, file watching and reload
- [x] Onboarding wizard with a "Set up with your agent" prompt
- [x] Command palette with fuzzy search
- [x] Undo/redo (patch-based)
- [x] Entity system with cross-scope resolution
- [x] Protocol compatibility validation
- [x] Web app (Chromium; installable from Chrome)
- [ ] Release testing and E2E validation

### v2 — Near-term

- [ ] Export (Markdown, PNG, SVG, PDF)
- [ ] Visual git diff — highlight added/removed/modified nodes on canvas from YAML diffs
- [ ] Remote NodeDef registry — community-shared node types via HTTP API
- [ ] Starter architecture templates

### v3+ — Long-term

- [ ] Multiplayer coordination (conflict-aware editing, not real-time CRDT)
- [ ] Architecture validation (soft warnings driven by AI review hints)
- [ ] Code scaffolding from architecture (Dockerfiles, service stubs, API contracts)
- [ ] Registry governance (namespaces, verified publishers, versioning)

## Tech Stack

| Layer | Technology |
|-------|-----------|
| UI | React 19, Tailwind CSS 4, Radix UI, Animate UI |
| Canvas | @xyflow/react v12 |
| Layout | elkjs |
| State | Zustand 5, Immer |
| Validation | Zod 4 |
| Serialization | yaml (YAML 1.2) |
| Build | Vite 7, TypeScript 5.9 |
| Testing | Vitest 4, Playwright |
| Animation | Motion (Framer Motion) |
| Icons | Lucide React |

## License

Available under your choice of the [Elastic License 2.0 (ELv2)](LICENSE) or the [GNU Affero General Public License, version 3 only](LICENSE-AGPL) (`Elastic-2.0 OR AGPL-3.0-only`). The choice covers everything in this repository, including the `@archcanvas/react` package and the CLI.

- **Under ELv2** you're free to use, modify and self-host ArchCanvas. The main restriction: you may not offer it as a hosted or managed service to third parties.
- **Under the AGPL** its terms apply. In short: when you distribute ArchCanvas, or let others use a modified version over a network, you must make the complete source of your version available to them under the AGPL.

## Trademark attribution

The [Slonik logo](https://www.postgresql.org/media/img/about/press/elephant.png) identifies PostgreSQL® database nodes. Postgres, PostgreSQL and Slonik are trademarks or registered trademarks of the [PostgreSQL Community Association of Canada](https://www.postgresql.org/about/policies/trademarks/). ArchCanvas is an independent project.
