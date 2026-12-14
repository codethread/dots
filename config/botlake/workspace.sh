# Source this in a launcher, then route only the child it execs.
botlake_route_workspace() {
  [ "${MISE_ENV:-}" = dev ] && [ -z "${BL_WORKSPACE+x}" ] || return 0
  local common root routes="${XDG_CONFIG_HOME:-$HOME/.config}/botlake/hub-projects"
  local newline='
'
  [ -f "$routes" ] || return 0

  # Use the main checkout for linked worktrees, and physical paths for exact matching.
  common=$(git -C "$1" rev-parse --is-inside-work-tree --path-format=absolute --git-common-dir 2>/dev/null) || return 0
  case $common in
    "true$newline"/*/.git) common=${common#*"$newline"} ;;
    *) return 0 ;;
  esac
  root=$(CDPATH='' cd -P -- "${common%/.git}" && printf '%s/' "$PWD") || return 1
  root=${root%/}
  case $root in
    *"$newline"*) return 0 ;; # Cannot be represented in the one-root-per-line file.
  esac
  [ ! -e "$root/.botlake/package.json" ] || return 0

  if grep -Fqx -- "$root" "$routes"; then
    export BL_WORKSPACE="$HOME/dev/projects/hub"
  else
    [ "$?" -eq 1 ] # A missing match is normal; a read error must stop the launch.
  fi
}
