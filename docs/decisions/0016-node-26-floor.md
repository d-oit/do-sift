# 0016 — Ship and type on Node 26 LTS

Status: accepted (2026-12-15; supersedes the Node floor in
[`0012`](0012-node-24-floor.md); source: `plans/104-typescript7-node26-250.md`,
TYPES-02, issue #250)

## Context

ADR 0011's 2026-11-30 review already made Node 26 the deployed line and the
primary CI leg, and the Docker image rides `node:26-slim`, but ADR 0012 kept
the supported floor at Node 24: `engines.node`, `.nvmrc`, the Volta pin, and
`@types/node` described Node 24. Types again described a runtime one major
behind the shipped image, and plan 104's spike (TYPES-01) showed
`@types/node` 26 is otherwise a drop-in for this tree.

Node 24 entered maintenance on 2026-10-20 (EOL 2028-04-30); Node 26 is active
LTS ("Lithium", EOL 2029-04-30). The maintainer made the floor decision on
2026-12-15: raise the floor to 26 rather than adopt Node 26 types over a
Node 24 floor, which would let code compile against APIs Node 24 lacks.

## Decision

**Node 26 is the supported floor.** `engines.node`, `.nvmrc`, the Volta pin
(26.15.0), `@types/node` (^26.6.12), the CI matrix, and the Docker base image
all state or run 26; the `scripts/version-policy.ts` sensor enforces the
agreement. Nothing below the floor is tested or typed against.

## Consequences

- Types and runtime agree with the deployed line again.
- `engines.node: ">=26"` refuses Node 24/22 installs that used to work;
  operators must upgrade before the next release.
- The Node 24 compatibility confirmation CI legs are removed; the check
  matrix is `[26]` and analytics covers Linux + Windows on 26.
- The version-specific cast at the `createPublicKey` JWK boundary (plan 104,
  TYPES-01) is removed; `webcrypto.JsonWebKey` is the only shape.
- TS7-01 (TypeScript 7) remains blocked for an unrelated reason:
  `typescript-eslint` still requires the TypeScript 6 API.

Long-form record: [`plans/adr/0015-node-26-floor.md`](../../plans/adr/0015-node-26-floor.md).
