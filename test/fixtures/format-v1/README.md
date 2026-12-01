# Format v1 fixtures

On-disk projects used by the format v1 tests. They are data only. Aggregator tests (task 14) and CLI golden tests (tasks 15–17) read them and assert the outcomes below.

## Fixtures

| Path | Purpose |
|---|---|
| `extends/` | `base` plus three projects that extend it (`local`, `cluster`, `remote-worker`), with trust zones and crossings. Its own README lists the expected outcomes. |
| `extends-chain/` | Chains of extending projects (`core`, `cloud`, `onprem`, `nested`, `diamond-conflict`) and the failure cases (`cycle-a`, `cycle-b`, `self-loop`, `dangling`). |
| `extends-append/` | A three-project chain (`core` ← `cloud` ← `onprem`) whose patches use `{ append }` on node, zone, edge, entity and canvas lists. Each project holds the files its own `codeRefs` and `decision` paths name, so every entry resolves only from the project that wrote it. |
| `unreferenced/` | A project without `extends` whose `main.yaml` reaches one subsystem (`orders.yaml`), plus two files nothing loads: a stray canvas (`stray.yaml`) and a leftover overlay (`deployments/old.yaml`, `kind: Deployment`). |
| `broken/` | Files that fail to parse or load. |
| `linked/upstream/` | A declared sibling project with one node, `worker`. |
| `linked/downstream/` | Declares `upstream` (reachable) and `gone` (path missing), and has four stand-in nodes that exercise each link outcome. |

## Expected outcomes

| Fixture | Expected |
|---|---|
| linked/downstream | `up-worker` ok; `up-missing` `link-target-missing` (error); `gone-node` `link-project-unreachable` (info, error with `--require-projects`); `ghost-node` `link-project-undeclared` (error) |
| unreferenced | `file-unreferenced` (warning) on `.archcanvas/stray.yaml` and on `.archcanvas/deployments/old.yaml`, whose message calls it a leftover deployment overlay. `orders.yaml` is reached and not reported. |
| extends-append/onprem | No `coderef-*` or `decision-*` findings. `resolve --json` lists `pathOrigins` for core's and cloud's entries with their `index`; `crossings` tags each `enforcedBy` entry with the base that wrote it. |

The `extends/` projects have no integrity errors. Existing architecture rules may add design findings; the CLI tests record whatever the current rules produce.
