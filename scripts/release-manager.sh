#!/usr/bin/env bash
# release-manager.sh — one canonical release entry point (Node adaptation of
# d-o-hub/do-harness scripts/release-manager.sh).
#
#   status                              workspace version, basis tag, commits
#                                       since it, implied bump. Read-only.
#   next [--ref <rev>] [--format plain|json]
#   eligible <count> <bump> [--force]   true when a derived release may be prepared
#   prepare <version>                   apply version to VERSION, package.json,
#                                       and seed CHANGELOG entry. Reviewed PR only.
#   --self-test                         hermetic bump-policy controls.
#
# Bump policy (upstream docs/releasing.md, next_version rules):
#   breaking (! or BREAKING CHANGE) -> major (>=1.0), minor (0.x), patch (0.0.x)
#   feat -> minor (>=1.0: minor; 0.x: minor; 0.0.x: patch)
#   fix, perf -> patch
#   docs/chore/test/refactor/ci/build/style/revert -> nothing on its own
#   non-conventional subject -> patch
#   merges ignored (--no-merges)
#   shipped-surface rename without Rename-Confirmed: -> held-rename
# Tagging is not here: the bump lands as a reviewed PR; auto-release.yml tags
# the merged commit. Never pushes or publishes.
set -euo pipefail
export LC_ALL=C

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REF="HEAD"
FORMAT="plain"
PUBLISHED_TAGS=""
MIN_RELEASE_COMMITS=3

usage() {
  cat <<'EOF'
usage: release-manager.sh status
       release-manager.sh next [--ref <rev>] [--published <tag,...>] [--format plain|json]
       release-manager.sh eligible <count> <bump> [--force]
       release-manager.sh prepare <version>
       release-manager.sh --self-test
EOF
}

require_version() {
  case "${1:-}" in
    [0-9]*.[0-9]*.[0-9]*)
      case "$1" in *[!0-9.]*) return 1;; esac
      # exactly three numeric components
      if [ "$(printf '%s' "$1" | awk -F. '{print NF}')" != "3" ]; then return 1; fi
      return 0 ;;
    *) return 1 ;;
  esac
}

current_version() { tr -d '[:space:]' < "$ROOT/VERSION" 2>/dev/null || echo ""; }
basis_tag() { git -C "$ROOT" describe --tags --abbrev=0 "$REF" 2>/dev/null || echo ""; }
published_tags_valid() {
  local remaining="${1:-}" tag
  [ -z "$remaining" ] && return 0
  case "$remaining" in ,*|*,|*,,*) return 1 ;; esac
  while [ -n "$remaining" ]; do
    if [[ "$remaining" == *,* ]]; then
      tag="${remaining%%,*}"
      remaining="${remaining#*,}"
    else
      tag="$remaining"
      remaining=""
    fi
    if ! [[ "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
      return 1
    fi
  done
}

published_has() {
  local target="$1"
  case ",$PUBLISHED_TAGS," in *,"$target",*) return 0 ;; *) return 1 ;; esac
}

# derive prints: BUMP NEXT COMMITS RELEASE_WORTHY  (one per line)
derive() {
  local ref="${1:-$REF}"
  local current basis commits bump next
  current="$(current_version)"
  basis="$(git -C "$ROOT" describe --tags --abbrev=0 "$ref" 2>/dev/null || echo "")"
  local range="$ref"
  if [ -n "$basis" ]; then range="$basis..$ref"; fi
  commits="$(git -C "$ROOT" rev-list --no-merges --count "$range" 2>/dev/null || echo 0)"

  local log
  log="$(git -C "$ROOT" log --no-merges --format='%s%n%b%n---END---' "$range" 2>/dev/null || true)"
  local breaking=false feat=false fix=false nonconv=false worthy=0
  local rename_unconfirmed=false rename_trailer=false
  if printf '%s' "$log" | grep -qi 'BREAKING CHANGE:\|BREAKING-CHANGE:\|Rename-Confirmed:'; then
    rename_trailer=false
    if printf '%s' "$log" | grep -q 'Rename-Confirmed:'; then rename_trailer=true; fi
    if printf '%s' "$log" | grep -qi 'BREAKING CHANGE:\|BREAKING-CHANGE:'; then breaking=true; fi
    if [ "$rename_trailer" = true ]; then :; fi
  fi
  # per-subject classification
  while IFS= read -r subject; do
    case "$subject" in
      "---END---"|"") continue ;;
      *"BREAKING CHANGE"*|*"!"*) : ;;
    esac
    # only subject lines precede blank body; approximate: lines not starting with space
    case "$subject" in
      feat*|fix*|perf*|docs*|chore*|test*|refactor*|style*|ci*|build*|revert*|BREAKING*) : ;;
    esac
  done <<< "$(git -C "$ROOT" log --no-merges --format='%s' "$range" 2>/dev/null || true)"

  local subjects
  subjects="$(git -C "$ROOT" log --no-merges --format='%s' "$range" 2>/dev/null || true)"
  while IFS= read -r s; do
    [ -z "$s" ] && continue
    lower="$(printf '%s' "$s" | tr '[:upper:]' '[:lower:]')"
    case "$lower" in
      *"!"*|*"breaking change"*) breaking=true; worthy=$((worthy+1)) ;;
      feat"("*|feat:*|feat\ *) feat=true; worthy=$((worthy+1)) ;;
      fix"("*|fix:*|fix\ *|perf"("*|perf:*|perf\ *) fix=true; worthy=$((worthy+1)) ;;
      docs*|chore*|test*|refactor*|style*|ci*|build*|revert*) : ;;
      *) nonconv=true; worthy=$((worthy+1)) ;;
    esac
  done <<< "$subjects"

  # shipped-surface rename detection (unconfirmed -> held-rename)
  local files
  files="$(git -C "$ROOT" diff --name-status "$range" 2>/dev/null | grep -E '^[RC][0-9]*\s' || true)"
  if [ -n "$files" ]; then
    local shipped=false internal_only=true
    while IFS= read -r line; do
      old="$(printf '%s' "$line" | awk '{print $2}')"
      case "$old" in
        packages/*/src/*|apps/*/src/*|do-harness.toml|Dockerfile|integrations/*|man/*|completions/*)
          shipped=true; internal_only=false ;;
        tests/*|docs/*|plans/*|examples/*|scripts/*|vendor/*|.agents/*) : ;;
        *) shipped=true; internal_only=false ;;
      esac
    done <<< "$files"
    if [ "$shipped" = true ] && [ "$internal_only" = false ]; then
      if [ "$breaking" = false ]; then
        if ! printf '%s' "$log" | grep -q 'Rename-Confirmed:'; then
          rename_unconfirmed=true
        else
          breaking=true; worthy=$((worthy+1))
        fi
      fi
    fi
  fi

  # Do not advance past a tagged basis until its immutable release receipt is verified.
  if [ -n "$basis" ] && ! published_has "$basis"; then
    printf '%s\n%s\n%s\n%s\n' "pending-release" "" "$commits" "$worthy"
    return 0
  fi
  # untagged workspace version -> pending (missing step is a tag, not a bump)
  if [ -n "$current" ]; then
    if ! git -C "$ROOT" rev-parse --verify --quiet "refs/tags/v$current" >/dev/null 2>&1; then
      # current version has no tag: pending unless basis already equals it
      if [ -z "$basis" ] || [ "$basis" != "v$current" ]; then
        printf '%s\n%s\n%s\n%s\n' "pending" "$current" "$commits" "$worthy"
        return 0
      fi
    fi
  fi
  if [ "$rename_unconfirmed" = true ]; then
    printf '%s\n%s\n%s\n%s\n' "held-rename" "" "$commits" "$worthy"
    return 0
  fi
  bump="none"; next=""
  if [ "$breaking" = true ] || [ "$feat" = true ] || [ "$fix" = true ] || [ "$nonconv" = true ]; then
    maj="${current%%.*}"; rest="${current#*.}"; min="${rest%%.*}"
    if [ "$maj" = "0" ] && [ "$min" = "0" ]; then
      # 0.0.x: everything releasable is a patch; 0.1.0 stays deliberate
      bump="patch"; next="0.0.$(( ${current##*.} + 1 ))"
    elif [ "$breaking" = true ]; then
      if [ "$maj" = "0" ]; then bump="minor"; next="$maj.$((min+1)).0"
      else bump="major"; next="$((maj+1)).0.0"; fi
    elif [ "$feat" = true ]; then
      if [ "$maj" = "0" ] && [ "$min" = "0" ]; then bump="patch"; next="0.0.$(( ${current##*.} + 1 ))"
      elif [ "$maj" = "0" ]; then bump="minor"; next="$maj.$((min+1)).0"
      else bump="minor"; next="$maj.$((min+1)).0"; fi
    else
      patch="${current##*.}"; bump="patch"; next="$maj.$min.$((patch+1))"
    fi
  fi
  printf '%s\n%s\n%s\n%s\n' "$bump" "$next" "$commits" "$worthy"
}

cmd_status() {
  out="$(derive "$REF")"
  bump="$(printf '%s' "$out" | sed -n '1p')"; next="$(printf '%s' "$out" | sed -n '2p')"
  commits="$(printf '%s' "$out" | sed -n '3p')"; worthy="$(printf '%s' "$out" | sed -n '4p')"
  echo "current: $(current_version)  basis: $(basis_tag || true)  commits: $commits  worthy: $worthy  bump: $bump  next: $next"
}

cmd_next() {
  out="$(derive "$REF")"
  bump="$(printf '%s' "$out" | sed -n '1p')"; next="$(printf '%s' "$out" | sed -n '2p')"
  commits="$(printf '%s' "$out" | sed -n '3p')"; worthy="$(printf '%s' "$out" | sed -n '4p')"
  if [ "$FORMAT" = "json" ]; then
    printf '{"bump":"%s","next":"%s","commits":%s,"worthy":%s,"current":"%s","basis":"%s"}\n' \
      "$bump" "$next" "${commits:-0}" "${worthy:-0}" "$(current_version)" "$(basis_tag || true)"
  else
    printf 'bump=%s\nnext=%s\ncommits=%s\nworthy=%s\n' "$bump" "$next" "$commits" "$worthy"
  fi
}

cmd_eligible() {
  count="${1:-0}"; bump="${2:-none}"; force=false
  for a in "$@"; do [ "$a" = "--force" ] && force=true; done
  case "$bump" in major|minor|patch) : ;; *) echo "false"; return 0 ;; esac
  if [ "$force" = true ]; then echo "true"; return 0; fi
  if [ "$count" -ge "$MIN_RELEASE_COMMITS" ]; then echo "true"; else echo "false"; fi
}

cmd_prepare() {
  version="${1:-}"
  require_version "$version" || { echo "release-manager.sh: invalid version '$version'" >&2; exit 2; }
  printf '%s\n' "$version" > "$ROOT/VERSION"
  node -e '
    const fs = require("fs");
    const p = JSON.parse(fs.readFileSync("package.json", "utf8"));
    p.version = process.argv[1];
    fs.writeFileSync("package.json", JSON.stringify(p, null, 2) + "\n");
  ' "$version"
  if ! grep -q "^## \[$version\]" "$ROOT/CHANGELOG.md"; then
    tmp="$(mktemp)"
    awk -v v="$version" '
      /^## \[/ && !done { print "## [" v "] — UNRELEASED\n"; done=1 }
      { print }
    ' "$ROOT/CHANGELOG.md" > "$tmp" && mv "$tmp" "$ROOT/CHANGELOG.md"
  fi
  bash "$ROOT/scripts/release-notes.sh" seed "v$version" >/dev/null
  echo "prepared $version (VERSION, package.json, CHANGELOG stub)"
}

self_test() {
  local out bump
  w="$(mktemp -d)"
  trap 'rm -rf "$w"' EXIT
  git -C "$w" init -q
  git -C "$w" config user.email t@t
  git -C "$w" config user.name t
  printf '0.2.3\n' > "$w/VERSION"
  git -C "$w" add VERSION
  git -C "$w" commit -qm "chore: init"
  git -C "$w" tag v0.2.3
  git -C "$w" commit -q --allow-empty -m "fix: one"
  ROOT="$w"

  PUBLISHED_TAGS=""
  out="$(derive HEAD)"
  bump="$(printf '%s' "$out" | sed -n '1p')"
  [ "$bump" = "pending-release" ] || { echo "self-test: expected pending-release, got $bump" >&2; return 1; }

  PUBLISHED_TAGS="v0.2.3"
  out="$(derive HEAD)"
  bump="$(printf '%s' "$out" | sed -n '1p')"
  [ "$bump" = "patch" ] || { echo "self-test: expected patch after verified receipt, got $bump" >&2; return 1; }
  [ "$(printf '%s' "$out" | sed -n '2p')" = "0.2.4" ] || { echo "self-test: wrong next version" >&2; return 1; }

  git -C "$w" tag -d v0.2.3 >/dev/null
  PUBLISHED_TAGS=""
  out="$(derive HEAD)"
  bump="$(printf '%s' "$out" | sed -n '1p')"
  [ "$bump" = "pending" ] || { echo "self-test: expected pending without a tag, got $bump" >&2; return 1; }
  echo "release-manager self-test: PASS (unverified basis, verified basis, untagged version)"
}
case "${1:-status}" in
  status)
    shift || true
    while [ $# -gt 0 ]; do
      case "$1" in
        --ref|--published)
          [ $# -ge 2 ] || { echo "missing value for $1" >&2; exit 2; }
          if [ "$1" = "--ref" ]; then REF="$2"; else PUBLISHED_TAGS="$2"; fi
          shift 2 ;;
        *) echo "unknown status option: $1" >&2; usage >&2; exit 2 ;;
      esac
    done
    published_tags_valid "$PUBLISHED_TAGS" || { echo "invalid --published tag list" >&2; exit 2; }
    cmd_status ;;
  next)
    shift || true
    while [ $# -gt 0 ]; do
      case "$1" in
        --ref|--format|--published)
          [ $# -ge 2 ] || { echo "missing value for $1" >&2; exit 2; }
          case "$1" in
            --ref) REF="$2" ;;
            --format) FORMAT="$2" ;;
            --published) PUBLISHED_TAGS="$2" ;;
          esac
          shift 2 ;;
        *) echo "unknown next option: $1" >&2; usage >&2; exit 2 ;;
      esac
    done
    case "$FORMAT" in plain|json) : ;; *) echo "invalid --format: $FORMAT" >&2; exit 2 ;; esac
    published_tags_valid "$PUBLISHED_TAGS" || { echo "invalid --published tag list" >&2; exit 2; }
    cmd_next ;;
  eligible) shift || true; cmd_eligible "$@" ;;
  prepare) shift || true; cmd_prepare "$@" ;;
  --self-test) self_test ;;
  -h|--help|help) usage ;;
  *) echo "unknown command: $1" >&2; usage >&2; exit 2 ;;
esac

