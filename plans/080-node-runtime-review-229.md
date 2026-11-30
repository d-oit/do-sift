# Plan 080 — Node runtime posture review (issue #229)

Trigger: Node 26 Active LTS 2026-10-28 (26.13.0), Node 24 Maintenance LTS
2026-10-20, and the 2026-11-11 security release (26.13.1 / 24.22.3; high
HTTP/2 + TLS CVEs) left the Volta pin one patch behind the patched floor.

| ID    | Task                                                     | Status | Evidence                                                                                                |
| ----- | -------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------- |
| RT-01 | Refresh Volta pin to the newest 24.x security patch      | done   | `package.json` volta.node 24.22.2 → 24.22.3 (2026-11-11 security release)                               |
| RT-02 | Record ADR 0011 review with an explicit runtime decision | done   | `plans/adr/0011-node-24-floor.md` review section (floor stays 24; deploy rides 26; dated next review)   |
| RT-03 | Move deployed runtime to Node 26 and tilt the CI matrix  | done   | `Dockerfile` FROM node:26-slim; `ci.yml` check matrix `[26, 24]`                                        |
| RT-04 | Update docs/upgrading.md with the new schedule reality   | done   | support table rows for 24 (maintenance, security-pin rule), 25 (never supported), 26 (deployed runtime) |

Sources (checked 2026-11-30): [nodejs/Release schedule](https://github.com/nodejs/Release) — 26.x Active LTS (LTS start 2026-10-28, EOL 2029-04-30), 24.x Maintenance (2026-10-20, EOL 2028-04-30); [v24.22.3 release](https://nodejs.org/en/blog/release/v24.22.3) (2026-11-11 security release); [Evolving the Node.js Release Schedule](https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule) (annual cycle from Node 27, every major becomes LTS — the even-numbered-LTS heuristic no longer generalizes).

## Evidence

- Files: `package.json`, `docs/upgrading.md`, `plans/adr/0011-node-24-floor.md`, `Dockerfile`, `.github/workflows/ci.yml`, this plan, `plans/README.md`.
- Commands: `npx tsx scripts/ci-contract.ts` → PASS (gate + parity unchanged by the matrix reorder and merge_group trigger).
- Risks/open questions: the Dockerfile base move to `node:26-slim` is validated by the CI `container` smoke + check matrix; `.nvmrc` stays `24` (compatibility contract, per the ADR review).
- Status: done.
