#!/bin/bash
# :module: Start the mise-supervised Homebrew Botlake, then the Hub lake when its checkout exists.
set -euo pipefail

supervisor=true
case "${1:-}" in
  -h|--help) echo 'Usage: boot/start-botlake.sh [--lake-only] (run by mise bootstrap; --lake-only skips the supervisor, for the botlake-hub login daemon)'; exit 0 ;;
  --lake-only) supervisor=false ;;
  '') ;;
  *) echo "Unexpected argument: $1" >&2; exit 2 ;;
esac

cd "$(dirname "$0")/.."
dots=$PWD
export PATH="/opt/homebrew/opt/botlake/bin:$HOME/.local/bin:/opt/homebrew/bin:$PATH"
botlake=/opt/homebrew/opt/botlake/bin/botlake

# An unreachable supervisor needs normal startup; keep its diagnostic visible.
if [ "$supervisor" = false ]; then
  :
elif status=$("$botlake" status); then
  botlake_pid=$(jq -er '.pid | numbers' <<<"$status")
  managed_pid=$(mise daemons status botlake-supervisor --json | jq -r '.pid')
  if [ "$botlake_pid" != "$managed_pid" ]; then
    printf 'WARN: Botlake PID %s is running outside mise; skipping managed supervisor startup. To hand over ownership when safe, run %s stop, then mise daemons start botlake-supervisor.\n' "$botlake_pid" "$botlake" >&2
  else
    mise daemons start botlake-supervisor
  fi
else
  mise daemons start botlake-supervisor
fi

hub="$HOME/dev/projects/hub"
if [ ! -d "$hub" ]; then
  printf 'No Hub checkout at %s; not starting its lake.\n' "$hub" >&2
  exit 0
fi
# A lake keeps the environment it starts with. Native hooks pass the bootstrap's profile
# (empty off dev) instead of exporting MISE_ENV; the baseline then resolves CT_HOST and CT_SLICE.
if [ -n "${BOTLAKE_PROFILE:-}" ]; then export MISE_ENV=$BOTLAKE_PROFILE; fi
. "$dots/config/env/base.sh"
exec "$botlake" lake start --workspace "$hub"
