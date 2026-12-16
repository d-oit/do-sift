# ADR 0015 — Ship and type on Node 26 LTS

Status: accepted 2026-12-15

Supersedes the Node floor of
[`0011-node-24-floor.md`](0011-node-24-floor.md) (condensed as
`docs/decisions/0012-node-24-floor.md`), which set `engines.node` to `>=24`.
Everything else in that record — runtime agreement discipline, no authored
Python, prebuilt native binaries required — still holds and is restated here
unchanged.

## Context

Plan 104 (issue #250) spiked TypeScript 7 and `@types/node` 26. The type
upgrade needed a runtime-floor decision: adopting Node 26 types while the
floor stays Node 24 would let code compile against APIs Node 24 lacks, so
TYPES-02 waited on the maintainer. Meanwhile ADR 0011's 2026-11-30 review had
already moved the deployed line and the primary CI leg to Node 26, and the
Docker image rode `node:26-slim`, so the supported floor (24) trailed the
shipped runtime (26) — the same types-behind-runtime drift ADR 0012 was
written to end.

Node 24 entered maintenance on 2026-10-20 (EOL 2028-04-30); Node 26 is active
LTS ("Lithium", first LTS release 26.13.0 on 2026-10-28, EOL 2029-04-30), and
`@types/node` 26.6.12 is current. The maintainer decided on 2026-12-15 to
raise the floor to 26.

## Decision

**Node 26 is the supported floor.** `.nvmrc`, `engines.node`, the Volta pin,
the CI matrix, the Docker base image, and `@types/node` all state or run 26.
The `scripts/version-policy.ts` sensor (issue #167) fails when any of them
drifts below the declared floor, so the promise cannot rot silently the way
it did before ADR 0012.

## Consequences

- Types and runtime agree again, and both match the deployed line.
- `engines.node: ">=26"` refuses Node 24/22 installs that used to work;
  operators must upgrade before the next release.
- The check matrix is `[26]`; the Node 24 compatibility legs (linux check and
  windows/24) are removed rather than kept below the floor.
- The `createPublicKey` JWK cast from TYPES-01 is removed: with Node 26 types
  adopted, `JsonWebKeyInput["key"]` and `webcrypto.JsonWebKey` are the same
  shape and the explicit assertion is redundant.
- Non-LTS majors (25, 27-alpha) are not admitted implicitly.
- The runtime boundary is unchanged: no authored Python, no Python-driven
  native build.
- TS7-01 (TypeScript 7 upgrade) stays blocked on `typescript-eslint` support,
  not on the floor.
