# Extends fixtures

On-disk projects for the `extends` model. They are data only; later tests read them and assert the outcomes below. `local`, `cluster` and `remote-worker` each extend `base` (`extends: app`, with `projects.app` pinned to `https://github.com/fixtures/extends`, `path: base`; see `../README.md` for how the tests serve it). Decision paths resolve against the project that wrote them, so the ADRs live in `cluster/docs/adr/`.

## Expected outcomes

| Project | Expected |
|---|---|
| `base` | No zones, no trust findings, no errors. |
| `local` | No crossings. |
| `cluster` | Crossing 1: `api → agent-runtime` is `down`, enforced by zone `cluster/tenant` (network-policy). Crossing 2: `agent-runtime → object-store` is `up`, enforced by edge `enforcedBy` (presigned-url, `source: edge`). |
| `remote-worker` | Crossing 1: `agent-runtime → edge-waf` is `up`, enforced by the node (`trust-enforcer`). Crossing 2: `api → agent-runtime` is `down`, unenforced, giving `trust-crossing-unenforced` at info. `edge-waf → object-store` sits inside `provider`, so it is not a crossing. |
