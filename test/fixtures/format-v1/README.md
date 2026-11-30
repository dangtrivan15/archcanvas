# Format v1 fixtures

On-disk projects used by the format v1 tests. They are data only. Aggregator tests (task 14) and CLI golden tests (tasks 15–17) read them and assert the outcomes below.

## Fixtures

| Path | Purpose |
|---|---|
| `worked-example/` | One logical canvas (`main.yaml`) with three deployments: `local`, `cluster` (two trust zones, crossings enforced), and `remote-worker` (crossings unenforced). `docs/adr/` holds the `decision` targets, so those paths resolve. |
| `linked/upstream/` | A declared sibling project with one node, `worker`. |
| `linked/downstream/` | Declares `upstream` (reachable) and `gone` (path missing), and has four stand-in nodes that exercise each link outcome. |

## Expected outcomes

| Fixture | Expected |
|---|---|
| worked-example `local` | no crossings |
| worked-example `cluster` | `api → agent-runtime` down, enforced (zone `cluster/tenant`, network-policy); `agent-runtime → object-store` up, enforced (crossing note) |
| worked-example `remote-worker` | `api → agent-runtime` down, unenforced (`trust-crossing-unenforced` info); `agent-runtime → object-store` up, unenforced (`trust-crossing-unenforced` **critical**) |
| worked-example `placement main:agent-runtime` | cluster → `cluster/tenant` explicit; local → `host` default; remote-worker → `customer-host` explicit |
| linked/downstream | `up-worker` ok; `up-missing` `link-target-missing` (error); `gone-node` `link-project-unreachable` (info, error with `--require-projects`); `ghost-node` `link-project-undeclared` (error) |

The worked example has no integrity errors. Existing architecture rules may add design findings; tasks 14 and 15 record whatever the current rules produce.
