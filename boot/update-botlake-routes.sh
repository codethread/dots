#!/bin/bash
# :module: Generate this host's Botlake allowlist from Hub's published project list and explicit local extras.
set -euo pipefail

case ${1:-} in
  -h|--help) printf 'Usage: %s [EXTRA_ROOT ...]\nExtra roots replace the saved set; omit them to reuse it.\nHub resolves the host from CT_HOST and CT_SLICE, or MISE_ENV.\n' "$0"; exit 0 ;;
esac

fail() { printf 'update-botlake-routes: %s\n' "$*" >&2; exit 1; }
umask 077

hub="$HOME/dev/projects/hub"
# Generated state: one path at cold boot and at login, whatever XDG variables a context has.
dir="$HOME/.local/state/botlake"
routes="$dir/hub-projects"
# Local choices stay in config, where they were before routes moved to state.
extras_dir="${XDG_CONFIG_HOME:-$HOME/.config}/botlake"
extras="$extras_dir/hub-projects.extra"
for file in "$routes" "$extras"; do
  [[ ! -L $file && ( ! -e $file || -f $file ) ]] || fail "Not a regular file: $file"
done

# Read Hub's list before touching anything, so a failure leaves the published routes alone.
list=$(bun "$hub/packages/recipes/src/projects-cli.ts") ||
  fail "Hub's project list failed; routes unchanged."

mkdir -p -- "$dir"
next=$(mktemp "$dir/.hub-projects.XXXXXX")
next_extras=
trap 'rm -f -- "$next" ${next_extras:+"$next_extras"}' EXIT

add_root() {
  local path=$1 origin=$2 root git_paths
  case $path in
    '~/'*) path="$HOME/${path#\~/}" ;;
    /*) ;;
    *) fail "Expected an absolute or ~/ checkout path ($origin)." ;;
  esac
  [[ $path != *$'\n'* ]] || fail "Checkout path contains a newline ($origin)."
  if [[ $origin == map && ! -e $path && ! -L $path ]]; then
    printf 'Skipping absent mapped checkout: %s\n' "$path" >&2
    return 0
  fi

  root=$(CDPATH='' cd -P -- "$path" 2>/dev/null && printf '%s/' "$PWD") ||
    fail "Cannot open checkout ($origin)."
  root=${root%/}
  [[ $root != *$'\n'* ]] || fail "Physical checkout path contains a newline ($origin)."
  git_paths=$(git -C "$root" rev-parse --path-format=absolute --git-common-dir --show-toplevel --is-inside-work-tree 2>/dev/null) ||
    fail "Not a Git checkout ($origin)."
  [[ $git_paths == "$root/.git"$'\n'"$root"$'\ntrue' ]] ||
    fail "Not a main Git checkout root ($origin)."
  printf '%s\n' "$root"
}

jq -sr '(
  if length == 1 and (.[0] | type) == "array" then .[0][]
  else error("expected one project array") end
)
| if type != "object" then error("expected a project object") else .path end
| if type != "string" or (startswith("/") | not) or contains("\n") or contains("\u0000")
  then error("expected a single-line absolute project path") else . end' <<<"$list" |
  while IFS= read -r path; do add_root "$path" map; done >> "$next" || fail "Invalid project list or checkout."

if (($#)); then
  mkdir -p -- "$extras_dir"
  next_extras=$(mktemp "$extras_dir/.hub-projects.extra.XXXXXX")
  for path in "$@"; do add_root "$path" 'explicit extra'; done | LC_ALL=C sort -u > "$next_extras"
  cat -- "$next_extras" >> "$next"
elif [[ -f $extras ]]; then
  jq -Rr 'if contains("\u0000") then error("invalid saved extra path") else . end' "$extras" |
    while IFS= read -r path; do add_root "$path" 'saved extra'; done >> "$next"
fi
LC_ALL=C sort -u -o "$next" "$next"

# Publish routes last, after both candidates have been validated completely.
if [[ -n $next_extras ]]; then mv -f -- "$next_extras" "$extras"; fi
mv -f -- "$next" "$routes"
