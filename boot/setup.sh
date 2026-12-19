#!/bin/bash
# :module: Repo-specific setup after mise provisions tools, packages, files, and repos.
set -euo pipefail

case "${1:-}" in
  -h|--help) echo 'Usage: mise bootstrap (runs this post-repos hook)'; exit 0 ;;
  '') ;;
  *) echo "Unexpected argument: $1" >&2; exit 2 ;;
esac
: "${DOTFILES:?Run through mise bootstrap}"

warnings=()
warn() {
  warnings+=("$1")
  printf 'WARN: %s\n' "$1" >&2
}
optional_integration() {
  local label=$1
  shift
  # Call external commands so their own fail-fast behavior stays intact.
  if "$@"; then return 0; fi
  warn "$label failed; that tool may be unavailable. Fix the error above and rerun bootstrap."
}
summary() {
  if ((${#warnings[@]})); then
    printf '\nBootstrap setup warnings:\n' >&2
    printf '  WARN: %s\n' "${warnings[@]}" >&2
  fi
}
trap summary EXIT

# Hooks pass the bootstrap's profile (empty off dev); the baseline resolves CT_HOST and CT_SLICE.
# Keep mise exec's PATH, which supplies Bun.
with_host() (
  if [ -n "$BOTLAKE_PROFILE" ]; then export MISE_ENV=$BOTLAKE_PROFILE; fi
  path=$PATH
  . "$DOTFILES/config/env/base.sh"
  PATH=$path "$@"
)

# Dots clones only Hub; Hub clones the rest of this host's projects before anything reads them.
# It leaves existing checkouts alone and fails only when a clone fails.
with_host bun --no-install "$HOME/dev/projects/hub/packages/scripts/src/provision.ts"

# Official installers own agent CLIs; their updates remain a separate task.
optional_integration 'Agent CLI setup' "$DOTFILES/home/.local/bin/mise-llm" install

# The pinned Todoist fork commits its generated parser; no goyacc step is needed.
optional_integration 'Todoist build' /bin/bash -c 'cd "$HOME/dev/vendor/todoist" && go build -trimpath -o "$HOME/.local/bin/todoist" .'
# Homebrew owns Botlake's CLIs. The source checkout still supplies plugins to Paseo.
( cd "$HOME/dev/projects/botlake" && bun install --frozen-lockfile )
# Every host runs the Hub lake and routes Hub's projects for this host to it.
( cd "$HOME/dev/projects/hub" && bun install --frozen-lockfile --filter @hub/botlake --production --ignore-scripts )
with_host "$DOTFILES/boot/update-botlake-routes.sh"
# The agents repo owns its install/build/link steps behind its default mise task.
( cd "$HOME/dev/projects/agents" && mise run )

git -C "$DOTFILES" config core.hooksPath .githooks
"$DOTFILES/boot/shell.sh"
# Native Oven entrypoints and services require the locked workspace dependencies.
# Development verification (including fixes and docs) belongs to mise run build.
(
  cd "$DOTFILES"
  mise exec -- bun install --frozen-lockfile
)

if [ "$BOTLAKE_UI_ENABLED" = true ]; then
  (
    cd "$HOME/dev/projects/botlake-ui"
    mise run bootstrap
  )
fi
# Registration persists across logins without starting/restarting any daemon.
( cd "$DOTFILES" && mise daemons register )

# launchd loads later in native bootstrap, after the gitwatch dotfile is linked.
# Check its real execution PATH; gitwatch itself is linked in the next phase.
for cmd in bash git fswatch greadlink; do
  PATH="$SYNCENGINE_PATH" command -v "$cmd" >/dev/null || {
    echo "Missing syncengine dependency: $cmd. Apply bootstrap packages first." >&2
    exit 1
  }
done
[ -f "$HOME/dev/vendor/gitwatch/gitwatch.sh" ]

if [ -n "$GIT_MAINTENANCE_REPOSITORIES" ]; then
  (
    cd "$HOME/dev/projects/cc-notify"
    bun install --frozen-lockfile
    # Link the CLI into ~/.local/bin before dependent LaunchAgents load.
    make link-bin
    # Warn without blocking other services; cc-notify owns runtime validation.
    bun -e 'const missing = ["PUSHOVER_CC_KEY", "PUSHOVER_DEV_KEY"].filter(key => !process.env[key]);
      if (missing.length) console.error(`WARN: cc-notify is missing ${missing.join(", ")}. Notifications will not work until configured in ~/dev/projects/cc-notify/.env. Bootstrap will continue; inspect ~/.local/state/com.codethread.cc-notify/std.log after startup.`);'
  )
  "$DOTFILES/home/.local/bin/git-maintenance" register
fi
