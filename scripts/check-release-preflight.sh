#!/usr/bin/env bash
# check-release-preflight.sh — offline release pin agreement (read-only).
# Never tags, pushes, or publishes. Mirrors the upstream rust-pack scaffold
# (d-o-hub/do-harness docs/adoption.md "Releasing") adapted to the Node stack:
# VERSION, package.json, and CHANGELOG must agree before any tag.
#
#   scripts/check-release-preflight.sh            # offline pins agree
#   scripts/check-release-preflight.sh --release  # + target not yet published
set -euo pipefail
export LC_ALL=C

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${DO_SIFT_RELEASE_MODE:-candidate}"
CHECK_PUBLICATION=false
NO_PACKAGE_JSON=false
case "$MODE" in
  candidate|dry-run|recovery) : ;;
  *) echo "check-release-preflight.sh: invalid DO_SIFT_RELEASE_MODE '$MODE'" >&2; exit 2 ;;
esac
for arg in "$@"; do
  case "$arg" in
    --release) CHECK_PUBLICATION=true ;;
    --no-package-json) NO_PACKAGE_JSON=true ;;
    -h|--help)
      echo "usage: check-release-preflight.sh [--release] [--no-package-json]"
      exit 0 ;;
    *) echo "check-release-preflight.sh: unknown argument: $arg" >&2; exit 2 ;;
  esac
done

fail=0
pin_version=""
if [ -f "$ROOT/VERSION" ]; then
  pin_version="$(cat "$ROOT/VERSION")"
  # Trim only the outer whitespace: interior spaces are not a valid version.
  pin_version="${pin_version#"${pin_version%%[![:space:]]*}"}"
  pin_version="${pin_version%"${pin_version##*[![:space:]]}"}"
else
  echo "FAIL: VERSION file missing" >&2; fail=1
fi
if ! [[ "$pin_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "FAIL: VERSION '$pin_version' is not plain MAJOR.MINOR.PATCH" >&2; fail=1
fi

pkg_version=""
if [ "$NO_PACKAGE_JSON" = false ]; then
  if command -v node >/dev/null 2>&1; then
    pkg_version="$(node -e 'console.log(JSON.parse(require("fs").readFileSync("package.json","utf8")).version || "")' 2>/dev/null || true)"
  fi
  if [ -z "$pkg_version" ]; then
    echo "FAIL: package.json version unreadable" >&2; fail=1
  elif [ "$pkg_version" != "$pin_version" ]; then
    echo "FAIL: VERSION ($pin_version) != package.json ($pkg_version)" >&2; fail=1
  fi
fi

if ! grep -q "^## \[$pin_version\]" "$ROOT/CHANGELOG.md" 2>/dev/null; then
  echo "FAIL: CHANGELOG.md has no '## [$pin_version]' entry" >&2; fail=1
fi

tag_ref="refs/tags/v$pin_version"
if git -C "$ROOT" rev-parse --verify --quiet "$tag_ref" >/dev/null 2>&1; then
  tag_sha="$(git -C "$ROOT" rev-list -n 1 "$tag_ref" 2>/dev/null || true)"
  head_sha="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || true)"
  if [ "$MODE" = candidate ]; then
    echo "FAIL: tag v$pin_version already exists locally" >&2; fail=1
  elif [ -z "$tag_sha" ] || [ "$tag_sha" != "$head_sha" ]; then
    echo "FAIL: tag v$pin_version does not point to the checked-out commit" >&2; fail=1
  fi
elif [ "$MODE" = recovery ]; then
  echo "FAIL: recovery requires existing tag v$pin_version" >&2; fail=1
fi

if [ "$CHECK_PUBLICATION" = true ] && [ "$MODE" = candidate ]; then
  if command -v gh >/dev/null 2>&1; then
    repo="${GH_REPO:-${GITHUB_REPOSITORY:-}}"
    if [ -z "$repo" ]; then
      repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null || true)"
    fi
    if ! [[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
      echo "FAIL: repository identity unavailable for GitHub Release check" >&2; fail=1
    else
      release_response=""
      if release_response="$(gh api "repos/$repo/releases/tags/v$pin_version" 2>&1)"; then
        echo "FAIL: GitHub Release v$pin_version already exists" >&2; fail=1
      elif ! printf '%s' "$release_response" | grep -q 'HTTP 404'; then
        echo "FAIL: GitHub Release v$pin_version could not be checked" >&2; fail=1
      fi
    fi
  elif [ "${CI:-}" = "true" ] || [ "${DO_HARNESS_REQUIRE_TOOLS:-}" = "1" ]; then
    echo "FAIL: gh unavailable for --release guard under CI" >&2; fail=1
  else
    echo "WARN: gh unavailable; skipping published-release comparison" >&2
  fi
fi

if [ "$fail" -ne 0 ]; then exit 1; fi
echo "release-preflight: PASS (VERSION $pin_version pins agree)"
