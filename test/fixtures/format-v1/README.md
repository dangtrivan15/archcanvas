# Format v1 fixtures

On-disk projects used by the format v1 tests. They are data only. Aggregator tests (task 14) and CLI golden tests (tasks 15–17) read them and assert the outcomes below.

## Pins

Projects reach each other through git pins. Each group folder (`extends/`, `extends-append/`, `extends-chain/`, `linked/`) stands for one GitHub repository, `https://github.com/fixtures/<group>`, at the commit `0123456789abcdef0123456789abcdef01234567`. A `projects:` entry's `path` is the project folder inside its group, e.g. `extends-chain/nested/ext` pins `nested/base`.

`test/helpers/fixturePins.ts` serves these repositories without a network: `fixtureGitHub()` is a fake GitHub built from the group folders, and `fixtureOpener` opens a pinned folder straight from disk. Tests that run the CLI work on a temporary copy of the group (`copyFixtureGroup`), because the CLI writes `.archcanvas/vendor/` and `.archcanvas/.gitignore` into the project it opens.

## Fixtures

| Path | Purpose |
|---|---|
| `extends/` | `base` plus three projects that extend it (`local`, `cluster`, `remote-worker`), with trust zones and crossings. Its own README lists the expected outcomes. |
| `extends-chain/` | Chains of extending projects (`core`, `cloud`, `cloud-override`, `onprem`, `nested`, `diamond-conflict`) and the failure cases (`cycle-a`, `cycle-b`, `self-loop`, `dangling`, which pins a folder the repository does not have, and `ext-broken`, whose base's `main.yaml` does not parse). |
| `extends-append/` | A three-project chain (`core` ← `cloud` ← `onprem`) whose patches use `{ append }` on node, zone, edge, entity and canvas lists. Each project holds the files its own `codeRefs` and `decision` paths name, so every entry resolves only from the project that wrote it. |
| `unreferenced/` | A project without `extends` whose `main.yaml` reaches one subsystem (`orders.yaml`), plus two files nothing loads: a stray canvas (`stray.yaml`) and a leftover overlay (`deployments/old.yaml`, `kind: Deployment`). |
| `broken/` | Files that fail to parse or load. |
| `linked/upstream/` | A declared sibling project with one node, `worker`. |
| `linked/downstream/` | Declares `upstream` (reachable) and `gone` (pinned to `nowhere`, a folder the repository does not have), and has four stand-in nodes that exercise each link outcome. |
| `linked/upstream-ext/` | Extends `upstream` and adds one node, `extra`. |

## Expected outcomes

| Fixture | Expected |
|---|---|
| linked/downstream | `up-worker` ok; `up-missing` `link-target-missing` (error); `gone-node` `link-project-unreachable` (info, error with `--require-projects`); `ghost-node` `link-project-undeclared` (error) |
| unreferenced | `file-unreferenced` (warning) on `.archcanvas/stray.yaml` and on `.archcanvas/deployments/old.yaml`, whose message calls it a leftover deployment overlay. `orders.yaml` is reached and not reported. |
| extends-append/onprem | No `coderef-*` or `decision-*` findings. `resolve --json` lists `pathOrigins` for core's and cloud's entries with their `index`; `crossings` tags each `enforcedBy` entry with the base that wrote it. |

The `extends/` projects have no integrity errors. Existing architecture rules may add design findings; the CLI tests record whatever the current rules produce.
