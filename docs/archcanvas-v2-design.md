# ArchCanvas v2 — Product & Architecture Design

> **Status**: Approved design spec for full rewrite
> **Date**: 2026-03-11
> **Audience**: Implementors (engineers), managers (task planning & splitting)

---

## Table of Contents

1. [Product Vision](#1-product-vision)
2. [Design Principles](#2-design-principles)
3. [Three Pillars: Software, Connections, Data](#3-three-pillars-software-connections-data)
4. [Data Model & File Format](#4-data-model--file-format)
5. [NodeDef System & Registry](#5-nodedef-system--registry)
6. [Application Architecture](#6-application-architecture)
7. [AI Integration](#7-ai-integration)
8. [Onboarding Flow](#8-onboarding-flow)
9. [Command Palette](#9-command-palette)
10. [Roadmap & Deferred Decisions](#10-roadmap--deferred-decisions)

---

## 1. Product Vision

ArchCanvas is a visual architecture design tool for **engineers and architects**. It renders software systems as interactive, nestable graphs on a canvas.

**The core loop**: AI uses ArchCanvas as the source of truth for code implementation and maintenance. Humans work only with the visualization. The architecture and codebase evolve together.

**Direction: files are the only integration point.** The in-app AI was removed on 2026-12-03. External agents work through the YAML files plus a command-line tool that checks their work and writes design files in two commands only (`update` moves a pin's `rev`; `fmt` rewrites files in the form the app saves) (see [The Headless CLI](#the-headless-cli)); the app watches the files and reloads them. The reason is coupling: an in-app agent ties every integration to one provider and one session, while files and a CLI work with any agent, in CI, and under code review. Sections 4 and 5 are the contract this rests on.

### Target Users

- Software engineers designing systems
- Architects documenting and evolving existing architectures
- AI agents that read/write architecture to drive code generation

### Platforms

| Platform | Technology | Timeline |
|----------|-----------|----------|
| **Web app** | React, served in Chromium browsers (Chrome, Edge, Brave); installable from Chrome | v1 |
| **`archcanvas` CLI** | Headless, shares core code with the app | v1 |

The Mac desktop app (Tauri) shipped until v0.24.0 and was retired on 2026-12-09: one implementation per feature, so the web app and the CLI remain.

### What ArchCanvas IS

- A visual architecture design tool backed by human-readable YAML files
- An AI-native tool: external agents edit the files and check them with the CLI; the app watches the files and reloads them
- A community-extensible platform through NodeDef definitions and a registry

### What ArchCanvas is NOT

- Not a runtime monitoring dashboard (no health/status indicators)
- Not a code editor (it links to code, doesn't contain it)
- Not a database modeling tool (it references entities, doesn't define schemas)

---

## 2. Design Principles

| Principle | Meaning |
|-----------|---------|
| **YAML is truth** | Human-readable files in `archcanvas/`, committed to git alongside source code. |
| **Closed-source app, open format** | The file format is open (YAML). The app and ecosystem are the product. |
| **Nodes are everything** | Every architectural concept is a node. Infrastructure, services, databases, queues — all nodes. Edges are just arrows between ports. |
| **Nestable by default** | Any node can contain child nodes. A canvas IS a node. Systems contain subsystems recursively. |
| **AI-native** | Any coding agent reads and writes the architecture as YAML files, checked with the headless CLI. The app has no AI of its own. |
| **Community-extensible** | NodeDefs define what types of nodes exist. Built-in set for onboarding. Community registry for sharing custom definitions. |
| **Git-friendly** | One YAML file per canvas scope. Meaningful diffs in PRs. Visual graph diff on roadmap. |

---

## 3. Three Pillars: Software, Connections, Data

Everything in ArchCanvas maps to one of three concepts:

| Pillar | Representation | Examples |
|--------|---------------|----------|
| **Software** | Nodes — services, databases, queues, functions, anything that runs or stores | Order Service, PostgreSQL, Kafka |
| **Connections** | Edges — direction, protocol, label, how software talks to each other | HTTP call, SQL query, Kafka publish |
| **Data** | Entities — logical domain objects that flow through connections | User, Order, Payment |

This keeps the conceptual surface small and easy to explain to users.

---

## 4. Data Model & File Format

### File Structure

```
project-root/
  archcanvas/
    main.yaml                        ← root canvas (entrypoint)
    svc-order-service.yaml           ← subsystem canvas (diveable)
    svc-user-service.yaml            ← subsystem canvas (diveable)
    nodedefs/                        ← project-local custom NodeDef types
      my-custom-node.yaml
```

**What makes a folder a project.** `archcanvas/main.yaml` has the line `apiVersion: archcanvas/v1` at column 0 (quotes and a trailing `# comment` are allowed). The folder name alone proves nothing, since other tools use `archcanvas/main.yaml` too: without the line the file is someone else's, so the app neither opens it nor onboards over it, and the CLI does not take the folder for a project. Only `main.yaml` carries the line; the other canvases keep `apiVersion: v1`. The folder has no leading dot so that iPad and Safari folder picks hand it over. A project still in the old folder (`archcanvas/` with a leading dot) is moved once with `archcanvas migrate`, the only code that knows the old name.

### Core Rule: One File Per Canvas

A node gets its own file **only if it's a canvas** — a subsystem the user can dive into and see a separate view. Leaf nodes (functions, databases, queues) are **always inline** in their parent canvas file.

This maps 1:1 to the user experience: each file = one zoom level.

| Project Size | Approximate File Count |
|-------------|----------------------|
| Small (5 services) | ~6 files |
| Medium (20 services, some nested) | ~25 files |
| Large (50+ services, 3 layers deep) | ~60 files |

### Loading Strategy

**Recursive per layer.** The app loads `main.yaml` first, then resolves `ref:` pointers to subsystem files. Each subsystem is loaded on demand when the user dives into it (or eagerly for search/AI purposes).

### Root Canvas File (`main.yaml`)

```yaml
apiVersion: archcanvas/v1            # marks the folder as a project (only in main.yaml)

# Project metadata (only in main.yaml)
project:
  name: E-commerce Platform
  description: Online marketplace with order management
  version: "1.0.0"

# Software — nodes in this scope
nodes:
  - id: svc-order-service
    ref: svc-order-service.yaml      # separate file (subsystem canvas)
  - id: svc-user-service
    ref: svc-user-service.yaml       # separate file (subsystem canvas)
  - id: db-postgres                    # inline leaf node
    type: postgres/server
    displayName: PostgreSQL
    jobs: [{ name: orders, type: data/database }]
    args:
      version: "16"
  - id: mq-kafka                      # inline leaf node
    type: messaging/message-queue
    displayName: Kafka
    args:
      engine: Kafka

# Data — entities used in this scope
entities:
  - name: Order
    description: Purchase order with line items and payment
    codeRefs: [src/domain/order/]
  - name: User
    description: System user with profile and authentication
    codeRefs: [src/domain/user/]

# Connections — edges between nodes in this scope
edges:
  - from: { node: svc-order-service, port: publish-out }
    to: { node: mq-kafka, port: publish-in }
    protocol: Kafka
    label: publish order events
    entities: [Order]
  - from: { node: svc-order-service }
    to: { node: db-postgres, port: query-in }
    protocol: SQL
    label: persist orders
    entities: [Order]
  # The reply leg of a request going the other way: the cycle check skips it.
  - from: { node: mq-kafka }
    to: { node: svc-order-service }
    protocol: Kafka
    label: delivery receipts
    callback: true
```

### Subsystem Canvas File (`svc-order-service.yaml`)

```yaml
id: svc-order-service
type: compute/service
displayName: Order Service
description: Handles order lifecycle — creation, validation, fulfillment
args:
  language: TypeScript
  framework: Express
  replicas: 2

# Optional instance-level metadata
codeRefs: [src/services/order/]
notes:
  - author: van
    content: "Needs circuit breaker for payment calls"
    tags: [reliability]

# --- Internal structure (this node is a subsystem canvas) ---

# Software
nodes:
  - id: api-handler
    type: compute/function
    displayName: API Handler
  - id: order-validator
    type: compute/function
    displayName: Order Validator
  - id: order-processor
    type: compute/function
    displayName: Order Processor

# Data
entities:
  - name: CreateOrderRequest
    description: Inbound order creation payload
    codeRefs: [src/services/order/dto/]

# Connections
edges:
  - from: { node: api-handler, port: out }
    to: { node: order-validator, port: in }
    label: validate order
    entities: [CreateOrderRequest]
```

Edges stay within their canvas, so this file cannot point at `db-postgres` in `main.yaml`. That edge is drawn in `main.yaml`, from `@svc-order-service/order-processor` to `db-postgres` (see Cross-Scope References below).

### Leaf Node (Inline)

Leaf nodes have no `nodes`, `entities`, or `edges` sections — just their identity and configuration:

```yaml
- id: db-postgres
  type: postgres/server
  displayName: PostgreSQL
  jobs: [{ name: orders, type: data/database }]
  args:
    version: "16"
    maxConnections: 100
  codeRefs: [src/db/migrations/]
```

`codeRefs` are plain strings, relative to the repo root, read literally (no globs). An earlier draft of this document used `{path, role}` objects; that form is not part of the format. A bare string is enough because the reader only needs to find the code, and a `role` taxonomy invites inconsistent labels that nothing consumes.

### Cross-Scope References

An edge reaches into a subsystem with `@<ref-node-id>/<node-id>`, where the first part is the id of a ref node in the current canvas and the second is a node inside the canvas it points to:

```yaml
# Inside main.yaml, which has a ref node "svc-order-service"
edges:
  - from: { node: api-gateway }
    to: { node: "@svc-order-service/api-handler" }
    protocol: HTTPS
```

The reference is resolved at load time, and an unresolvable one is reported rather than silently dropped. Why this shape and not `@root/<id>` (the earlier draft): `@root/` only reaches upward, so it hardcodes the idea that a child may peek at the root, and it breaks as soon as a subsystem is reused or nested. Naming the ref node makes the path follow the same `ref:` pointers the loader already walks, and reaches downward, where the cross-boundary edges an architect actually draws (a gateway to a service's handler) live.

### Key Rules Summary

1. **`main.yaml` is the entrypoint.** The app loads it first, then resolves `ref:` pointers.
2. **One file per canvas.** A file only exists for subsystem nodes that users can dive into.
3. **Leaf nodes are inline.** No file explosion for trivial components.
4. **Flat directory.** No subdirectories regardless of nesting depth.
5. **Edges are scoped.** Each file contains only the edges for its canvas level.
6. **Cross-scope via `@<ref-node-id>/<node-id>`.** An edge can end inside a subsystem it has a ref node for.
7. **Entities are scoped.** Defined per canvas file, referenced by name on edges.
8. **Positions are optional.** See below.

**Node positions.** A node without a `position` is placed by the app with ELK, in memory only: the file is not changed and the canvas stays clean. Agents do not write positions and keep any that exist. The first time the app writes a position into a canvas (a drag, an add at a position, a paste, a duplicate or Auto Layout), it also saves the displayed placement of every positionless node, as one undo step. In a patch file, entries without `add: true` are never pinned: the base owns their position. When some nodes already have positions, the positionless ones are placed as a block below them.

### Versioning and Unknown Fields

Canvases carry `apiVersion: v1`; a file without it is read as v0 and is still valid. The root `main.yaml` carries `apiVersion: archcanvas/v1` instead, which also marks the folder as a project (see [File Structure](#file-structure)). Layout files carry `kind` and `apiVersion`. The version changes only for breaking changes. New optional fields are added without a bump.

That policy only works if readers never destroy what they don't understand, so the format has an **unknown-field guarantee**: a reader preserves every field it doesn't recognise, at any level, through load and save. The alternative (strict schemas that drop or reject extras) would make every additive change a breaking one, and would let an older app silently delete data an agent or newer tool wrote. The cost is that **apps older than v1 strip unknown fields on save**, since they predate the guarantee; that is called out in the release notes. A file with an unsupported `apiVersion` is skipped with a finding rather than half-read.

### Addresses

Findings and queries both need to name "a thing" in the project. An address has two forms: `main` is a whole canvas (and everything nested below it), and `main:api` is one node in that canvas. The canvas name is the file name without `.yaml`; the root is `main`. In a project that extends another, canvas names stay the base's, so an address means the same thing in every project built on that base.

The `:` separator is why ids containing `:`, `/`, `@` or whitespace get a warning instead of being rejected: rejecting would make existing nodes unaddressable, and a warning is enough to steer new ids to kebab-case.

### Extending Projects: Patches and Zones

The canvas says what exists and what talks to what. Some facts about a design change from one installation to another: where things run, how trusted each place is, URLs, and components that only one installation has. The same edge can cross no boundary on a laptop and a trust boundary in a cluster. Those facts still describe the same design, so they are written the same way, as canvas content, and layered.

**A project may extend one other project.** Its canvases are then **patches** over that project's canvases. A product is built in layers, and each layer holds what is true for everything built on top of it:

```
core            archcanvas/main.yaml                    the base design
   ▲ extends
cloud           archcanvas/main.yaml   extends: core    + its own components; enriches core's nodes
   ▲ extends
installation    archcanvas/main.yaml   extends: cloud   + zones, trust, URLs, installation-only nodes
```

An installation is simply a project that extends the design it installs, and several installations of one design are several small projects, kept beside the design or in an infrastructure repository. The **resolved view** is the canvases with every patch applied down the whole chain; validation and the CLI analyse it.

- **Patches mirror the base.** `main.yaml` patches the base's `main.yaml`, and every other patch file is reached through the ref node of the subsystem it patches. Nodes match by id: a patch entry enriches a node, replaces its type, removes it, or, with `add: true`, adds a new one. A replacement must keep the ports the node's edges use. Fields merge by JSON Merge Patch (RFC 7386), with `remove: true` for removals and `add: true` for additions; using an existing standard keeps the merge rule small. Its one gap is that a list always replaces: an installation that only wants to add a code reference or an enforcement entry would have to copy the base's list and fall out of step when the base changes it. So an unordered list field in a patch may say `{ append: [...] }`, which keeps the base's entries and adds the new ones, skipping any it already holds; a plain list still replaces. `trustLevels` is ordered and is always replaced. A subsystem the extension adds is a plain canvas, not a patch, because it has no base counterpart.
- **Drift is reported when the pin moves.** A base is pinned to a commit, so it changes only when `rev` changes (Update or an edit of `rev`). A patch entry whose target the new commit renamed or deleted is then an error, never a quiet re-creation: an entry is an addition only when it says `add: true`, so an enrichment whose base edge has gone cannot bring the edge back, and an `add: true` entry the base has since gained is reported as already existing.
- **Zones are a role, not a type.** Any node with `contains` or `trust` is a zone. `contains` lists the nodes it holds, and a listed ref node brings its whole subsystem. The built-in `zone/*` types are ordinary container-shaped types (an icon and a description), and any type can be a zone. Zones are allowed on any canvas. Zones on a base are defaults for everything built on it: a product run by a single operator can declare its `operator` and `internet` zones there. An extension may patch zones like any other content. Weakening one is never silent, because the trust findings are computed on the resolved view: remove a guard and the crossing shows up as unenforced.
- **Placement comes from containment.** A node sits in the zone that lists it, or where its subsystem's ref node sits; a node neither does is unplaced, and `node-unplaced` (warning) says so once any zone sets `trust`. There is no catch-all zone. Two zones that both claim a node, with neither inside the other, are a conflict, not a silent pick.
- **Crossings are derived, never written.** An edge crosses when its ends sit in different trust zones, with direction `up`, `down`, `lateral` or `unknown`, so crossings can't drift from the edges. The alternative, authoring crossings by hand, duplicates the graph and goes stale.
- **Enforcement** is `enforcedBy` on the zone being entered or on the edge itself, or a target whose type carries the `trust-enforcer` tag. An unenforced crossing is a finding whose severity grows with the trust gained (`up` is worst). Enforcement is a claim by the author that tooling can check for presence, not for truth.
- **`acceptsFrom` allow-lists** answer "who may call this" directly, where trust levels only answer "how far apart". A drawn edge from a denied zone is an error. Listing a zone admits only its own trust domain, so a trust zone nested inside a listed zone must itself be listed; otherwise nesting a low-trust zone inside a high-trust one would quietly inherit its access.
- **`decision`** is a repo path or URL on a zone or enforcement entry saying why. It is documentation only and never counts as enforcement; a missing path is a finding.

**What an extending project reports.** Findings split by what they describe. Installation-level findings (zones, trust, placement, access, crossings and links) cover the whole resolved view, inherited content included: the installation genuinely carries an inherited risk, so an unenforced crossing in the base also fails the extension's CI until the extension guards it. Links belong here too, because whether a linked project resolves depends on whether the pinned project can be downloaded, not on who wrote the node. Content-level findings (integrity, type warnings, design rules, patch errors) are reported only for what the project added or changed. Untouched base content is the base's own CI's job, and repeating its findings in every extension would bury the extension's own.

**Paths are relative to the project that wrote them.** A base's `codeRefs` and decision records resolve against the base's folder, so they keep working in every project built on it. After `{ append }` one list holds entries from several projects, so ownership is tracked per entry: each path resolves from the folder of the project that wrote that entry. An extending project's registry stacks the built-ins, then each base's `nodedefs/` from the outermost base inward, then its own.

**Why not separate overlay files.** An earlier draft kept deployments in separate files that placed logical nodes into zones through `place:` lists. Review turned up three problems:
1. It was a second description beside the canvas, with its own syntax, that the app could not show.
2. Zone kinds became node types marked as a separate deployment layer, so one schema described two unrelated things and every consumer of node types had to filter them out.
3. The line between "logical" and "deployment" was never drawn: the canvas already held facts that vary from one installation to another.

Two other approaches were rejected. Zones only on the base canvas allow one installation per project, and the base stops being shared. Extension folders inside one repository, next to `projects:` links, would put the same idea in two places. Prior art for a base plus a patch: Docker Compose override files, Kustomize overlays and Structurizr's `extends`.

The app shows the resolved view and saves edits as patch entries in this project's own files; see [M5](#m5-the-combined-view-in-the-app). The agent-facing rules, finding ids, a worked example and a table mapping these terms to threat-modelling, IEC 62443, Zero Trust and C4 vocabulary live in [src-cli/guide.ts](../src-cli/guide.ts), which is also what `archcanvas guide` prints. They are not repeated here so there is one place to keep current.

### Project Links

A project that builds on another can stand in for one of its top-level nodes with `link: { project, node }` on an inline node, resolved through a `projects:` map in `main.yaml`. Each `projects:` entry is a git pin: `git: https://github.com/<owner>/<repo>`, `rev: <40-hex commit>` and an optional `path:` folder inside the repo. The app and the CLI download the pinned commit's `archcanvas/` into the opened project's git-ignored `archcanvas/vendor/`; `archcanvas update <name>` moves a pin to the default branch head, and private repos need a token, which only the CLI uses (`GH_TOKEN`, `GITHUB_TOKEN` or `gh auth token`). The web app never holds one, because page scripts and extensions could read any token it kept: for a private repo it reads the verified copy the CLI downloaded. The stand-in is an ordinary node of the local project (it can be placed and connected), and only top-level nodes of the linked project are addressable. Linking is shallow on purpose: following links into nested subsystems would make one project's validity depend on another's internals. An unreachable linked project is information by default and an error under `--require-projects`, because a pinned project can be temporarily unreachable (offline, no token) while CI should insist on it.

Links and `extends` share the `projects:` table but do different jobs, so both stay. `extends` is inheritance: one parent, whose whole design you take and patch, internals included. `link` is composition: another project's top-level node as a black box, any number of times. A project can extend `core` and still link to an outside service's map. A link into a project that extends another resolves against that project's resolved root.

### The Headless CLI

`archcanvas` is a command-line tool for agents and CI, compiled to a single binary. Agents edit the YAML, and the tool says whether the result is sound. Apart from the one-time `migrate`, which moves a project from the old folder (`archcanvas/` with a leading dot) to `archcanvas/`, marks its `main.yaml` and turns a root `default:` zone into an explicit `contains` list, it writes design files in two commands only: `update` moves a pin's `rev` in `main.yaml` with a layout-preserving text edit, and `fmt` rewrites the project's canvas files in the one form the app saves, never changing data (a file with YAML comments, which that form cannot hold, is left as it is). So the files have one form whichever tool writes them, and the git history stays the record of change. Downloaded projects go to `archcanvas/vendor/`, which is git-ignored.

| Command | Purpose |
|---------|---------|
| `validate` | Check the resolved project and report findings |
| `catalog` | List node types (arguments, ports, source), including those inherited from a base |
| `guide` | Print the agent-facing format guide |
| `zones` | Show the zone tree, trust levels and `extends` chain |
| `crossings` | List derived crossings with direction and enforcement |
| `placement` | Show the zone a node sits in, and why |
| `resolve` | Print a resolved canvas as YAML |
| `version` | Print the version |

With `--json` stdout is a single versioned document, so a pipeline never has to parse prose. Exit codes: `0` nothing at or above the threshold, `1` findings at or above it (`validate` only), `2` the project cannot be evaluated, which includes a base project that cannot be reached, loaded, or that loops. It shares its core with the app (parsing, registry, graph, patch and zone logic) rather than reimplementing it, so the CLI and the canvas cannot disagree about what is valid. The format reference an agent reads is [src-cli/guide.ts](../src-cli/guide.ts).

---

## 5. NodeDef System & Registry

### What is a NodeDef?

A NodeDef defines a **type** of node — its identity, visual appearance, configurable properties, connection points, nesting rules, and AI hints. It's a YAML file that acts as a blueprint.

When a user drops a "Database" on the canvas, the app looks up the `data/database` NodeDef to know what shape to draw, what properties to show in the panel, and what ports are available for connections.

### Stack Types and Jobs

Install the PostgreSQL server used in the examples with `archcanvas install postgres/server`. The server starts with a database job when added from the palette. A connection drawn from its backup port belongs to the server even when it has just one job. To model a separate connection pooler, install `postgres/pgbouncer`. Both types receive official updates after installation.

One real thing often does several jobs, such as a data service that is both a database and a cache. A NodeDef with no `spec.implements` is a **job type**. A NodeDef that lists job types in `spec.implements` (unversioned `namespace/name` entries, the first being the default job) is a **stack type**. A node of a stack type lists what it does in `jobs:`, each job having a `type`, a `name` unique within the node, and its own `args`; an arrow end may name one with `job:`, which is required when the node has two or more jobs (unless the arrow is on one of the stack type's own ports). Review rules and trust checks treat a node as each job it does. A job is deliberately not a contained node: `contains` means placement (where a thing runs), a node sits in only one place, and doing a job is a different relation.

### NodeDef Structure

```yaml
kind: NodeDef
apiVersion: v1

metadata:
  name: service                    # machine key (unique within namespace)
  namespace: compute               # registry grouping + palette category
  version: "1.0.0"                 # semver for update tracking
  displayName: Service             # what users see
  description: "A deployable backend service that handles business logic"
  icon: Server                     # Lucide icon name
  tags: [backend, microservice]    # searchable labels for command palette
  shape: rectangle                 # visual shape on canvas

spec:
  args:                            # configurable properties per instance
    - name: language
      type: enum
      required: true
      options: [TypeScript, Python, Go, Java, Rust, "C#"]
      default: TypeScript
      description: Primary programming language
    - name: framework
      type: string
      description: Web framework used
      default: Express
    - name: replicas
      type: number
      description: Number of running instances
      default: 1

  ports:                           # connection points for edges
    - name: http-in
      direction: inbound
      protocol: [HTTP, HTTPS]
      description: Incoming HTTP requests
    - name: http-out
      direction: outbound
      protocol: [HTTP, HTTPS]
      description: Outgoing HTTP requests
    - name: grpc-in
      direction: inbound
      protocol: [gRPC]
      description: Incoming gRPC calls
    - name: grpc-out
      direction: outbound
      protocol: [gRPC]
      description: Outgoing gRPC calls

  children:                        # what node types can nest inside
    - nodedef: compute/function
      min: 0
      max: 50

  ai:                              # guidance for AI reasoning
    context: "This is a backend service. Consider its API surface, dependencies, scaling needs, and failure modes."
    reviewHints:
      - Check for single points of failure
      - Verify health check endpoint exists
      - Consider circuit breakers for outbound calls

variants:                          # quick-start presets
  - name: REST API
    description: RESTful HTTP service
    args:
      framework: Express
  - name: gRPC Service
    description: gRPC-based microservice
    args:
      framework: gRPC
```

### NodeDef Attribute Reference

| Group | Fields | Purpose |
|-------|--------|---------|
| **metadata** | name, namespace, version, displayName, description, icon, tags, shape | Identity and visual appearance |
| **spec.args** | name, type, required, options, default, description | Configurable properties shown in the detail panel |
| **spec.ports** | name, direction, protocol, description | Connection points — edges attach to ports |
| **spec.children** | nodedef, min, max | What node types can nest inside (makes it a canvas) |
| **spec.ai** | context, reviewHints | Injected into AI prompts when reasoning about this node |
| **variants** | name, description, args | Pre-filled configurations for quick creation |

#### Arg types

| Type | Description |
|------|-------------|
| `string` | Free text |
| `number` | Numeric value |
| `boolean` | True/false toggle |
| `enum` | Pick from `options` list |
| `duration` | Time duration (e.g., "30s", "5m") |

#### Port directions

| Direction | Meaning |
|-----------|---------|
| `inbound` | Receives connections from other nodes |
| `outbound` | Sends connections to other nodes |

#### Shapes

| Outline | Meaning |
|-------|-------------|
| `rectangle` (the box) | Runs code: services, functions, workers |
| `cylinder` | Keeps data: databases, caches, storage |
| `pipe` | Carries messages: queues, streams, topics |
| `stadium` | Where requests come in: gateways, webhooks, CDNs |
| `container` | Holds other nodes: subsystems and `compute/container`. Zone types declare it too, but a zone is drawn as a frame |
| zone (frame) | Every zone, whatever its type's outline: a solid line around the nodes its `contains` lists on the same canvas. Heavy when the zone sets `trust` (a trust boundary), thin when it only groups. Not a `shape` value; a ref node that is a zone keeps its box |

Other outlines are available to custom types: `hexagon`, `parallelogram`, `cloud`, `document`, `badge`, `diamond`, `trapezoid`, `octagon`, `pentagon`, `arrow-right`, `rounded-rect`, or a custom `clipPath`. Where a thing runs and whose it is go in zones, not outlines: `zone/vendor` and `zone/cloud-account` carry the cloud mark.

**Zones are drawn as frames.** A frame's size and position come from its members plus padding and are never stored; the zone's own `position` is used only while it has no members. Nested zones draw nested frames. A frame is drawn only around listed members. Membership a frame can't show (a subsystem inheriting its ref node's zone) is an "In zone" label beside the breadcrumb. A non-member whose stored position falls inside a frame is shown moved out without writing the file. Dragging a node across a frame edge changes `contains` only after a confirmation dialog, in one undo step.

### Built-in NodeDefs

Ships with the app. Covers the most common architecture components:

| Namespace | Nodes |
|-----------|-------|
| **compute** | service, function, worker, container, cron-job |
| **data** | database, cache, object-storage, search-index |
| **messaging** | message-queue, event-bus, stream-processor, notification |
| **network** | api-gateway, load-balancer, cdn |
| **client** | web-app, mobile-app, cli |
| **integration** | third-party-api, webhook, etl-pipeline |
| **security** | auth-provider, vault, waf |
| **observability** | logging, monitoring, tracing |
| **ai** | llm-provider, vector-store, agent, rag-pipeline |
| **zone** | environment, region, network, cluster, namespace, host, cloud-account, vendor |

~40 built-in types. Enough to model most systems without custom definitions.

### Registry Architecture

Three layers, loaded in priority order:

```
1. Project-local (archcanvas/nodedefs/)    ← highest priority (team overrides)
2. Built-in (ships with app)               ← always available
3. Remote registry (network)               ← community-shared, fetched on demand
```

#### Project-Local NodeDefs

```
archcanvas/
  nodedefs/
    my-custom-node.yaml
    internal-service.yaml
```

Loaded on project open. If a project-local NodeDef has the same `namespace/name` as a built-in, the project-local version wins when its version is higher than the built-in's, or when the lockfile records it as the project's own; an unrecorded copy that is not newer loses, with a warning.

#### Remote Registry

Community-extensible via HTTP API:

```
GET  /nodedefs                    ← list / search
GET  /nodedefs/:namespace/:name   ← fetch a single NodeDef
POST /nodedefs                    ← publish (authenticated)
```

User workflow:
1. Search "kubernetes" in command palette
2. App queries remote registry
3. Results: `kubernetes/pod`, `kubernetes/deployment`, `kubernetes/ingress`
4. User installs → downloaded to `archcanvas/nodedefs/` and cached
5. Available in the project from now on

Registry hosting, governance, and publishing are deferred to v2.

### Protocol Compatibility Matrix

Defined **globally in the app**, not per NodeDef. Controls which ports can connect.

When a user drags an edge from `http-out` (protocol: HTTP) to `query-in` (protocol: SQL), the app checks the matrix. If the protocols aren't compatible, it warns.

The matrix is a simple lookup table shipped with the app and updatable in future versions.

---

## 6. Application Architecture

### Tech Stack

| Layer | Technology | Rationale |
|-------|-----------|-----------|
| **UI framework** | React 19 | Proven, large ecosystem, current team knowledge |
| **Build** | Vite 6 | Fast HMR |
| **Canvas** | @xyflow/react v12 | Best React graph library, handles pan/zoom/edges |
| **Layout engine** | elkjs | Automatic graph layout (ELK compiled to JS) |
| **Styling** | Tailwind CSS 4 + shadcn/ui | Utility-first, consistent component library |
| **State** | Zustand | Lightweight, focused stores, no boilerplate |
| **Agent integration** | YAML files + headless CLI | Works with any agent, in CI, and under code review |
| **Serialization** | YAML (yaml package) | Human-readable source of truth |
| **Validation** | Zod | Schema validation at all boundaries |
| **Icons** | Lucide React | Clean icon set, NodeDefs reference by name |
| **Testing** | Vitest + Playwright | Unit + e2e |

### Module Architecture

Strict layering. Each layer only depends on the one below it.

```
┌─────────────────────────────────────────────┐
│              Presentation Layer              │
│  React components, hooks, Tailwind styles   │
│  Canvas, panels, dialogs, command palette   │
├─────────────────────────────────────────────┤
│               State Layer                   │
│  Zustand stores (thin, delegate to core)    │
├─────────────────────────────────────────────┤
│                Core Layer                   │
│  Pure TypeScript — no React, no DOM, no UI  │
│  Graph engine, registry, layout, history    │
├─────────────────────────────────────────────┤
│              Storage Layer                  │
│  YAML read/write, file resolution, cache    │
├─────────────────────────────────────────────┤
│             Platform Layer                  │
│  Web APIs, file system adapter              │
└─────────────────────────────────────────────┘
```

**Critical rule**: The Core Layer has **zero** dependency on React, DOM, or any platform API. It is pure TypeScript functions. This is the most important architectural constraint.

### Core Layer

```
core/
  graph/
    engine.ts          ← CRUD operations on the graph (pure functions)
    query.ts           ← search, filter, traverse, flatten
    validation.ts      ← graph integrity checks
  registry/
    core.ts            ← NodeDef registry (resolve, search, list)
    validator.ts       ← Zod schema for NodeDef validation
    loader.ts          ← load from builtin / project-local / remote
  layout/
    elk.ts             ← auto-layout via elkjs
  history/
    undoManager.ts     ← action-level undo/redo (patch-based via Immer)
  entity/
    resolver.ts        ← resolve entity references, cross-scope lookup
```

### State Layer (Zustand Stores)

Thin stores that delegate business logic to core functions. Each has a single responsibility.

| Store | Responsibility |
|-------|---------------|
| **graphStore** | Current graph state, delegates mutations to `core/graph/engine` |
| **fileStore** | Open/save/watch YAML files, dirty tracking |
| **registryStore** | Reactive bridge to `core/registry` |
| **historyStore** | Undo/redo stack, delegates to `core/history/undoManager` |
| **canvasStore** | Viewport, selection, draft edges (UI-only state) |
| **navigationStore** | Breadcrumb, dive-in/go-up between canvas layers |
| **uiStore** | Panel sizes, dialog state, command palette open/closed |

**Cross-store communication**: Stores read each other via `getState()`. Side effects (notifications, auto-save triggers) flow through a lightweight event bus, not direct store-to-store calls.

### Presentation Layer

```
components/
  canvas/
    Canvas.tsx                ← thin wrapper, delegates to hooks
    hooks/
      useCanvasRenderer.ts    ← core graph → React Flow nodes/edges
      useCanvasInteractions.ts
      useCanvasKeyboard.ts
      useCanvasNavigation.ts  ← dive-in / go-up
  nodes/
    NodeRenderer.tsx          ← resolves NodeDef → shape, icon, ports
    ZoneFrameRenderer.tsx     ← draws a zone as a frame round its members
  edges/
    EdgeRenderer.tsx          ← renders based on protocol
  panels/
    NodeDetailPanel.tsx
    EntityPanel.tsx           ← browse entities in current scope
  shared/
    CommandPalette.tsx        ← Cmd+K unified search (pluggable providers)
  dialogs/
    registry.ts              ← self-registering dialog pattern
    DialogHost.tsx
```

### Platform Layer

```
platform/
  fileSystem.ts     ← interface for read/write/watch files
  web.ts            ← Web implementation (File System Access API)
  clipboard.ts
```

### Implementation Note: Module Reuse

Some modules from the current v1 codebase may be stable enough to reuse in the rewrite rather than rebuild from scratch. Candidates include:

- `core/graph/` — graphEngine, graphQuery (pure functions)
- `core/registry/` — RegistryManagerCore, nodedefValidator
- `core/layout/` — elkLayout
- `core/history/` — undoManager
- `core/platform/` — adapter interfaces

**Action item**: Evaluate each module at implementation phase for reuse viability. The binary/protobuf-specific code (codec, fileIO) will need rewriting for YAML.

---

### M5: The Combined View in the App

When a project has `extends`, the app loads the base chain from the pinned commits' verified copies in `archcanvas/vendor/` (it downloads a public repository itself; the CLI downloads a private one, because the web app holds no GitHub token) and shows the resolved canvases instead of the raw patch files. Base nodes keep their types and cannot be dragged; what this project added or changed is marked with the visual-diff styling, and removed base nodes appear as faded ghosts. Combined data is derived, never stored: `fileStore` keeps exactly what each file holds, so saving writes only this project's patch entries (targeted edits, `remove: true` for deleted base nodes) and the base is never written. A pinned commit never changes, so the base is not watched; moving the pin (Update) reloads it. While the base is not ready (downloading, private and not yet downloaded by the CLI, or failed), the app shows only this project's files and a banner explains why.

## 7. AI Integration

> The in-app AI was removed on 2026-12-03; the `archcanvas/` files are the only integration point, and the app watches and reloads them.

---

## 8. Onboarding Flow

### Decision Tree

```
Open project directory
  │
  ├─ archcanvas/main.yaml has content but no apiVersion: archcanvas/v1 line?
  │    → Refuse: another tool's file; nothing is written
  │
  ├─ archcanvas/main.yaml marked and populated (nodes, edges, entities or extends)?
  │    → Load and render the canvas
  │
  └─ No archcanvas/ folder, or main.yaml missing, empty or with an empty canvas?
       ├─ A marked main.yaml at the top of the picked folder (a project's own archcanvas/)?
       │    → Refuse: open the folder that contains it; nothing is written
       ├─ The folder can be written?
       │    → Show onboarding wizard (nothing is written until the user chooses)
       └─ A view-only copy?
            → "This folder has no ArchCanvas project."
```

While a project is open, a `main.yaml` that loses the line on disk makes the root read-only, as an unparseable one does, until the line is back.

### Onboarding Wizard

A short guided flow with one question, "How should we initialize?". It asks nothing about the project; the name is the folder's.

- **Option A**: "Set up with your agent" — the app shows a prompt (including the format guide) to copy into any coding agent, which maps the codebase into `archcanvas/*.yaml`. "Open canvas" creates `archcanvas/main.yaml` (a blank canvas named after the project folder) only if it is missing or empty, then opens the canvas; the app watches the files and the canvas updates as the agent writes
- **Option B**: "Blank Canvas" — the same blank `main.yaml`, written only if missing or empty
- **Option C**: "Start from Template" (microservices starter, monolith, etc.) — writes the template as `main.yaml`

A `main.yaml` that already has content is never overwritten by A or B.

---

## 9. Command Palette

### Unified `Cmd+K` Overlay

Single search box, categorized results. Inspired by VS Code / Raycast.

```
┌─────────────────────────────────────┐
│  Search nodes, actions, types...    │
├─────────────────────────────────────┤
│  NODES IN GRAPH                     │
│    Order Service          compute   │
│    PostgreSQL             data      │
│    Kafka                  messaging │
│  ACTIONS                            │
│    Add Node...                      │
│    Auto-layout                      │
│    Undo                             │
│  NODE TYPES                         │
│    Service         compute/service  │
│    Database        data/database    │
│    Message Queue   messaging/mq     │
└─────────────────────────────────────┘
```

### Search Categories

| Category | Source | Action on Select |
|----------|--------|-----------------|
| **Nodes in graph** | Current scope's nodes | Navigate to / select the node on canvas |
| **Actions** | Registered app commands | Execute the action |
| **Node types** | Registry (builtin + local + installed) | Opens "add node" flow with type pre-selected |
| **Entities** | Current scope's entities | Navigate to the edge(s) that reference it |
| **Scopes** | All canvas files in project | Dive into that scope |

### Keyboard Shortcuts

- `Cmd+K` — open palette
- Type to filter (fuzzy matching)
- Arrow keys to navigate, Enter to select, Esc to close
- Prefix shortcuts for power users:
  - `> ` — actions only
  - `@ ` — nodes only
  - `# ` — entities only

### Design Constraint: Pluggable UX

The command palette must be designed with a **pluggable result provider pattern**. Adding new categories, changing ranking logic, or modifying the UX should not require touching the core search logic. Each category registers a provider:

```typescript
interface PaletteProvider {
  category: string
  search(query: string): PaletteResult[]
  onSelect(result: PaletteResult): void
}
```

New categories are added by registering new providers, not by modifying the palette component.

---

## 10. Roadmap & Deferred Decisions

### v1 — Initial Release

| Feature | Description |
|---------|-------------|
| Nestable canvas | Dive-in / go-up between scope levels |
| YAML file format | `archcanvas/` folder, one file per canvas, flat directory |
| Built-in NodeDefs | ~40 types across 9 namespaces |
| Project-local NodeDefs | Custom types in `archcanvas/nodedefs/` |
| Agent integration | `archcanvas` CLI plus file watching and reload |
| Onboarding wizard | Guided init: set up with your agent, blank canvas or template |
| Command palette | Unified Cmd+K with pluggable providers |
| In-app undo/redo | Action-level, patch-based |
| Entities | Logical domain objects on edges, scoped per canvas |
| Protocol compatibility | Global matrix for edge validation |
| Web app | Browser-based, same codebase |

### v2 — Near-Term Roadmap

| Feature | Notes |
|---------|-------|
| **Export** | Markdown, PNG, SVG, PDF. |
| **Visual git diff** | Parse YAML diffs → highlight added/removed/modified nodes on canvas. Killer feature for PR reviews. |
| **Remote NodeDef registry** | HTTP API for community-shared NodeDefs. Search, install, publish. |
| **Templates** | Starter architectures for onboarding Option C. |
| **Resolved view in the app (extending projects)** | Show an extending project as its resolved view: base nodes drawn inside their zones; what the project added or changed marked with the visual-diff engine, compared against the base; and editing the patches. The base is a pinned project, downloaded from GitHub into the opened folder's `archcanvas/vendor/`. See [Extending Projects](#extending-projects-patches-and-zones). |

### v3+ — Long-Term Roadmap

| Feature | Notes |
|---------|-------|
| **Multiplayer coordination** | Conflict-aware editing (detect concurrent changes, assist merge). Not real-time CRDT. |
| **Architecture validation** | Soft warnings ("this DB has no backup"), driven by AI review hints. Not hard blocks. |
| **Code scaffolding** | AI generates boilerplate from architecture (Dockerfiles, service stubs, API contracts). |
| **Registry governance** | Namespaces, verified publishers, versioning, deprecation. npm-like ecosystem. |

### Deferred Decisions

To be resolved during implementation:

| Decision | Context |
|----------|---------|
| **Cross-scope reference syntax** | Decided: `@<ref-node-id>/<node-id>`, written in the parent canvas, reaches one level into a subsystem through its ref node. See Cross-Scope References. |
| **NodeDef shape extensibility** | Five built-in outlines plus extra outlines for custom types. Community may want custom SVGs. Decide when building remote registry. |
