// These three go with src-cli/commands/migrate.ts: delete them, their uses below and the
// `archcanvas migrate` line in the command list when the command goes.
/** Added to the sentence on the files the CLI edits. */
const MIGRATE_EDITS = `, and the one-time \`migrate\` moves a project from the old folder (section 11) to \`archcanvas/\`, marks its \`main.yaml\` and rewrites the old catch-all zone as an explicit \`contains\` list`;
/** Follows `fmt` where `update` is called the only other command that writes a project file. */
const MIGRATE_ALSO = ` and the one-time \`migrate\``;
const MIGRATE_GUIDE = `- \`migrate\`: a one-time move for a project that still has the old folder (\`archcanvas/\` with a leading dot). It moves it to \`archcanvas/\`, puts \`apiVersion: archcanvas/v1\` first in its \`main.yaml\`, and deletes \`archcanvas/vendor/\`. It also turns a root \`default: <zone>\` into that zone's explicit \`contains\` list: every root node no zone lists (except the zone itself, zones that hold it, and zones that set \`trust\`), in canvas order, then it removes the \`default:\` line. In an extending project the ids go in through \`contains: { append: [...] }\` on the zone's patch entry. A \`main.yaml\` with YAML comments, or with data the canonical form would change (as \`fmt\` lists it), is left unchanged (exit \`1\`, naming the zone and the ids, with \`left\` saying why); a zone name that matches no zone, or an empty \`default:\`, just loses the line. Step 1 reads no resolved view and needs no network, and it is the only command that works on the old folder; step 2 reads the resolved view, so it may download a pinned base (and needs the token a private base requires), which is why step 1 deletes \`vendor/\` first. It writes \`main.yaml\` and moves the folder. It refuses when \`archcanvas/\` already exists, and prints "Already migrated." when the project is already in the new layout. If it fails before the move, run it again. Result: \`{ root, renamed, vendorRemoved, defaultZone?, listed?, left?: { reason: 'comments' | 'would-change', lines? } }\`.`;

export const GUIDE_MARKDOWN = `# ArchCanvas format guide for AI agents

ArchCanvas keeps a software architecture as YAML files under \`archcanvas/\`. You edit those files directly. The \`archcanvas\` CLI checks your work and describes what exists. The following commands edit design files. \`update\` moves a pin's \`rev\` in \`main.yaml\` and \`fmt\` rewrites them in the form the app saves${MIGRATE_EDITS}; downloaded projects go to \`archcanvas/vendor/\`.

Use \`archcanvas install\` to add a registry type. Only \`archcanvas migrate --postgres-stack --write\` applies the optional cleanup of retired database fields.

The loop: edit YAML, run \`archcanvas fmt\` and \`archcanvas validate\`, fix findings, repeat. Run \`archcanvas catalog\` before choosing node types.

## 1. Files and the loop

- Every file is plain YAML. Edit it like source code and commit it with git.
- There is nothing to notify and no save step. A running ArchCanvas app watches the files and reloads them when they change, and shows a project that extends another as one combined canvas.
- \`archcanvas validate\` exits \`0\` (clean), \`1\` (findings at or above \`--fail-on\`) or \`2\` (cannot evaluate).
- Fields you do not know are preserved. Never delete a field only because you do not recognise it.
- Do not write YAML comments. The app and \`archcanvas fmt\` write files without them, so a comment is lost on the next save, and \`validate\` reports any it finds (\`yaml-comment\`). Put what a reader needs in a \`description\`: the canvas's for a note about the whole file, a node's or an entity's for a note about it. In a patch file (section 7) a \`description\` replaces the base's text in the combined view, so use one the file already sets, or delete the comment. An edge has no description: delete a note about one, or say it in its \`label\` if it belongs on the canvas. The comments in this guide's examples explain them to you; leave them out of the files.
- After editing, run \`archcanvas fmt\`. It rewrites this project's canvas files in the one form the app saves, so a later save in the app changes only the lines it edits. It never changes data: a file with comments, or with YAML its form would change (a tag, an integer past 2^53, a non-string or repeated key), is listed and left as it is.

## 2. File layout

~~~
<repo>/archcanvas/
  main.yaml            root canvas (required); may carry project:, projects:, extends: and trustLevels:
  api.yaml             subsystem canvases, flat; the file name is the canvas name
  nodedefs/            project-local node types (optional)
  vendor/              downloaded copies of pinned projects (section 7); git-ignored, never edited
  layout/              node positions (planned for a later release)
~~~

- Subsystem files are flat: \`archcanvas/<name>.yaml\`, never nested folders. File names are unique across the project. A \`ref\` is that file name, ending in \`.yaml\` (\`ref: orders.yaml\`); a path, a folder or another extension is a \`ref-invalid\` error.
- In a project that extends another (section 7), every canvas file is a patch over the base, not a full canvas.
- Do not write node positions, and keep any that are already there. The app places nodes that have no position; once someone arranges a canvas in the app, it saves every node's position.
- Leave \`nodedefs/\` and \`registry.lock.yaml\` alone unless you are defining a new type.
- Every file and folder ArchCanvas reads must be real, not a symbolic link. ArchCanvas never follows a link below the project root, in the app or the CLI: a file reached through one counts as missing, and the CLI writes nothing through it. \`validate\` names each link it met (\`symlink-ignored\`). To reuse another project's design, pin that project (section 7).

## 3. Canvas format

~~~yaml
apiVersion: archcanvas/v1        # first line of main.yaml: it marks the project (section 10)
project:
  name: Example Platform
  description: One line about the system.
nodes:
  - id: api                       # unique within this canvas
    type: compute/service         # namespace/name from \`archcanvas catalog\`
    displayName: API
    description: Public HTTP API.
    args: { language: Go }        # names and values from the catalog entry
    codeRefs: [services/api]      # repo-relative paths; files or directories
    notes:
      - { author: agent, content: Rate limited per tenant. }
  - id: object-store
    type: data/object-storage
  - id: agent-runtime             # a subsystem: a ref node, no type
    ref: agent-runtime.yaml       # file inside archcanvas/
edges:
  - from: { node: api }
    to: { node: object-store }     # add port: <name> only to pin a port
    protocol: HTTPS
    label: artifacts
    entities: [Artifact]
entities:
  - name: Artifact
    description: A build output.
    codeRefs: [src/artifact.ts]
~~~

- **Nodes.** An inline node has \`id\` and \`type\`. A ref node has \`id\` and \`ref\`, and stands for a whole subsystem canvas. Model a subsystem by writing the new canvas file and a ref node for it.
- **Edges.** \`from\` and \`to\` are \`{node, port?}\`. \`protocol\`, \`label\`, \`entities\` and \`notes\` are optional. Ports must exist on the node type, with the right direction. Mark an edge \`callback: true\` when it is the reply to a request going the other way (a payment provider's webhook back into the service that called it): the cycle check skips it, and trust-crossing checks still count it. Do not delete or invert a real arrow to clear a \`circular-dependency\` warning.
- **Jobs.** A node of a stack type (section 5) lists what it does in \`jobs:\`, inline nodes only. Each job is \`{ type, name, displayName?, description?, args?, notes?, codeRefs? }\`. \`name\` matches \`^[a-z][a-z0-9-]*$\` and is unique within the node: a name that breaks the pattern is a schema error and the file does not load, and two jobs with one name give \`job-name-duplicate\` (error). \`args\` are checked against the job's type like a node's own.
- **An arrow end** may also name a job: \`{ node, port?, job? }\`. See "Stack types and jobs" in section 5 for when it must.
- **Entities** are domain objects (\`Order\`, \`Artifact\`) defined once per canvas and referenced by name from edges.
- **Notes** are \`{author, content, tags?}\`. Use them for decisions and caveats worth keeping.
- **Zones.** Only \`contains\` or \`trust\` makes a node a zone. \`acceptsFrom\`, \`enforcedBy\` and \`decision\` apply only on a zone; on any other node they give \`zone-field-ignored\` (warning). Zones describe where things run and how far each place is trusted (section 6).
- **\`codeRefs\`** are plain strings relative to the repo root, read literally (no globs). A missing path gives \`coderef-missing\` (warning); an absolute path or one that climbs above the repo root gives \`coderef-outside-root\` (warning).
- Keep ids kebab-case. Ids containing \`:\`, \`/\`, \`@\` or whitespace give \`address-unsafe-id\` (warning).

## 4. Addresses and cross-scope endpoints

~~~
main                    a whole canvas (and everything nested below it)
main:api                one node in that canvas
agent-runtime:worker    a node in the subsystem file agent-runtime.yaml
~~~

- The canvas name is the file name without \`.yaml\`; the root is \`main\`.
- An edge can reach inside a subsystem with \`@<ref-node-id>/<node-id>\`:

~~~yaml
edges:
  - from: { node: api }
    to: { node: "@agent-runtime/worker" }
~~~

- An unresolvable endpoint gives \`cross-scope-ref-unresolved\` or \`edge-endpoint-missing\` (errors). Duplicate ids in one canvas give \`node-id-duplicate\` (error).
- \`archcanvas placement\` also accepts a subsystem's canvas name (\`agent-runtime\`) and answers for the ref node that points at it.

## 5. Node types

Run \`archcanvas catalog\` (add \`--json\` for args, ports and protocols). Format is \`namespace/name\`, for example \`compute/service\`.

- Use the catalog entry's arg names, enum options and port names exactly.
- A type that is not in the catalog gives \`unknown-node-type\`; a bad arg gives \`invalid-arg\`; a bad port gives \`unknown-port\` (all warnings).
- The \`source\` field says where the type came from. From highest priority to lowest: \`project\`, \`community\`, \`official\`, \`base\`, \`builtin\`.
- A project that extends another inherits the base's types (\`source: base\`), stacked from the outermost base inward. Its own \`nodedefs/\` definition of the same type wins. A definition of a built-in type that the lockfile does not record as the project's own is used only when its version is higher than the built-in's. An \`official\` copy is used only when it is at least as new as the \`base\` or built-in type of the same name; otherwise the \`base\` or built-in type is used.
- \`catalog\` resolves the \`extends\` chain like \`validate\` does, so \`main.yaml\` and every base must load.
- A base whose type definitions have problems gives one \`file-invalid\` finding at info in the extending project, with \`project\` set, because types it defines may be missing, so \`unknown-node-type\` may follow. Run \`validate\` in that base to see the problems themselves.
- Prefer a project-specific type over a generic one when it matches the domain.
- Built-in outlines say the job. A box (\`rectangle\`) runs code, a cylinder keeps data, a pipe carries messages, a stadium is where requests come in, and a container holds other nodes. Custom types may use any outline the format allows, \`pipe\` included.
- An outline never says where a thing runs or whose it is. That goes in zones. Put services you call but do not run inside a \`zone/vendor\` (section 6).

Find official types with \`archcanvas search postgres\` or \`archcanvas search --implements data/database\`. Install one with \`archcanvas install postgres/server\` and run \`archcanvas catalog\` again. Both registry commands require \`--include-community\` for community types. Installation writes the requested definition and its lockfile entry. Missing job types are listed with suggested commands. The app keeps installed official types current. Community updates are manual.

### Stack types and jobs

One real thing often does several jobs: one PostgreSQL server can be a database and a vector store. A **job type** is an ordinary type with no \`implements\` of its own (\`data/database\`, \`ai/vector-store\`). A **stack type** has \`spec.implements\`: a list of unversioned \`namespace/name\` job types it can do. The first entry is the stack's default job. A job type works like an interface that stack types implement. A job is what one node does, not a batch run: a scheduled task is the \`compute/cron-job\` type. \`archcanvas catalog\` shows \`implements\` on a stack and \`implementedBy\` on a job type; the text line ends with \`  implements: a, b\`.

~~~yaml
nodes:
  - id: data-main
    type: postgres/server
    args: { version: "17.4", extensions: vector }
    jobs:
      - { type: data/database, name: main-db }
      - { type: ai/vector-store, name: embeddings, args: { dimensions: 1536 } }
  - id: api
    type: compute/service
edges:
  - from: { node: api }
    to: { node: data-main, job: main-db }          # the arrow is to the database job
  - from: { node: api }
    to: { node: data-main, port: query-in, job: embeddings }   # a port must be one of that job type's ports
~~~

**When an arrow names its job.**
- The node has no jobs: \`job\` must be absent. Everything works as it does for any node.
- One job: \`job\` is optional. Without it the arrow uses that job. A \`port\` is looked up in the node type's own ports, then the job type's ports.
- Two or more jobs: an arrow must name its \`job\`. The exception is an arrow on one of the node type's own ports.
- When \`job\` is given it must name a job on that node, and a \`port\` must be one of that job type's ports.
- Two arrows between the same nodes that differ only by \`job\` are two arrows.

**Findings** (from \`archcanvas validate\`):
- \`job-type-not-allowed\` (warning): the job's type is not in the node type's \`implements\` (any job on a type with no \`implements\` gives it), or the job's type is itself a stack type.
- \`unknown-job-type\` (warning): the job's type is not installed.
- \`job-name-duplicate\` (error): two jobs on one node share a name.
- \`edge-job-missing\` (warning): an arrow on a node with two or more jobs names no job and is not on an own port.
- \`edge-job-unknown\` (warning): an arrow's \`job\` names no job on that node. It also fires when the node has no jobs, or is a ref node.
- \`invalid-arg\`, \`unknown-port\` and \`invalid-port-direction\` keep their ids and name the job when the args or the arrow belong to one.

**Rules and trust see jobs.** A node counts as each job it does: a database job without a backup target gives \`db-no-backup\` naming the job. An arrow is guarded by the trust-enforcer job it reaches, not the whole node, so a stack doing a database job and an auth-provider job does not guard arrows into its database.

**Jobs are not containment.** \`contains\` means placement, where a thing runs, and a node sits in only one place. One real thing doing several jobs is a different relation, so it is not modelled as nodes inside a node.

You write the YAML directly. In the app, dropping a node onto a stack node makes it one of the stack's jobs (its arrows move along), and dragging a job out splits it back into its own node.

## 6. Zones and trust

The canvas says what exists and what talks to what. Zones add where it runs and how far each place is trusted, so the CLI can find every edge that crosses a trust boundary and check that something guards it. Zones are optional; without them nothing changes.

A zone is any node with \`contains\` or \`trust\`. Being a zone is a role, not a node type. The built-in \`zone/*\` types (\`zone/environment\`, \`zone/region\`, \`zone/network\`, \`zone/cluster\`, \`zone/namespace\`, \`zone/host\`, \`zone/cloud-account\`, \`zone/vendor\`) are ordinary container-shaped types, and any type can be a zone. \`zone/cloud-account\` and \`zone/vendor\` show a cloud mark: it means the things inside run on someone else's infrastructure. Zones may sit on any canvas of any project.

~~~yaml
# main.yaml
trustLevels: [tenant, platform]      # lowest trust first
nodes:
  - id: api
    type: compute/service
    args: { language: Go }
  - id: agent-runtime
    ref: agent-runtime.yaml
  - id: cluster
    type: zone/cluster
    contains: [platform, tenant]     # a zone listed here nests inside cluster
  - id: platform
    type: zone/namespace
    trust: platform
    contains: [api]
  - id: tenant
    type: zone/namespace
    trust: tenant
    decision: docs/adr/0003-tenant-isolation.md   # why this trust level
    acceptsFrom: [platform]          # only these zones may reach this one
    enforcedBy:
      - kind: network-policy
        description: Accepts traffic only from the platform namespace
        decision: docs/adr/0003-tenant-isolation.md
    contains: [agent-runtime]        # a ref node: its whole subsystem sits here
~~~

| Field | Meaning |
|---|---|
| \`contains: [node ids]\` | Makes the node a zone. The ids are nodes on the same canvas. A listed zone nests inside this one. A listed ref node puts its whole subsystem here, and zones inside that subsystem nest under this zone. An id that names no node on the canvas gives \`zone-member-unknown\` (error). |
| \`trust: <level>\` | Makes it a trust zone. The level must be in the root's \`trustLevels\` (\`trust-level-undeclared\`, error). On a ref node, it makes the ref node a zone that holds its subsystem. |
| \`acceptsFrom: [zone ids]\` | An allow-list: the only zones that may reach this one (see Access rules below). |
| \`enforcedBy: [{kind, description?, decision?, node?}]\` | What guards entry into this zone. |
| \`decision\` | A repo path or http(s) URL explaining the zone's trust level. Documentation only. |

\`acceptsFrom\`, \`enforcedBy\` and \`decision\` only mean something on a zone. On a node with neither \`contains\` nor \`trust\` they are ignored, and \`zone-field-ignored\` (warning, one per node, naming the fields) says so. Add \`trust\` or \`contains\` to make the node a zone, or remove the fields.

The root \`main.yaml\` may set \`trustLevels: [...]\`, ordered lowest trust first. A zone holds exactly what its \`contains\` lists: there is no catch-all zone.

**Zone identity.**
- Zone ids are unique across the whole project, every canvas included (\`zone-duplicate\`, error; the first definition wins).
- \`acceptsFrom\` names zones by bare id. An id that names no zone gives \`zone-unknown\` (error).
- A zone's path is the zone ids from the outermost down, joined by \`/\`: \`cluster/tenant\`. Findings and query output use paths.
- A zone is still an ordinary node, addressed as \`<canvas>:<id>\` (\`main:tenant\`).

**Placement** is derived from containment; you never place nodes one by one. \`archcanvas placement <address>\` shows the result and its \`via\`:
- A node listed in a zone's \`contains\` sits in that zone (\`via: contained\`). A node listed by a zone and by a zone nested inside it sits in the inner one.
- A node in a subsystem that no zone on its own canvas lists sits where the subsystem's ref node sits, walking up through the parent canvases (\`via: inherited:<ref address>\`). That needs a zone to hold the ref node, or a ref node above it in the chain. When none does, the node is \`unplaced\`, like any other node no zone lists. Being in a subsystem gives no placement of its own.
- A node that no zone holds is unplaced (\`via: unplaced\`).
- Whenever any zone sets \`trust\`, \`node-unplaced\` (warning) names a node that has no trust zone. An unplaced node gives \`Node '<address>' is not placed in any zone\`. A node held only by zones without \`trust\` gives \`Node '<address>' is in no trust zone; list it, or a zone that holds it, in a trusted zone's contains\`.
- If two zones hold the node and neither is inside the other, that is \`placement-conflict\` (error) and \`via: conflict\`. The node's edges are then left out of crossings and access checks. A zone listed by two such zones, or one that ends up containing itself, also gives \`placement-conflict\`.
- A zone is a place, not something placed. Its own location is itself: \`placement\` reports its own path, with \`via: contained\` when another zone holds it and \`via: unplaced\` when it is top-level. A zone never gets \`node-unplaced\`. Edges to or from a zone node start or end in that zone.
- A zone holds only what its \`contains\` lists. A top-level zone without \`trust\` stays a top-level group, and its members are in no trust zone. To give it a trust level, list it in a trusted zone's \`contains\`.

**Crossings** are derived, never written. A node's trust zone is the nearest zone at or above its zone that sets \`trust\`. An edge crosses when its ends have different trust zones. The direction compares positions in \`trustLevels\`: \`up\` (into higher trust), \`down\`, or \`lateral\` (same level). If only one end has a trust zone, the direction is \`unknown\` and the other end gets \`trust-unassigned\` (warning). A level missing from \`trustLevels\` also gives \`unknown\`.

**Enforcement.** A crossing counts as enforced when any of these applies:
- a zone the edge enters has \`enforcedBy\` (\`source: zone\`). A zone is entered when it is at or above the target but does not hold the source. A zone at or above the target whose \`acceptsFrom\` rejects the source counts too;
- the edge itself has \`enforcedBy\` (\`source: edge\`);
- the target node's type carries the \`trust-enforcer\` tag, such as \`security/waf\` or \`security/auth-provider\` (\`source: node\`).

An unenforced crossing gives \`trust-crossing-unenforced\`: critical for \`up\`, warning for \`lateral\` and \`unknown\`, info for \`down\`. Put \`enforcedBy\` on an edge only for a guard on that one path; a non-empty list on an edge that crosses nothing gives \`edge-enforcement-unused\` (warning). \`enforcedBy[].node\` names an enforcing node by address; one that does not resolve gives \`enforcer-node-unresolved\` (warning).

An empty \`enforcedBy: []\` means no enforcement, on a zone and on an edge. The crossing stays unenforced, and an empty list on an edge gives no \`edge-enforcement-unused\`. In a patch, \`enforcedBy: []\` replaces the base's list, so it removes the base's guard on that zone or edge. On a node that is not a zone the field is ignored even when empty, and \`zone-field-ignored\` still applies.

**\`decision\`** on a zone or an \`enforcedBy\` entry is a repo-relative path or an http(s) URL explaining why. It is documentation only and never counts as enforcement. A missing path gives \`decision-missing\` (warning); an absolute path or one that climbs above the repo root gives \`coderef-outside-root\` (warning).

**How the app draws zones.** The app draws each zone as a frame around the nodes its \`contains\` lists on the same canvas. A listed zone gets its own frame inside.
- A zone that sets \`trust\` is drawn with a heavy line: it is a trust boundary. A zone without its own \`trust\` only groups, and is drawn with a thin line.
- A zone's own \`position\` is ignored while it has members on its canvas. A zone with no members is drawn as an empty frame at its position.
- Leave members' positions out, as for any node (section 2). The app places a member that has no position beside its zone's other members. Members far apart make a frame that stretches over everything between them.
- A node inside a frame that does not list it is shown moved out of the frame. The file keeps its position until someone next moves a node or lays out that canvas in the app.
- A frame is drawn only around listed members. Membership inherited from a ref node's zone is shown as a label, not a frame: "In zone: …" on a subsystem's canvas. A node no zone lists is outside every frame and has no label.

### Modelling patterns

**Access rules.** Each zone lists who may reach it, and everything else is denied. \`acceptsFrom: [zone ids]\` on a zone admits:

- the zone itself and its sub-zones (a zone always lists itself, so \`acceptsFrom: []\` admits only its own trust domain);
- each listed zone and its sub-zones;
- in both cases, except anything inside a nested trust zone (a sub-zone that sets its own \`trust\`). List that trust zone too.

Nothing else is admitted: not a sibling zone, not a parent zone, and not another zone of the same trust level. A node with no placement is denied.

- Every drawn edge whose target sits in or below a zone with \`acceptsFrom\` is checked, whether or not it crosses a trust boundary. An edge from a denied zone, or from an unplaced node, gives \`access-rule-violated\` (error).
- The zone's \`enforcedBy\` is what enforces the denial. Without it, \`validate\` reports \`access-rule-unenforced\` and lists the denied zones. A parent zone is listed only when nodes sit directly in it; a zone used only for grouping is not. The severity is the worst direction among the denied zones: \`up\` critical, \`lateral\` or \`unknown\` warning, \`down\` info. The direction is \`unknown\` when either zone has no trust level.
- A lower-trust zone nested inside a higher-trust one, with no \`acceptsFrom\` above it, gives \`trust-zone-nested\` (warning). Prefer sibling zones; if you nest, add \`acceptsFrom\` on the outer zone.

**External services.** Put services you call but do not run in a \`zone/vendor\`, one zone per vendor or group of vendors.
- Give the vendor zone your lowest trust level (such as \`internet\`). Or nest it, with no trust level of its own, inside your lowest-trust zone so it shares that level.
- Do not leave a vendor zone at the top level without \`trust\` and unlisted: it stays a top-level group, so its nodes are in no trust zone (\`node-unplaced\`, warning).
- Outbound calls then derive \`down\` crossings and inbound webhooks derive \`up\` crossings, which is the intended reading.
- Sibling vendor zones at the same lowest level are separate trust zones. An edge between two of them, or from one to a node in the \`internet\` zone, is a \`lateral\` crossing, and \`trust-crossing-unenforced\` (warning) says so until something guards it. A vendor zone nested without \`trust\` inside \`internet\` shares \`internet\`'s trust zone, so its edges to other members of \`internet\` add no crossings. An edge from it to a vendor zone that has its own \`trust\` is still \`lateral\`.

**Coarse and fine edges.** Every drawn edge is its own crossing. For one path draw either the ref-node edge (\`api\` to \`agent-runtime\`) or the \`@agent-runtime/worker\` edge, not both, or the crossing is reported twice.

**Zones in a base.** Put zones that hold for every installation on the base itself. For example, a product run by a single operator can declare its \`operator\` and \`internet\` zones there. A project that extends the base may patch them like any other content (section 7): add zones; change \`trust\`, \`contains\`, \`acceptsFrom\` or \`enforcedBy\`; or remove them. To put a node you added into a zone the base declares, patch that zone with \`contains: { append: [<id>] }\`; a plain \`contains\` list replaces the base's. Weakening is never silent, because the findings are computed on the resolved view: remove a guard and the crossing shows up as unenforced.

### Terms you may know

The format uses plain words. This table maps them to the vocabularies readers often bring.

| Here | Threat modeling (STRIDE, Microsoft TMT, OWASP Threat Dragon) | IEC 62443 | Zero Trust (NIST SP 800-207) | C4 / Structurizr |
|---|---|---|---|---|
| zone | an area inside a trust boundary | zone | a trust zone guarded by an enforcement point | deployment node |
| trust level (\`trust\`, \`trustLevels\`) | — | security level (target) | — | — |
| crossing | a data flow that crosses a trust boundary | traffic through a conduit | — | — |
| enforcement (\`enforcedBy\`) | mitigation / control | countermeasure on a zone or conduit | policy enforcement point | — |
| placement | — | assigning an asset to a zone | — | a container instance in a deployment node |

A zone here is a place things run or an area with one trust level. It is not a cloud provider's availability zone (such as \`us-east-1a\`).

"Crossing" and "placement" are our shorthand for these ideas. The finding ids spell them out (e.g. \`trust-crossing-unenforced\`).

## 7. Extending another project

A project may extend one other project, its **base**. It takes the base's whole design, and each of its canvas files is a **patch**: a set of changes to the matching base canvas. Use it for layers of one product (a core design, an edition built on it) and for installations. An installation adds where things run, how trusted each place is, per-installation details such as URLs, and components that only it has. Several installations of one design are several small projects.

The **resolved view** is the project's canvases with every patch applied, down the whole chain. \`validate\` and the query commands analyse it, and \`archcanvas resolve\` prints it. The app shows the resolved view too: the base's nodes with what this project adds or changes marked. Edits to base nodes are saved as patch entries in this project's own files, and the base is never written.

~~~yaml
# local/archcanvas/main.yaml
apiVersion: archcanvas/v1
extends: app                       # names an entry in projects:
projects:
  app:
    git: https://github.com/acme/platform-design
    rev: 0123456789abcdef0123456789abcdef01234567
    path: base                     # the folder inside that repo; leave out for the repo root
trustLevels: [operator]
nodes:
  - id: host                       # add: true says the base has no such node, so this one is new
    type: zone/host
    add: true
    trust: operator
    contains: [api, agent-runtime, object-store]   # base nodes: a zone holds only what it lists
~~~

**Declaring \`extends\`.**
- It goes only in the root \`main.yaml\`. Anywhere else it gives \`file-invalid\` (error).
- It names an entry in \`projects:\`, the same table links use (section 9). A name that \`projects:\` does not declare makes the project unloadable (\`base-unloadable\`, exit \`2\`).
- Chains are allowed: a base may itself extend another project. A loop gives \`extends-cycle\` (exit \`2\`).
- The base knows nothing about the projects that extend it, and it is pinned to the commit in its \`projects:\` entry (see "Pinned projects" below). When the base renames or deletes something a patch names, the patch reports \`patch-target-missing\` or \`patch-edge-missing\`. When the base gains something an \`add: true\` entry adds, the patch reports \`patch-target-exists\` or \`patch-edge-exists\`.
- \`project:\` may be left out; it is inherited from the base.

**Pinned projects.** Every \`projects:\` entry, whether \`extends\` or a link names it, is a git pin:
- \`git\`: \`https://github.com/<owner>/<repo>\`, a GitHub repository. A \`.git\` suffix or a trailing \`/\` is allowed.
- \`rev\`: the commit to read, exactly 40 hex characters. A branch or tag name is not accepted.
- \`path\` (optional): the folder inside the repo that holds the project's \`archcanvas/\`, counted from the repo root. Leave it out for the repo root. It has no \`..\` segment, no leading \`/\` and no backslash; a leading \`./\` is fine.
- An entry with \`path:\` and no \`git:\` is a local folder. Local folders are not supported: add \`git\` and \`rev\`, and make \`path\` the folder inside that repo. Such an entry is a \`base-unloadable\` error for \`extends\` and a \`link-project-invalid\` error for a link.
- ArchCanvas downloads the commit's \`<path>/archcanvas/\` into \`archcanvas/vendor/github.com/<owner>/<repo>/<rev>/<path>\` in the project you opened, and adds \`vendor/\` to \`archcanvas/.gitignore\`. The copy is read-only: **never edit \`archcanvas/vendor/\`**. A copy that is incomplete or changed is downloaded again.
- Never commit \`archcanvas/vendor/\`: a copy present in a checkout is trusted, in CI too.
- A finding that carries \`project: <name>\` is about that project's files. Fix it in that project's repo and move the pin to the new commit, or patch it here.
- \`archcanvas update <name>\` moves the entry to the latest commit of the repo's default branch. It also adds the \`rev\` to an entry that has none. Edit \`rev\` by hand when you want a specific commit.
- Downloading needs network access to GitHub. A private repo needs a token: the CLI reads \`GH_TOKEN\`, then \`GITHUB_TOKEN\`, then \`gh auth token\`. A missing or unusable token is reported as such. The web app never holds a token: for a private repo it uses the copy the CLI downloaded, so run \`archcanvas validate\` in the project folder.

**Patch files.** \`main.yaml\` patches the base's \`main.yaml\`. Every other patch file is reached through a ref node, so the patch tree mirrors the base:
- A patch entry for a ref node that exists in the base, with \`ref: <file>\`, names this project's patch file for that subsystem. It does not change which subsystem the base uses, and canvas names and addresses stay the base's. A base subsystem with no such entry is inherited unchanged.
- A ref node that is not in the base, with \`ref: <file>\`, adds a subsystem. Its file is a full canvas, not a patch, because there is no base counterpart. Its name must differ from every base canvas name (\`file-invalid\`, error).
- One patch per canvas. A base subsystem reached through two parent canvases may be patched through either ref node. Naming two different files gives \`patch-ref-conflict\` (error), and the first in load order is used.
- Patch files get the same load checks as any canvas: \`file-unparseable\`, \`file-invalid\`, \`ref-load-failed\`, \`ref-invalid\` and \`version-unsupported\`.

**Nodes** are matched by \`id\` against the base canvas:

| Patch entry | Effect |
|---|---|
| Id is in the base; no \`type\` (or the same one), no \`remove\` | **Enrich.** The entry's fields are merged into the base node. |
| Id is in the base; a different \`type\` | **Replace.** The type is swapped and the other fields are merged. The new type must be no worse for the node's edges on that canvas: for each edge with a \`protocol\`, if the old type had a port in that direction accepting it, the new type must have one too (\`replace-incompatible\`, error). |
| Id is in the base; \`remove: true\` | **Remove** the node, every edge touching it, and its id from every \`contains\` and \`acceptsFrom\` list on that canvas (no finding). A reference from another canvas still gives \`zone-unknown\`. |
| Id is in the base; \`add: true\` | \`patch-target-exists\` (error), and the entry is not applied. The base has gained the node since the patch was written. |
| Id is not in the base; \`add: true\` and a \`type\` or \`ref\` | **Add** a node or subsystem that exists only in this project. With \`ref\` and no \`type\` it adds a subsystem. Without either, \`file-invalid\` (error) and the entry is ignored. |
| Id is not in the base; no \`add: true\` (an enrichment, a replacement or \`remove: true\`) | \`patch-target-missing\` (error); an entry that is not a removal also says \`; to add it, set add: true\`. The base probably renamed or deleted the node, so the patch has drifted. |

\`add: true\` together with \`remove: true\` gives \`file-invalid\` (error), and the entry is ignored. \`add\` is a patch-only key, like \`remove\`: it never reaches the resolved view. Inside a subsystem the extending project adds, the file is a full canvas and \`add\` means nothing.

A patch cannot change what kind of node a base node is. \`type\` on a base ref node, or \`ref\` on a base inline node, gives \`file-invalid\` (error), and the entry is ignored.

**Merge rule: JSON Merge Patch (RFC 7386), plus \`{ append }\` for lists.**
- Objects merge key by key, recursively (\`args\`, \`position\`, \`link\`, and so on).
- Arrays and scalars replace: a patch's \`contains\`, \`enforcedBy\` or \`codeRefs\` replaces the whole list. That stays the default.
- \`null\` deletes a field: any field a full canvas may leave out, on a node, an edge, an entity or the canvas itself, including a whole object such as \`args\`, \`position\` or \`link\`. It cannot delete one key inside such an object (\`args: { tls: null }\` is a schema error), and it never deletes a field that identifies an entry or its kind: a node's \`id\`, \`type\` or \`ref\`, an edge's \`from\` or \`to\`, an entity's \`name\`. The canvas's \`nodes\`, \`edges\`, \`entities\` and \`extends\` cannot be \`null\` either (a schema error): remove entries one by one with \`remove: true\`.
- Unknown fields are kept.
- A schema error in a patch file (a value of the wrong shape or type) gives \`file-invalid\` (error) on that file, except in \`main.yaml\`, which then cannot load: exit \`2\` with \`project-unloadable\` for this project's \`main.yaml\`, \`base-unloadable\` for a base's.
- To add to a base's list instead of replacing it, write \`{ append: [...] }\`:

~~~yaml
nodes:
  - id: api
    codeRefs: { append: [src/install/api.go] }   # the base's codeRefs, plus this one
~~~

- A node's \`jobs\` list patches like the others (listed below): a plain list replaces the base's. Jobs are not matched by \`name\`, so to change a job, replace the list; append only to add one. An appended copy of a job under a name the base uses is a second job, and gives \`job-name-duplicate\` (error).
- The result is the base's list (or an empty one when the base has none), followed by each appended item it does not already hold. Items compare by value, so an \`enforcedBy\` entry with the same keys in another order is the same entry. Repeats within \`append\` count once.
- It works on these unordered lists, and only in patch files:
  - nodes and ref nodes: \`codeRefs\`, \`notes\`, \`contains\`, \`acceptsFrom\`, \`enforcedBy\`;
  - inline nodes only: \`jobs\`;
  - edges: \`notes\`, \`entities\`, \`enforcedBy\`;
  - entities: \`codeRefs\`;
  - the canvas itself (\`main.yaml\` and subsystem patches): \`codeRefs\`, \`notes\`.
- \`trustLevels\` is ordered, lowest trust first, so appending has no clear meaning there: replace it with the full list.
- On an entry with \`add: true\` there is no base list, so \`{ append: [...] }\` is just the list. A node removal still drops the id from every \`contains\` and \`acceptsFrom\` on that canvas, appended ones included.
- The shape is exactly \`{ append: [items] }\`. Another shape on a field named above, or \`{ append }\` on \`trustLevels\`, is a schema error.
- In a file that is not a patch (any file of a project without \`extends\`, a base's own files, a subsystem this project adds), \`{ append }\` on a field named above is a schema error too. It gives \`file-invalid\` (error) on that file, except in a \`main.yaml\`, which then cannot load: exit \`2\` with \`project-unloadable\` for this project's, \`base-unloadable\` for a base's.
- \`{ append }\` on a field the format does not define (for example \`tags\`) is no append: unknown fields are kept as written, so the field holds the object \`{ append: [...] }\` itself, and a base list of that name is replaced.

**Edges** are matched by \`from\` and \`to\`, plus ports when the entry gives them:
- A matching base edge is merged (for example, to add \`enforcedBy\`) or removed with \`remove: true\`.
- \`add: true\` adds an edge. It needs no \`protocol\`, and matches exactly: the same \`from.node\`, \`from.port\`, \`to.node\` and \`to.port\`, where a missing port equals only a missing port. So two edges between the same nodes on different ports are two edges. An exact match in the base gives \`patch-edge-exists\` (error), and the entry is not applied.
- An entry without ports matches the portless base edge between those nodes, otherwise the only edge between them. If several remain, it gives \`patch-edge-missing\` (error) and is not applied; give the ports.
- An entry with ports matches the base edge with exactly those ends first, where a port the entry leaves out means none; otherwise the first edge between those nodes with the ports it gives.
- An entry without \`add: true\` that matches nothing gives \`patch-edge-missing\` (error); unless it removes, the message ends \`; to add it, set add: true\`. That catches an enrichment whose base edge has gone, which would otherwise quietly bring the edge back.
- Added edges may use \`@<ref-node-id>/<node-id>\`.

**Entities** are matched by \`name\`: merged, removed with \`remove: true\`, or added with \`add: true\`. A name the base lacks, without \`add: true\`, gives \`patch-target-missing\` (error); \`add: true\` on a name the base has gives \`patch-target-exists\` (error).

**Root fields** (\`project\`, \`projects\`, \`trustLevels\` and the rest) merge by the same rule. For example, an extending project's \`trustLevels\` replaces the base's list.

**Canvas-level fields in a subsystem patch file.** A subsystem patch merges its own canvas-level fields (\`description\`, \`codeRefs\`, \`notes\`, \`args\` and the rest) into the base subsystem's canvas by the same rule as the root fields, including \`{ append }\` for \`codeRefs\` and \`notes\`. Root-only fields (\`project\`, \`projects\`, \`extends\`, \`trustLevels\`) belong only in \`main.yaml\`: \`extends\` elsewhere is \`file-invalid\`, and the others have no effect in a subsystem file.

**What \`validate\` reports for an extending project.** Findings split by what they describe:
- **Installation-level findings cover the whole resolved view, inherited content included.** These are the zone, placement, trust and access findings (\`zone-*\`, \`placement-conflict\`, \`node-unplaced\`, \`trust-*\`, \`access-rule-*\`, \`edge-enforcement-unused\`), and the link findings (\`link-*\`). They describe this installation, so an unenforced crossing the base already has also fails this project's CI, because this installation carries the risk. Fix it here, for example by patching \`enforcedBy\` onto the base edge. Links count as installation-level because whether a linked project resolves depends on whether the pinned commit can be downloaded (network, token), not on who wrote the node.
- **Content-level findings cover only what this project added, replaced or enriched.** These are integrity checks (\`file-unreferenced\` among them, for this project's own files only; \`codeRefs\`, \`decision\` paths, ids, edge endpoints), type warnings (\`unknown-node-type\`, \`invalid-arg\` and the rest), design rules (\`orphan-node\`, \`circular-dependency\` (skips edges marked \`callback: true\`), review hints), and this project's own patch ids (\`patch-target-missing\`, \`patch-edge-missing\`, \`patch-target-exists\`, \`patch-edge-exists\`, \`replace-incompatible\`, \`patch-ref-conflict\`). Untouched base content is the job of the base's own CI. Enriching a node makes its content findings this project's: patching only a node's \`description\` reports the base's existing content warnings on that node (for example \`invalid-arg\`) to this project. Patch a node when you mean to own its content. A content finding that one of this project's removals causes on untouched base content is not reported: remove a node and a base node left with no edges gets no \`orphan-node\`.
- **A base's own load and patch issues are reported at their severity,** because the resolved view is built from them. They keep the base's \`file\`, carry \`project: <name>\`, and their message starts with \`Base project '<name>':\`.
- Each finding's \`file\` is the file to fix. When this project has a file for the finding's canvas (its \`main.yaml\`, a patch, or a subsystem it added), \`file\` is that file, even for inherited content: you fix an inherited finding by patching it there. Otherwise \`file\` is the nearest base's file for that canvas, and the finding also carries \`project: <name>\`, the name that base has under \`projects:\` in the project that extends it. A finding without \`project\` is about this project's own files.

**Which folder a path is relative to.** Every relative path resolves against the folder of the project that wrote it, never the extending project. That covers \`codeRefs\` (on nodes, entities and the canvas), \`decision\` and \`enforcedBy[].decision\`, so a base's paths keep working in every project built on it. A pinned base's copy holds no code files, so the paths a base wrote are not checked.
- A list has an owner per entry. A list a patch replaces belongs wholly to that patch's project. After \`{ append }\`, the entries that came from the base keep their owners and the appended ones belong to the patch's project, so in one \`codeRefs\` list each path resolves from the folder of the project that wrote that entry.
- \`crossings\` prints paths as written. Each \`enforcedBy\` entry written by a base also carries \`project: <name>\`, the name that base has under \`projects:\` in the project that extends it.
- \`resolve\` prints the merged canvas with paths as written. Each path a base wrote (\`codeRefs\`, \`decision\` and \`enforcedBy\` on nodes and zones, \`enforcedBy\` on edges, and canvas-level \`codeRefs\`) is listed with the base's name: under \`--json\` in \`pathOrigins\`, and in text mode as a leading comment, so the canvas below it still parses. An entry of a list carries its \`index\` in the resolved list: \`# <address> <field>[<index>]: from project '<name>'\`. A \`decision\` has none: \`# <address> decision: from project '<name>'\`. Entity \`codeRefs\` are not listed: an entity has no address.

**When the base is missing or broken,** the project cannot be evaluated, and every command that reads it exits \`2\` with one of these codes:
- \`base-unreachable\`: the base cannot be downloaded or is not a project (no network, a private repo without a token, a repo, commit or folder that does not exist, or a \`main.yaml\` without \`apiVersion: archcanvas/v1\`);
- \`base-unloadable\`: the base's \`main.yaml\` is unparseable or invalid, or \`extends\` names no \`projects:\` entry or an entry that is not a valid pin (no \`rev\` yet, a local \`path:\`);
- \`extends-cycle\`: the chain loops back on itself.

## 8. Example: one design, three installations

\`base\` holds the design: \`api → agent-runtime\` (gRPC) and \`agent-runtime → object-store\` (HTTPS), with no zones. Three projects extend it: \`local\` (shown in section 7), \`cluster\` and \`remote-worker\`. Each declares \`extends: app\` with a \`projects:\` entry \`app\` that pins the repo holding \`base\`.

~~~yaml
# cluster/archcanvas/main.yaml
apiVersion: archcanvas/v1
extends: app
projects:
  app: { git: https://github.com/acme/platform-design, rev: 0123456789abcdef0123456789abcdef01234567, path: base }
trustLevels: [tenant, platform]
nodes:
  - id: cluster
    type: zone/cluster
    add: true
    contains: [platform, tenant]
  - id: platform
    type: zone/namespace
    add: true
    trust: platform
    contains: [api, object-store]
  - id: tenant
    type: zone/namespace
    add: true
    trust: tenant
    enforcedBy:
      - { kind: network-policy, decision: docs/adr/0003-tenant-isolation.md }
    contains: [agent-runtime]
edges:
  - from: { node: agent-runtime }        # matches the base edge: enrich it
    to: { node: object-store }
    enforcedBy:
      - { kind: presigned-url, decision: docs/adr/0004-artifact-access.md }
~~~

~~~yaml
# remote-worker/archcanvas/main.yaml, after the extends: and projects: lines
trustLevels: [untrusted, platform]
nodes:
  - id: provider
    type: zone/environment
    add: true
    trust: platform
    contains: [api, object-store, edge-waf]
  - id: customer-host
    type: zone/host
    add: true
    trust: untrusted
    contains: [agent-runtime]
  - id: object-store                     # in the base, no type: enrich
    args: { provider: MinIO }
  - id: edge-waf                         # add: true, not in the base: a new node
    type: security/waf
    add: true
    args: { provider: Cloudflare }
edges:
  - from: { node: agent-runtime }        # add: true, no such base edge: a new edge
    to: { node: edge-waf }
    add: true
    protocol: HTTPS
  - from: { node: edge-waf }
    to: { node: object-store }
    add: true
    protocol: HTTPS
  - from: { node: agent-runtime }        # remove the direct base edge
    to: { node: object-store }
    remove: true
~~~

| Project | Zones (\`archcanvas zones\`) | Crossings (\`archcanvas crossings\`) |
|---|---|---|
| \`base\` | none | none |
| \`local\` | \`host\` (operator) | None: \`host\` lists every node. |
| \`cluster\` | \`cluster\`, \`cluster/platform\`, \`cluster/tenant\` | \`api → agent-runtime\` is \`down\`, enforced by zone \`cluster/tenant\`. \`agent-runtime → object-store\` is \`up\`, enforced by the edge (\`source: edge\`). |
| \`remote-worker\` | \`customer-host\` (untrusted), \`provider\` (platform) | \`agent-runtime → edge-waf\` is \`up\`, enforced by the \`trust-enforcer\` node. \`api → agent-runtime\` is \`down\` and unenforced, so \`validate\` reports \`trust-crossing-unenforced\` at info. \`edge-waf → object-store\` stays inside \`provider\` and crosses nothing. |

On \`cluster\`, \`archcanvas placement main:agent-runtime --json\` returns this \`result\`:

~~~json
{ "address": "main:agent-runtime", "zone": "cluster/tenant", "trustZone": "cluster/tenant", "trust": "tenant", "via": "contained" }
~~~

## 9. Project links

Links and \`extends\` do different jobs, and a project can use both:
- **\`extends\` is inheritance.** You take one base's whole design and patch it, so you see its internals (section 7).
- **\`link\` is composition.** You stand in for another project's top-level node as a black box, as many times as you need.

For example, a project can extend \`core\` and still link to an outside service's map.

~~~yaml
# main.yaml
projects:
  core:
    git: https://github.com/acme/core-design
    rev: 0123456789abcdef0123456789abcdef01234567
nodes:
  - id: core-worker
    type: compute/worker
    link: { project: core, node: worker }   # inline nodes only
~~~

- A project in your own \`extends\` chain is a valid link target, and so is a top-level ref node (a subsystem's stand-in), but a node inside a subsystem is not. A link into your own chain is redundant when the stand-in *is* that node: it is already in your resolved view, so patch it instead. Use a link when the stand-in is another instance of it, such as a second copy that runs in a different zone: patching would merge the two into one node and hide the crossing between them.
- The target is a top-level node in the linked project's \`archcanvas/main.yaml\`. Nothing deeper is addressable. When the linked project extends another, the target is a top-level node of its resolved root.
- The stand-in is an ordinary node: place it in a zone, draw edges to it. Its type and name belong to this project.
- Each \`projects:\` entry is a git pin (section 7). The linked project is read from its copy under \`archcanvas/vendor/\`.
- Findings: \`link-project-undeclared\`, \`link-project-invalid\` (the entry is not a valid pin, for example it has no \`rev\` or a local \`path:\`) and \`link-target-missing\` (errors); \`link-project-unreachable\` (info; error with \`--require-projects\`); \`link-project-unsupported-version\` (warning; error with \`--require-projects\`).
- In an extending project, link findings cover the whole resolved view, inherited links included (section 7).
- Link only to projects you depend on.

## 10. Versioning and unknown fields

- \`main.yaml\` must start with \`apiVersion: archcanvas/v1\`; it is how ArchCanvas and the CLI recognize a project. Other canvases carry \`apiVersion: v1\` (a canvas without it is v0 and still valid). Layout files carry \`kind\` and \`apiVersion: v1\`.
- A \`main.yaml\` without that line is not a project: the app will not open it, and the CLI gives \`project-not-found\`. A pinned base whose \`main.yaml\` lacks it gives \`base-unreachable\`. Keep the line when you edit; never add it to a \`main.yaml\` that someone else wrote for another purpose.
- \`apiVersion\` changes only on breaking changes. New optional fields are added without a bump, so keep every field you find.
- An unknown \`apiVersion\` in any other canvas gives \`version-unsupported\` (the file is skipped).
- \`file-unreferenced\` (warning): a \`.yaml\` or \`.yml\` file under this project's \`archcanvas/\` that nothing loads is ignored, so it is reported with its own path. A subsystem a ref node points at, a patch file and an added subsystem are reached, and so is any file a ref node in this project's own files names, directly or through other such files, even when the load skipped it (\`patch-ref-conflict\`) or never got to it because its base subsystem failed to load: those cases have their own findings. The files the app manages or that earlier versions of it wrote (\`main.yaml\`, \`registry.lock.yaml\`, \`settings.yaml\`, \`decisions.yaml\`, \`nodedefs/\`, \`layout/\`) are never reported, and neither are a base's stray files or anything under \`vendor/\`. A file under a folder named deployments, at any depth, or one with \`kind: Deployment\`, is a leftover overlay from the pre-release format: overlays were replaced by \`extends\` (section 7), so move its content into patches and delete it.
- \`symlink-ignored\` (warning): a symbolic link below the project root that a check met, with its own path. ArchCanvas does not follow links, so what it leads to counts as missing; the app cannot see links, so only the CLI reports this.
- \`nodedef-copy-outdated\` (warning): a file in this project's \`archcanvas/nodedefs/\` is a copy of a built-in type that is not newer than the built-in, and the lockfile does not record it as the project's own, so the built-in is used. Raise the copy's version to use it, or delete the file to use the built-in. A base's are never reported.
- \`yaml-comment\` (info): one of this project's own canvas files has YAML comments, listed by line. Move what a reader needs into a \`description\`, or delete them. A base's files are never reported.
- Other integrity findings: \`file-unparseable\`, \`file-invalid\`, \`ref-load-failed\`, \`ref-invalid\` (a \`ref\` that is not a flat \`.yaml\` file name), \`ref-cycle\` (errors).

## 11. Command reference

~~~
archcanvas validate [--require-projects] [--fail-on error|critical|warning] [--min-severity error|critical|warning|info]
archcanvas catalog
archcanvas search [query] [--implements namespace/name] [--include-community]
archcanvas install namespace/name [--include-community]
archcanvas guide
archcanvas zones
archcanvas crossings [--unenforced]
archcanvas placement <address>
archcanvas resolve [--canvas <name>]
archcanvas update <name>
archcanvas fmt
archcanvas migrate [--postgres-stack [--write]]
archcanvas version

Global: --root <dir>  --json  --help
~~~

Every command except \`search\`, \`guide\`, \`update\`, \`fmt\` and \`version\` reads the resolved view (section 7). \`fmt\` reads only this project's own files, so it needs no network; it exits \`1\` when it left a file (comments, or a file that does not load), else \`0\`. With \`--json\`, each returns this \`result\`:
- \`validate\`: \`{ findings, summary }\`, as shown below.
- \`catalog\`: \`{ types: [{ key, version, displayName, description, tags, args, ports, source, ai?, implements?, implementedBy? }] }\`. \`implements\` is on a stack type: the job types it can do, its default job first. \`implementedBy\` is on a job type: the stack types that can do it.
- \`search\`: \`{ types: [{ key, version, description, isOfficial }] }\`. Works outside a project.
- \`install\`: \`{ key, version, isOfficial, missingJobs: [{ key, command }] }\`. Downloads the latest version and leaves existing authored definitions intact.
- \`zones\`: \`{ extends, trustLevels, zones: [{ path, trust?, type?, address }] }\`. \`extends\` lists the base names, outermost first.
- \`crossings\`: \`{ crossings: [{ from, to, fromPort?, toPort?, fromJob?, toJob?, protocol?, callback?, fromZone?, toZone?, fromTrustZone?, toTrustZone?, direction, enforcedBy, enforced }] }\`. \`fromJob\` and \`toJob\` are the \`job\` each end names, as written; \`callback\` is \`true\` on an edge marked so. Each \`enforcedBy\` entry has a \`source\` and a \`kind\`. The source is \`zone\` (with the \`zone\` path), \`edge\`, or \`node\` (with the enforcing \`node\` and its \`type\`; when the arrow reaches one of the node's jobs, that job's \`type\` and its name as \`job\`). Entries written by a base also carry \`project\`. \`--unenforced\` keeps only the unenforced crossings.
- \`placement <address>\`: \`{ address, zone?, trustZone?, trust?, via }\`, where \`via\` is \`contained\`, \`inherited:<ref address>\`, \`unplaced\` or \`conflict\`. It accepts any node address in the resolved view, or a subsystem's canvas name. Without \`--json\` it prints a header row, \`ADDRESS  ZONE  TRUST-ZONE  TRUST  VIA\`, then one row, with \`-\` for an absent value.
- \`resolve\`: \`{ canvas, content, pathOrigins: [{ address, field, index?, project }] }\`. \`pathOrigins\` has one entry per path value a base wrote, sorted by \`address\`, then \`field\`, then \`index\`. Entity \`codeRefs\` are not listed: an entity has no address. \`index\` is the entry's position in a list field (\`codeRefs\`, \`enforcedBy\`, or \`jobs\`, since a job's own \`codeRefs\` resolve in the folder of the project that wrote the job); a \`decision\` has none. \`address\` is a node address, an edge key, or the canvas name for canvas-level \`codeRefs\`. An edge key is \`main:a→main:b\`; an end that names a job carries \`[<job>]\` after the node, then \`#<port>\` when it names a port, as in \`main:api→main:pg[orders-db]#query-in\`. \`content\` keeps \`apiVersion\` as written in the file (\`archcanvas/v1\` for the root). Without \`--json\` it prints the canvas as YAML, after those origins as comment lines. With no \`--canvas\` it prints the root, \`main\`. The name may carry \`.yaml\`, and canvas names are the base's.
- \`fmt\`: \`{ formatted, unchanged, left: [{ file, reason, lines?, message? }] }\`. \`formatted\` lists the files it rewrote and \`unchanged\` counts the ones already in form. \`reason\` is \`comments\` (with \`lines\`), \`would-change\` (YAML the canonical form would change), or \`unloadable\` (with the load error as \`message\`).

- \`update <name>\`: moves the \`projects:\` entry \`<name>\` of this project's \`main.yaml\` to the latest commit of its repository's default branch, then downloads that commit. Besides \`install\`, \`fmt\`${MIGRATE_ALSO}, it is the only command that writes a project file, and it rewrites \`main.yaml\` only when the \`rev\` changes (it adds \`rev\` to an entry that has none). Result: \`{ name, from?, to, branch, changed }\`; \`from\` is absent when the entry had no \`rev\`. Text: \`<name>: <from> → <to> (<branch>)\`, \`<name> is already at the latest commit on <branch> (<to>)\`, or \`<name>: pinned to <to> (<branch>)\`.

${MIGRATE_GUIDE}
- \`migrate --postgres-stack\` previews obsolete database engine, version and replica values, vector-store engine values and database replication port references. Add \`--write\` to discard them, keeping arrows intact. No technology is chosen. This runs independently of the layout migration. Result is \`{ pending, applied, skipped }\`. Pending or skipped edits give exit code 1.

Exit codes and output:
- The query commands exit \`0\` or \`2\` only.
- \`--root\` defaults to the nearest folder upward with an ArchCanvas project: one whose \`archcanvas/main.yaml\` has the \`apiVersion: archcanvas/v1\` line.
- Exit codes: \`0\` nothing at or above the threshold (default \`error\`); \`1\` findings at or above it; \`2\` cannot evaluate (usage error, no marked \`main.yaml\`, an unparseable or invalid \`main.yaml\`, or a base that cannot be used).
- With \`--json\`, stdout is one document:

~~~json
{ "apiVersion": "v1", "command": "validate", "root": "/work/repo",
  "result": { "findings": [
    { "id": "link-target-missing", "severity": "error", "file": "archcanvas/main.yaml",
      "address": "main:core-worker", "message": "..." } ],
    "summary": { "error": 1, "critical": 0, "warning": 0, "info": 0 } } }
~~~

- \`root\` is the project root; it is omitted when none was resolved (for example on a usage error). \`--help --json\` returns \`{ "result": { "usage": "..." } }\`.
- A failure with exit \`2\` prints \`{ "apiVersion": "v1", "command": "...", "root": "...", "error": { "code": "...", "message": "..." } }\` instead of \`result\`. Error codes:
  - \`usage\`: a bad command, flag or argument, or no command;
  - \`project-not-found\`: no \`archcanvas/main.yaml\` that starts with \`apiVersion: archcanvas/v1\` at \`--root\` or above the working directory (a \`main.yaml\` without that line is not a project);
  - \`project-unloadable\`: this project's \`main.yaml\` is missing, unparseable or invalid, or the registry files cannot be read;
  - \`base-unreachable\`, \`base-unloadable\`, \`extends-cycle\`: the base cannot be used (section 7);
  - \`canvas-unknown\`: \`resolve --canvas\` names no canvas in the resolved view;
  - \`address-invalid\`, \`address-unknown\`: \`placement\` got a malformed address, or one that names no node;
  - \`pin-invalid\`, \`pin-unreachable\`: \`update\` got a name that \`projects:\` does not declare or an entry that is not a valid pin, or could not reach the repository or write \`main.yaml\` or the copy;
  - \`registry\`: lookup or installation failed. Check the registry response and local files.
  - \`community-opt-in\`: the requested definition lacks verified official status. Review it before allowing \`--include-community\`.
  - \`internal\`: an unexpected failure inside the CLI.
- Findings of severity \`error\` fail \`validate\` (exit \`1\`) under the default \`--fail-on error\`; lower severities fail only if you lower the threshold.
- \`--min-severity\` (default \`info\`) hides findings below that severity from the \`findings\` list, in JSON and text. It is a display floor only: \`summary\` and the exit code still count every finding. Use \`--min-severity warning\` to hide info-level hints.
- Severities, highest first: \`error\`, \`critical\`, \`warning\`, \`info\`. A finding has \`id\`, \`severity\` and \`message\`, plus \`file\`, \`address\`, \`suggestion\` and \`project\` when they apply. \`project\` names the base project a finding is about (section 7), and \`file\`, when present, is in that project; text mode shows it as \`[project <name>: <file> <address>]\`.`;
