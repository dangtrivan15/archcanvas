/**
 * The format guide printed by `archcanvas guide`: the agent-facing summary of the
 * file format, deployments and CLI. Keep it generic; it ships in a public binary.
 */
export const GUIDE_MARKDOWN = `# ArchCanvas format guide for AI agents

ArchCanvas keeps a software architecture as YAML files under \`.archcanvas/\`. You edit those files directly. The \`archcanvas\` CLI is read-only: it checks your work and describes what exists.

The loop: edit YAML, run \`archcanvas validate\`, fix findings, repeat. Run \`archcanvas catalog\` before choosing node types.

## 1. Files and the loop

- Every file is plain YAML. Edit it like source code and commit it with git.
- There is nothing to notify and no save step. Having a running app watch the files and reload them is planned.
- \`archcanvas validate\` exits \`0\` (clean), \`1\` (findings at or above \`--fail-on\`) or \`2\` (cannot evaluate).
- Fields you do not know are preserved. Never delete a field only because you do not recognise it.

## 2. File layout

~~~
<repo>/.archcanvas/
  main.yaml            root canvas (required); may carry project: and projects:
  api.yaml             subsystem canvases, flat; the file name is the canvas name
  deployments/         one file per deployment (optional)
    local.yaml
    cluster.yaml
  nodedefs/            project-local node types (optional)
  layout/              node positions (planned for a later release)
~~~

- Subsystem files are flat: \`.archcanvas/<name>.yaml\`, never nested folders. File names are unique across the project.
- Do not write node positions. Today a node without a position is drawn at (0,0) until someone moves it in the app; automatic placement arrives in a later release.
- Leave \`nodedefs/\` and \`registry.lock.yaml\` alone unless you are defining a new type.

## 3. Canvas format

~~~yaml
apiVersion: v1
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
    ref: agent-runtime.yaml       # file inside .archcanvas/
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
- **Edges.** \`from\` and \`to\` are \`{node, port?}\`. \`protocol\`, \`label\`, \`entities\` and \`notes\` are optional. Ports must exist on the node type, with the right direction.
- **Entities** are domain objects (\`Order\`, \`Artifact\`) defined once per canvas and referenced by name from edges.
- **Notes** are \`{author, content, tags?}\`. Use them for decisions and caveats worth keeping.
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
- When you name a ref node in a crossing note, both \`main:agent-runtime\` and the canvas name \`agent-runtime\` match.

## 5. Node types

Run \`archcanvas catalog\` (add \`--json\` for args, ports and protocols, and \`--layer deployment\` for zone types). Format is \`namespace/name\`, for example \`compute/service\`.

- Use the catalog entry's arg names, enum options and port names exactly.
- A type that is not in the catalog gives \`unknown-node-type\`; a bad arg gives \`invalid-arg\`; a bad port gives \`unknown-port\` (all warnings).
- A deployment-layer type (a zone type) used for a canvas node gives \`node-type-wrong-layer\` (warning).
- The \`source\` field says where the type came from: \`project\` beats \`community\`, \`official\` and \`builtin\`.
- Prefer a project-specific type over a generic one when it matches the domain.

## 6. Deployments

The logical canvas says what exists and what talks to what. A deployment says where it runs and which trust boundaries that implies. The same edge can cross no boundary locally and a boundary in a cluster. Deployments are optional; without them nothing changes.

~~~yaml
# .archcanvas/deployments/cluster.yaml
kind: Deployment
apiVersion: v1
description: Multi-tenant cluster
trustLevels: [tenant, platform]      # lowest trust first
default: platform                    # zone for anything not placed (optional)
zones:
  - id: cluster
    type: zone/cluster               # optional; must be a deployment-layer type
    zones:
      - id: platform
        type: zone/namespace
        trust: platform
        place: [main:api, main:object-store]
      - id: tenant
        type: zone/namespace
        trust: tenant
        decision: docs/adr/0003-tenant-isolation.md   # why this trust level
        acceptsFrom: [platform]      # only these zones may reach this one
        enforcedBy:
          - kind: network-policy
            description: Accepts traffic only from the platform namespace
            decision: docs/adr/0003-tenant-isolation.md
        place: [main:agent-runtime]
crossings:                           # optional notes on specific crossings
  - edge: { from: main:agent-runtime, to: main:object-store }
    enforcedBy:
      - kind: presigned-url
~~~

**Files.** The file name is the deployment's name, so \`cluster.yaml\` and \`cluster.yml\` cannot both exist: the second in sorted order gives \`deployment-duplicate\` (error) and is skipped.

**Zones.** Nest zones freely. A zone with \`trust\` is a trust zone; a node's trust zone is the nearest trust-bearing zone at or above where it is placed. Every \`trust\` value must appear in \`trustLevels\` (\`trust-level-undeclared\`, error). Zone ids are unique in the file (\`zone-duplicate\`, error). \`default\` and every \`acceptsFrom\` id must name a zone (\`zone-unknown\`, error). A zone \`type\` must be a deployment-layer type (\`zone-type-wrong-layer\`, warning).

**Placement.** \`place\` lists addresses. A canvas address or a ref-node address places the whole subtree; the most specific entry wins. Two entries naming different zones for one node give \`placement-conflict\` (error); an entry that matches nothing gives \`placement-unresolved\` (error); a node with no zone and no \`default\` gives \`node-unplaced\` (warning). Placement is per deployment, one zone per node.

**Crossings** are derived, never written. An edge crosses when its endpoints sit in different trust zones. Direction is \`up\` (low to high trust), \`down\` (high to low) or \`lateral\`. If only one endpoint has a trust zone, the direction is \`unknown\` and the other endpoint gets \`trust-unassigned\` (warning).

**Enforcement.** A crossing counts as enforced when any of these applies: a zone entered by the target has \`enforcedBy\`; a \`crossings[]\` note matches the edge; or the target node's type carries the \`trust-enforcer\` tag. An unenforced crossing gives \`trust-crossing-unenforced\`: critical for \`up\`, warning for \`lateral\` and \`unknown\`, info for \`down\`. A note that matches no crossing gives \`crossing-note-stale\` (warning). \`enforcedBy[].node\` names an enforcing node by address; one that does not resolve gives \`enforcer-node-unresolved\` (warning).

**\`decision\`** on a zone or an \`enforcedBy\` entry is a repo-relative path or an http(s) URL explaining why. It is documentation only and never counts as enforcement. A missing path gives \`decision-missing\` (warning).

### Modelling patterns

**Access rules.** Each zone lists who may reach it, and everything else is denied. \`acceptsFrom: [zone ids]\` on a zone admits:

- the zone itself and its sub-zones (a zone always lists itself, so \`acceptsFrom: []\` admits only its own trust domain);
- each listed zone and its sub-zones;
- in both cases, except anything inside a nested trust zone (a sub-zone that sets its own \`trust\`). List that trust zone too.

Nothing else is admitted: not a sibling zone, not a parent zone, and not another zone of the same trust level. A node with no placement is denied.

- Every drawn edge whose target sits in or below a zone with \`acceptsFrom\` is checked, whether or not it crosses a trust boundary. An edge from a denied zone, or from an unplaced node, gives \`access-rule-violated\` (error).
- The zone's \`enforcedBy\` is what enforces the denial. Without it, \`validate\` reports \`access-rule-unenforced\` and lists the denied zones. Its severity is the worst direction among the denied zones: \`up\` critical, \`lateral\` or \`unknown\` warning, \`down\` info. The direction is \`unknown\` when either zone has no trust level.
- A lower-trust zone nested inside a higher-trust one, with no \`acceptsFrom\` above it, gives \`trust-zone-nested\` (warning). Prefer sibling zones; if you nest, add \`acceptsFrom\` on the outer zone.

**External services.** Model the outside world as a lowest-trust zone such as \`internet\`, and place third-party nodes there. Outbound calls then derive \`down\` crossings and inbound webhooks derive \`up\` crossings, which is the intended reading.

**Coarse and fine edges.** Every drawn edge is its own crossing. For one path draw either the ref-node edge (\`api\` to \`agent-runtime\`) or the \`@agent-runtime/worker\` edge, not both, or the crossing is reported twice.

## 7. Project links

A project that builds on another can point at one of its top-level nodes instead of copying it.

~~~yaml
# main.yaml
projects:
  core:
    path: ../core            # relative to this repo root
nodes:
  - id: core-worker
    type: compute/worker
    link: { project: core, node: worker }   # inline nodes only
~~~

- The target is a top-level node in the linked project's \`.archcanvas/main.yaml\`. Nothing deeper is addressable.
- The stand-in is an ordinary node: place it, draw edges to it. Its type and name belong to this project.
- Findings: \`link-project-undeclared\` and \`link-target-missing\` (errors); \`link-project-unreachable\` (info; error with \`--require-projects\`); \`link-project-unsupported-version\` (warning; error with \`--require-projects\`).
- Link only to projects you depend on. Use \`--project <name>=<path>\` to point at a CI checkout. An override for a name that \`projects:\` does not declare gives \`link-override-unused\` (warning) and is ignored.

## 8. Versioning and unknown fields

- Canvases carry \`apiVersion: v1\` (a canvas without it is v0 and still valid). Layout and deployment files carry \`kind\` and \`apiVersion: v1\`.
- \`apiVersion\` changes only on breaking changes. New optional fields are added without a bump, so keep every field you find.
- An unknown \`apiVersion\` gives \`version-unsupported\` (the file is skipped) or exit \`2\` for \`main.yaml\`.
- Other integrity findings: \`file-unparseable\`, \`file-invalid\`, \`ref-load-failed\`, \`ref-cycle\` (errors).

## 9. Command reference

~~~
archcanvas validate [--require-projects] [--fail-on error|critical|warning] [--min-severity error|critical|warning|info]
archcanvas catalog [--layer logical|deployment]
archcanvas guide
archcanvas deployments
archcanvas crossings --deployment <name> [--unenforced]
archcanvas placement <address>
archcanvas version

Global: --root <dir>  --json  --project <name>=<path>  --help
~~~

- \`deployments\` lists deployments, zones and trust levels; \`crossings\` lists derived crossings with direction and enforcement; \`placement\` shows where one address sits in every deployment (\`via\` is \`explicit\`, \`inherited:<address>\`, \`default\`, \`unplaced\` or \`conflict\`). Query commands exit \`0\` or \`2\` only.
- \`--root\` defaults to the nearest folder upward containing \`.archcanvas/\`.
- Exit codes: \`0\` nothing at or above the threshold (default \`error\`); \`1\` findings at or above it; \`2\` cannot evaluate (usage error, no \`main.yaml\`, unparseable or unsupported \`main.yaml\`).
- With \`--json\`, stdout is one document:

~~~json
{ "apiVersion": "v1", "command": "validate", "root": "/work/repo",
  "result": { "findings": [
    { "id": "link-target-missing", "severity": "error", "file": ".archcanvas/main.yaml",
      "address": "main:core-worker", "message": "..." } ],
    "summary": { "error": 1, "critical": 0, "warning": 0, "info": 0 } } }
~~~

- \`root\` is the project root; it is omitted when none was resolved (for example on a usage error). \`--help --json\` returns \`{ "result": { "usage": "..." } }\`.
- A failure with exit \`2\` prints \`{ "apiVersion": "v1", "command": "...", "root": "...", "error": { "code": "...", "message": "..." } }\` instead of \`result\`. Error codes:
  - \`usage\`: a bad command, flag or argument, or no command;
  - \`project-not-found\`: no \`.archcanvas/\` folder at \`--root\` or above the working directory;
  - \`project-unloadable\`: \`main.yaml\` is missing, unparseable, invalid or of an unsupported version, or the registry files cannot be read;
  - \`deployment-unknown\`, \`deployment-unloadable\`: \`crossings --deployment\` names no deployment, or one whose file was skipped;
  - \`address-invalid\`, \`address-unknown\`: \`placement\` got a malformed address, or one that names no node;
  - \`internal\`: an unexpected failure inside the CLI.
- Findings of severity \`error\` fail \`validate\` (exit \`1\`) under the default \`--fail-on error\`; lower severities fail only if you lower the threshold.
- \`--min-severity\` (default \`info\`) hides findings below that severity from the \`findings\` list, in JSON and text. It is a display floor only: \`summary\` and the exit code still count every finding. Use \`--min-severity warning\` to hide info-level hints.
- Severities, highest first: \`error\`, \`critical\`, \`warning\`, \`info\`. A finding has \`id\`, \`severity\` and \`message\`, plus \`file\`, \`address\`, \`deployment\` and \`suggestion\` when they apply.`;
