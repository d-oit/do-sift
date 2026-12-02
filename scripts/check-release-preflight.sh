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
RELEASE_MODE=false
NO_PACKAGE_JSON=false
for arg in "$@"; do
  case "$arg" in
    --release) RELEASE_MODE=true ;;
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
  pin_version="$(tr -d '[:space:]' < "$ROOT/VERSION")"
else
  echo "FAIL: VERSION file missing" >&2; fail=1
fi
case "$pin_version" in
  [0-9]*.[0-9]*.[0-9]*)
    case "$pin_version" in *[!0-9.]*) echo "FAIL: VERSION '$pin_version' is not plain MAJOR.MINOR.PATCH" >&2; fail=1;; esac
    ;;
  *) echo "FAIL: VERSION '$pin_version' is not plain MAJOR.MINOR.PATCH" >&2; fail=1 ;;
esac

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

if git -C "$ROOT" rev-parse --verify --quiet "refs/tags/v$pin_version" >/dev/null 2>&1; then
  echo "FAIL: tag v$pin_version already exists locally" >&2; fail=1
fi

if [ "$RELEASE_MODE" = true ]; then
  if command -v gh >/dev/null 2>&1; then
    repo="${GH_REPO:-$(git -C "$ROOT" remote get-url origin 2>/dev/null || true)}"
    # gh release view succeeds only when the Release exists.
    if gh release view "v$pin_version" --repo "$repo" >/dev/null 2>&1; then
      echo "FAIL: GitHub Release v$pin_version already exists" >&2; fail=1
    fi
  else
    if [ "${CI:-}" = "true" ] || [ "${DO_HARNESS_REQUIRE_TOOLS:-}" = "1" ]; then
      echo "FAIL: gh unavailable for --release guard under CI" >&2; fail=1
    else
      echo "WARN: gh unavailable; skipping published-release comparison" >&2
    fi
  fi
fi

if [ "$fail" -ne 0 ]; then exit 1; fi
echo "release-preflight: PASS (VERSION $pin_version pins agree)"
