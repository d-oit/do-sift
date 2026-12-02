# Plan 087 — do-harness CLI + release logic adoption

Status: done (2026-12-02). Adopted pinned do-harness CLI v0.7.0 and ported the upstream release pipeline (d-o-hub/do-harness docs/releasing.md,
docs/adoption.md "Releasing") to the Node stack. No publishing; publish job
stays absent per AGENTS.md approval boundaries.

## Tasks

| ID      | Description                                                                                                                                                                                                    | Sensor gate               | Status                                                                                              |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------- |
| HARN-01 | Pinned install do-harness v0.7.0 (checksum + attestation), `doctor` clean, hooks wired                                                                                                                         | `doctor`                  | done (v0.7.0 606df20, sha256 OK, attestation exit 0)                                                |
| HARN-02 | `VERSION` pin + offline preflight `scripts/check-release-preflight.sh` + TS port `scripts/release-preflight.ts` + sensors in `do-harness.toml` + `SENSOR_DEFS`/`stale.ts` release set                          | `release` / `policy`      | done (preflight PASS; release set 14/14 green both runners)                                         |
| HARN-03 | `scripts/release-manager.sh` (status/next/prepare/eligible, next_version bump policy, held-rename) + `scripts/release-notes.sh` (seed/compose/check) + `.github/release.yml` + template + `plans/RELEASING.md` | `release`                 | done (`next` → pending/0.1.0, no tag yet; notes seed/check pass)                                    |
| HARN-04 | `auto-release.yml` (derive → release PR → tag on merge) + `release.yml` upgrade (resolve/preflight/build/checksums/notes; publish still absent)                                                                | `policy`                  | done (YAML valid; publish job stays absent per AGENTS.md)                                           |
| HARN-05 | AGENTS.md pin v0.7.0 + `docs/release.md` pointer; full `verification` + `release` sets green, PR with CI green incl. Codacy                                                                                    | `verification`, `release` | done (upstream task 4 recorded; PR #241 merged as 4fcf3da, 15/15 checks incl. Codacy + verify-gate) |

## Conventions (upstream parity, Node-adapted)

- Single source: `VERSION` == `package.json` version == `CHANGELOG.md ## [x.y.z]`.
- Bump policy (next_version, docs/releasing.md): breaking → major (≥1.0) / minor (0.x) / patch (0.0.x); `feat` → minor/patch; `fix`/`perf` → patch; docs/chore/test/refactor/ci/build/style/revert → nothing; non-conventional subject → patch; merges ignored (`--no-merges`); shipped-surface rename without `Rename-Confirmed:` → `held-rename`.
- Shipped surfaces (Node): `packages/*/src/**`, `apps/*/src/**`, `packages/server/src/mcp.ts`, `do-harness.toml` sensor/config schema, published artifacts (`Dockerfile`, `integrations/`, `completions/`, `man/`). Internal: `tests/**`, `docs/**`, `plans/**`, `examples/**`, `scripts/**`, `vendor/**`, `.agents/**`.
- Tag == version enforced in preflight; nothing publishes unless tagged commit passes `release` set; untagged dispatch = dry run; recovery reuses immutable Release, never moves tag.
- No Python in maintained code (INV-001): control plane is bash + `gh` + `jq`, never `release_identity.py`.

## Evidence

- `do-harness version`: 0.7.0 (606df20 2026-11-30), installer checksum OK, `gh attestation verify` exit 0.
- Commands + results appended on close; risks in plans/risks.md if new.
