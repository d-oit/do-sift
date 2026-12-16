# do-sift

**Research with receipts.** A plugin-based, token-frugal web research engine.

do-sift answers questions with verifiable sources: every claim links to stored
evidence, search mode costs zero LLM calls, and answer mode makes at most one
bounded synthesis call.

## Architecture

Everything is a plugin

- `packages/kernel` — plugin manifest validation, lifecycle, capability grants
- `packages/contracts` — shared zod schemas (models, search, harnesses, evidence)
- `packages/plugins/*` — model router, search providers, research/browser/computer
  harnesses, extraction, storage, site-access policy, web console

See `plans/000-product-and-decisions.md` for the full decision log and
`docs/deployment.md` ("Architecture in one paragraph") for the runtime design.

## Constraints (enforced, not aspirational)

- TypeScript/Node only; no authored Python and no Python runtime requirement.
- Paid API calls require explicit opt-in and verified price metadata.
- Browser automation is policy-gated: no stealth, no CAPTCHA bypass, and
  sites whose terms prohibit automation (LinkedIn and similar) are
  default-deny. See `plans/adr/0005-browser-ethics-boundary.md`.
- Computer automation is local-only, interactive-consent-gated, and disabled
  by default.

## Development

```bash
npm install
npm run check:fast   # format, lint, types, policy, guardrails, skills, governance, links
npm run check        # fast checks + tests + evals + build
npm run build        # explicit tsconfig.build.json production build
npm run eval:offline # deterministic retrieval/citation/budget fixtures
```

Found a security problem? [SECURITY.md](SECURITY.md) is the reporting policy.
New to the codebase? [docs/README.md](docs/README.md) indexes every guide;
the [contributor guide](docs/contributing-guide.md) walks through adding a
plugin end to end, the [architecture index](docs/architecture/README.md)
explains how the pieces fit, and [docs/decisions/](docs/decisions/README.md)
records why they are shaped that way. To start the server, stream one search,
and read the stored run back with the CLI, follow
[run it locally](docs/contributing-guide.md#run-it-locally).

Requires Node >= 26 (see [docs/upgrading.md](docs/upgrading.md) for version justification, manager setup, and upgrade instructions).

### Dev signal harness

Development checks also run as recorded, receipt-producing signals, ported
from d-o-hub/do-harness concepts (`plans/adr/0007-dev-signal-harness.md`).
Sensors wrap the repo's own check pipeline steps, grouped into named signal
sets: `feedback` for the edit/fix loop, `verification` before claiming a task
done, `release` for release gating. Each run appends to an append-only,
hash-chained event log and writes per-set evidence receipts under
`.do-harness/` (gitignored). A sensor failing 3 consecutive runs is halted —
skipped and reported failed — until `npm run signals -- errors clear --sensor
<name>`; never clear a strike before fixing the cause. Git hooks are optional:
`npm run hooks:install` wires pre-commit to the feedback set and pre-push to
the verification set.

```bash
npm run signals -- verify --set feedback  # fast feedback loop
npm run signals -- status                 # last recorded state per sensor
npm run hooks:install                     # activate pre-commit/pre-push hooks
```

## Deployment

Single-owner pre-alpha deployment: libSQL storage (local file by default,
Turso behind env config), owner-allowlist auth (the fallback posture) or a
multi-tenant OIDC provider, HTTP server intended for loopback or a
TLS-terminating reverse proxy. Storage, budgets, and jobs are tenant-scoped
from migration 0011; see [docs/multi-tenant-auth.md](docs/multi-tenant-auth.md)
for the auth provider contract, per-tenant grants, and the process-per-tenant
limit. See [docs/deployment.md](docs/deployment.md) for configuration, auth,
backup cadence, and known limits.

## Quality gate

The research/evidence pipeline is measured by a repeatable manual protocol
([docs/quality-gate.md](docs/quality-gate.md)): 8 fixed questions over the
live search path, scored per dimension (retrieval relevance, extraction
cleanliness, citation resolution, degradation honesty, injection
observation) with all limits stated. Versioned run artifacts live in
`evals/quality/` — twelve recorded runs, including per-provider search
health receipts and live validation of the noise classifier, merged-search
composition, and charset-aware decode. No quality claim cites a run without
repeating its limits.

A static report tracking quality score trends, per-question score heatmaps, and
side-by-side run diff comparisons is available in the [Evals Dashboard](evals/dashboard/index.html)
(generated via `npm run evals:dashboard`).

## Status

Pre-alpha. FND, CORE, SRC, ANS, BRW, CMP, OPS, and the QUAL gate protocol
milestones are complete (see `plans/`); the last recorded live run is
`evals/quality/run-016-2026-09-21.json` (meanAll 0.95 held, with
limits; series high remains `run-012-2026-09-19.json` at 0.9625). Owner-gated next steps: Marginalia api2 key and a live model
adapter.

## Security

Report suspected vulnerabilities privately — see [SECURITY.md](SECURITY.md)
for supported versions, scope, and how to report. Fetched web content is
untrusted data; paste URLs, not page text.

## License

MIT
