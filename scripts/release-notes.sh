#!/usr/bin/env bash
# release-notes.sh — compose and validate the GitHub Release body.
# Node adaptation of d-o-hub/do-harness scripts/release-notes.sh.
# Groups GitHub's generated changelog by conventional-commit type in each
# pull-request title (labels are not used in this repo).
#
#   release-notes.sh compose <tag> <generated> <out> [<curated>]
#   release-notes.sh check <tag> <file>
#   release-notes.sh seed <tag> [<out>]
set -euo pipefail
export LC_ALL=C

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMPLATE="$ROOT/.github/release-notes-template.md"

fail() { echo "release-notes.sh: $*" >&2; exit 1; }
usage() {
  cat <<'EOF'
usage: release-notes.sh compose <tag> <generated> <out> [<curated>]
       release-notes.sh check <tag> <file>
       release-notes.sh seed <tag> [<out>]
EOF
}

bucket_for() {
  local t="$1"
  case "$t" in
    feat) echo "Features" ;;
    fix) echo "Fixes" ;;
    perf) echo "Performance" ;;
    docs) echo "Documentation" ;;
    refactor) echo "Refactors" ;;
    test) echo "Tests" ;;
    revert) echo "Reverts" ;;
    chore|ci|build|style) echo "Maintenance" ;;
    *) echo "Other changes" ;;
  esac
}

cmd_seed() {
  local tag="${1:-}"; local out="${2:-$ROOT/docs/releases/$1.md}"
  [ -z "$tag" ] && fail "seed needs <tag>"
  [ -f "$TEMPLATE" ] || fail "template missing: $TEMPLATE"
  if [ -e "$out" ]; then echo "seed: exists, not overwriting: $out"; return 0; fi
  mkdir -p "$(dirname "$out")"
  sed -e "s/{{TAG}}/$tag/g" -e "s/{{VERSION}}/${tag#v}/g" "$TEMPLATE" > "$out"
  echo "seed: wrote $out"
}

cmd_compose() {
  local tag="${1:-}"; local generated="${2:-}"; local out="${3:-}"; local curated="${4:-}"
  [ -z "$tag" ] || [ -z "$generated" ] || [ -z "$out" ] && { usage >&2; exit 2; }
  [ -f "$generated" ] || fail "generated notes missing: $generated"
  local header=""
  if [ -n "$curated" ] && [ -f "$curated" ]; then header="$curated"
  elif [ -f "$ROOT/docs/releases/$tag.md" ]; then header="$ROOT/docs/releases/$tag.md"
  else header="$TEMPLATE"; fi
  [ -f "$header" ] || fail "no header: $header"
  local work; work="$(mktemp -d)"; trap 'rm -rf "$work"' RETURN
  sed -e "s/{{TAG}}/$tag/g" -e "s/{{VERSION}}/${tag#v}/g" "$header" > "$work/header.md"
  # regroup generated bullets by conventional type in the PR title
  for s in "Breaking changes" "Features" "Fixes" "Performance" "Documentation" "Refactors" "Tests" "Reverts" "Maintenance" "Other changes"; do
    : > "$work/$(echo "$s" | tr ' ' '_').md"
  done
  in_bullets=false
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      "* "*)
        in_bullets=true
        title="$(printf '%s' "$line" | sed -E 's/^\* (.*) by @.*$/\1/')"
        lower="$(printf '%s' "$title" | tr '[:upper:]' '[:lower:]')"
        if printf '%s' "$lower" | grep -q '!'; then
          echo "$line" >> "$work/Breaking_changes.md"
        else
          type="$(printf '%s' "$lower" | sed -E 's/^([a-z]+)(\(.+\))?(!)?:.*$/\1/')"
          bucket="$(bucket_for "$type")"
          echo "$line" >> "$work/$(echo "$bucket" | tr ' ' '_').md"
        fi
        ;;
      "## New Contributors"*|"## New "*)
        echo "$line" >> "$work/Other_changes.md" ;;
      "**Full Changelog**"*)
        echo "" >> "$work/body.md" 2>/dev/null || true
        echo "$line" > "$work/trailer.md" ;;
      *)
        if [ "$in_bullets" = true ]; then
          case "$line" in ""|"## "*) : ;; *) echo "$line" >> "$work/Other_changes.md" ;; esac
        fi
        ;;
    esac
  done < "$generated"
  {
    cat "$work/header.md"; echo ""
    for s in "Breaking changes" "Features" "Fixes" "Performance" "Documentation" "Refactors" "Tests" "Reverts" "Maintenance" "Other changes"; do
      f="$work/$(echo "$s" | tr ' ' '_').md"
      if [ -s "$f" ]; then echo "## $s"; echo ""; cat "$f"; echo ""; fi
    done
    [ -f "$work/trailer.md" ] && cat "$work/trailer.md"
  } > "$out"
  # every input bullet must survive
  want="$(grep -c '^\* ' "$generated" || true)"
  got="$(grep -c '^\* ' "$out" || true)"
  if [ "$got" -lt "$want" ]; then fail "composer dropped bullets ($got < $want)"; fi
  echo "compose: $out ($got bullets)"
}

cmd_check() {
  local tag="${1:-}"; local file="${2:-}"
  [ -z "$tag" ] || [ -z "$file" ] && { usage >&2; exit 2; }
  [ -f "$file" ] || fail "missing: $file"
  for section in "Breaking changes" "Install" "Verify the download" "Requirements" "Known limitations" "Changes"; do
    grep -q "$section" "$file" || fail "body missing section: $section"
  done
  grep -q "$tag" "$file" || fail "body does not mention $tag"
  echo "check: PASS ($file carries all required sections)"
}

case "${1:-}" in
  compose) shift; cmd_compose "$@" ;;
  check) shift; cmd_check "$@" ;;
  seed) shift; cmd_seed "$@" ;;
  *) usage >&2; exit 2 ;;
esac
