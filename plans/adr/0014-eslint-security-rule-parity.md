# ADR 0014 — Local ESLint parity for Codacy security findings

Status: accepted 2026-12-08 (owner approval during PR #263 remediation)

## Context

Codacy analyzes this repository with `eslint-plugin-security` and reports dynamic filesystem paths as `security/detect-non-literal-fs-filename`. The repository's flat ESLint configuration does not load that plugin. As a result, a narrow `eslint-disable-next-line security/detect-non-literal-fs-filename` directive is rejected locally as an unknown rule, even though Codacy recognizes it. An unqualified `eslint-disable-next-line` would suppress every rule on that line and is not acceptable.

The dynamic paths in release asset verification and repository scanners are intentional, but each exception needs an explicit safety rationale and bounded inputs. In particular, the repository policy scanner must not traverse symlinked files or directories outside the checkout.

## Decision

Add `eslint-plugin-security` as a development dependency, register it in `eslint.config.mjs`, and enable only `security/detect-non-literal-fs-filename` locally. Keep exact, line-scoped suppressions only where the path is bounded by an allowlist or a repository-root walker, with a rationale adjacent to the call. Harden the walker so it skips symlinks. Do not disable the rule globally or use unqualified lint suppressions.

## Consequences

- Local ESLint and Codacy now recognize the same filesystem-path rule; normal checks can validate narrow inline exceptions rather than failing on unknown rule names.
- The security rule applies to the whole repository and may reveal additional dynamic-path call sites that must be fixed or justified individually.
- The package is development-only; runtime dependencies and product behavior are unchanged.
- The policy walker no longer follows symlinks, which prevents repository scans from escaping their intended tree.
