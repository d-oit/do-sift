# Plan 087 — do-harness CLI + release logic adoption

Status: adoption complete (2026-12-02); maintenance HARN-06 complete (2026-12-11). Adopted do-harness and ported the upstream release pipeline (d-o-hub/do-harness docs/releasing.md,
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
| HARN-06 | Update installed do-harness to latest upstream release and reclaim safe package-cache space                                                                                                                    | `do-harness version`      | done (0.11.0; npm cache reduced 9.6G → 2.8G)                                                        |

## Conventions (upstream parity, Node-adapted)

- Single source: `VERSION` == `package.json` version == `CHANGELOG.md ## [x.y.z]`.
- Bump policy (next_version, docs/releasing.md): breaking → major (≥1.0) / minor (0.x) / patch (0.0.x); `feat` → minor/patch; `fix`/`perf` → patch; docs/chore/test/refactor/ci/build/style/revert → nothing; non-conventional subject → patch; merges ignored (`--no-merges`); shipped-surface rename without `Rename-Confirmed:` → `held-rename`.
- Shipped surfaces (Node): `packages/*/src/**`, `apps/*/src/**`, `packages/server/src/mcp.ts`, `do-harness.toml` sensor/config schema, published artifacts (`Dockerfile`, `integrations/`, `completions/`, `man/`). Internal: `tests/**`, `docs/**`, `plans/**`, `examples/**`, `scripts/**`, `vendor/**`, `.agents/**`.
- Tag == version enforced in preflight; nothing publishes unless tagged commit passes `release` set; untagged dispatch = dry run; recovery reuses immutable Release, never moves tag.
- No Python in maintained code (INV-001): control plane is bash + `gh` + `jq`, never `release_identity.py`.

## Evidence

- `do-harness version`: 0.7.0 (606df20 2026-11-30), installer checksum OK, `gh attestation verify` exit 0.
- HARN-06 evidence appended below; earlier lines record adoption evidence.

### HARN-06 evidence — 2026-12-11

Files: `plans/087-do-harness-release-logic.md`, `plans/README.md`
Commands:

- `gh api repos/d-o-hub/do-harness/releases/latest --jq '{tag_name, published_at, html_url, asset: [.assets[] | select(.name | contains("x86_64-unknown-linux")) | {name, size, digest, browser_download_url}]}'` → latest `v0.11.0`, published 2026-12-11; Linux x86_64 asset digest `sha256:9c6d2e5c2caebccc6ddc64598dba8d1d6e9c2dad248ce84b816f8ae154e16fad`.
- `RUSTUP_TOOLCHAIN=1.99.0-x86_64-unknown-linux-gnu cargo install do-harness --version 0.11.0 --locked --root "$HOME/.local" --force` → installed v0.11.0 at `~/.local/bin`.
- `do-harness --version` → `do-harness 0.11.0`.
- `npm cache clean --force` → pass; `~/.npm` reduced from 9.6G to 2.8G; `df -h "$HOME"` changed from 224G used / 733G available to 217G used / 740G available.
  Risks/open questions: npm cache is regenerable; cleared package content may need redownloading.
  Status: done
