# Format v1 fixtures

On-disk projects used by the format v1 tests. They are data only. Aggregator tests (task 14) and CLI golden tests (tasks 15–17) read them and assert the outcomes below.

## Fixtures

| Path | Purpose |
|---|---|
| `extends/` | `base` plus three projects that extend it (`local`, `cluster`, `remote-worker`), with trust zones and crossings. Its own README lists the expected outcomes. |
| `extends-chain/` | Chains of extending projects (`core`, `cloud`, `homelab`, `nested`, `diamond-conflict`) and the failure cases (`cycle-a`, `cycle-b`, `self-loop`, `dangling`). |
| `broken/` | Files that fail to parse or load. |
| `linked/upstream/` | A declared sibling project with one node, `worker`. |
| `linked/downstream/` | Declares `upstream` (reachable) and `gone` (path missing), and has four stand-in nodes that exercise each link outcome. |

## Expected outcomes

| Fixture | Expected |
|---|---|
| linked/downstream | `up-worker` ok; `up-missing` `link-target-missing` (error); `gone-node` `link-project-unreachable` (info, error with `--require-projects`); `ghost-node` `link-project-undeclared` (error) |

The `extends/` projects have no integrity errors. Existing architecture rules may add design findings; the CLI tests record whatever the current rules produce.
