# Verification

Documentation-only edits need the documentation checks. A request to change something in dots authorizes fixing, verifying, landing and rolling out that change on this machine unless the user says hold. Use the narrowest rollout step that delivers it. A request to inspect or advise authorizes no rollout. The user has given agents standing permission to converge a host: run `SETUP_REVIEW_UNATTENDED=1 mise run` (or `mise run update`) from the host's entry point, which saves the dotfile diff it would have shown to `${XDG_STATE_HOME:-$HOME/.local/state}/setup-review/` instead of prompting (see [Dotfile review](components.md#dotfile-review); the saved diffs are private). A converge that finds the setup lock busy exits 75; one refused by the supervisor gate exits 76 without applying: rerun attended or ask before setting `SETUP_REVIEW_ALLOW_SUPERVISOR=1` (see [Setup lock, supervisor gate and the converge timer](components.md#setup-lock-supervisor-gate-and-the-converge-timer)). Do not improvise other native mise applies. Other real-home applies, service operations, and host bootstrap require explicit user authorization.

## Documentation

```sh
qlock exec --lock /tmp/agent-cpu.lock -w 180 -- bun run fmt:check
```

Check local links and heading anchors, instruction symlinks, and protected files' byte equality.

## Oven

For Oven or root JavaScript workspace changes (including repository setup scripts and recorded changelog history):

```sh
qlock exec --lock /tmp/agent-cpu.lock -w 180 -- mise run build
```

This gate installs frozen dependencies, tests, typechecks, applies Oven fixes, and regenerates Oven documentation; review its diff. It also lints, formats-checks, typechecks, and tests root setup code, checks generated changelog synchronization, and runs the Claude mods checks below.

For `mise-reviewed` (review, lock, supervisor gate and `auto`), the focused tests use stub `mise` and `bl` commands and temporary repositories: `(cd oven && bun test tests/setup.test.ts tests/auto.test.ts)`. They do not cover the daemon under Pitchfork's cron and launchd environment, a real Pitchfork LaunchAgent, or a Botlake workspace accepting the report.

For focused setup verification, run `bun run check:setup`. `mise run setup:repo` prepares a checkout without applying workstation configuration; the default `mise run` remains host convergence.

## Claude mods

For anything under `mods/` or `tests/mods/`:

```sh
qlock exec --lock /tmp/agent-cpu.lock -w 180 -- bun run check:mods
claude plugin validate mods
claude plugin validate mods/statusline
```

`check:mods` lints and format-checks with Biome, typechecks `mods/` against the vendored engine declarations under its own `tsconfig.json`, typechecks the root, and runs the unit tests of the pure formatting. The Oven gate runs it too. `claude plugin validate` reads the manifest and module as the engine will; it also lists directory-submission gaps (README, license, icon), which a local marketplace ignores.

Not covered: the hooks against a live session (git, filesystem and Botlake lookups, redraw triggers) and how the line paints in a terminal. Use `/reload-plugins` in a session and look at the line. After a Claude Code update, see [Types](../mods/README.md#types) for refreshing the declarations.

## Neovim

For `config/nvim/lua/codethread/config/options.lua`, its filetype rules, or `tests/nvim/`:

```sh
mise run --skip-tools test:nvim-smoke
```

`--skip-tools` avoids unrelated tool installs. Requires `nvim`, `curl`, `shasum`, and GitHub access for the commit-pinned, digest-checked `mini.test` download. Disposable HOME/XDG/temp/log state and clean child Neovim isolate the selected options module. Coverage: module loading and Bun-shebang TypeScript detection; Lazy, plugins, full startup, and UI remain untested.

For every changed Lua file, substitute its absolute path:

```sh
file="$(pwd)/config/nvim/lua/path/to/changed.lua"
nvim --clean --headless -l /dev/stdin "$file" <<'EOF'
local _, err = loadfile(arg[1])
if err then io.stderr:write(err .. '\n'); os.exit(1) end
EOF
```

## Shell environment and workers

For shared environment changes:

```sh
for shell in sh bash zsh; do
  "$shell" -n config/env/base.sh
  "$shell" -n config/env/interactive.sh
done
```

No committed fixture covers profile/override inheritance or login/child startup. Git maintenance, backup, and sync workers can use temporary repositories and local bare remotes; fixed paths, live sockets, and network calls need separate isolation. Git maintenance and notes backup hardcode `/usr/bin/git`; an unaccepted Apple tools license blocks those fixtures.

## Tmux and TUI configuration

Tmux parsing requires a server. Use a private socket and noninteractive child:

```sh
(
  set -e
  state="$(mktemp -d "${TMPDIR:-/tmp}/dots-tmux.XXXXXX")"
  trap 'tmux -S "$state/tmux.sock" kill-server 2>/dev/null || true; rm -rf "$state"' EXIT
  mkdir -p "$state/home"
  HOME="$state/home" tmux -S "$state/tmux.sock" -f /dev/null new-session -d 'sleep 300'
  HOME="$state/home" tmux -S "$state/tmux.sock" source-file -n "$(pwd)/config/tmux/tmux.conf"
)
```

Layouts, plugins, terminal capabilities, and key interaction need a user session.

## Native links and settings

Inspect changed destinations or edit IDs (Codex shown). Read template functions before rendering: they may execute.

```sh
mise dot diff "$HOME/.config/codex/config.toml/shared"
mise dot status --json "$HOME/.config/codex/config.toml/shared"
```

For Oven entrypoint links, the existing fixture applies explicit command targets into a temporary home and tests dependency loading and CLI contracts:

```sh
(cd oven && bun test tests/native-links.test.ts)
```

Temporary-home group and structured-merge fixtures are feasible; neither has a committed broad suite.

## Provisioning and schedulers

For shared provisioning changes—packages/tools, host resources, repositories, or phase ordering—inspect every profile. If confined to one overlay, run only its profile:

```sh
for profile in dev personal work; do
  mise -E "$profile" tasks validate --errors-only
  mise -E "$profile" bootstrap packages apply --dry-run
  mise -E "$profile" bootstrap --dry-run
  mise -E "$profile" bootstrap status
done
```

For scheduler-only changes, select each affected `profile` and run:

```sh
mise -E "$profile" tasks validate --errors-only
mise -E "$profile" bootstrap --dry-run
mise -E "$profile" bootstrap status
```

Launchd environments, retries, schedules, and login persistence lack isolated integration coverage.

## Agent assets and external handoffs

Executable hooks use their owning tests; Oven hooks require the Oven gate. The focused Botlake startup tests exercise supervisor ownership and profile routing without contacting the real supervisor. Check profile plans and, for an authorized dev deployment, follow the [Botlake dashboard cutover](botlake.md#dev-dashboard-cutover-without-a-supervisor-restart) and verify the running workspace. No repeatable integration fixture covers vendor installers, authentication, remote repositories, notifications, or LaunchAgent startup.

## Themes and desktop integration

For theme worker logic:

```sh
(cd oven && bun test tests/theme.test.ts)
```

Kitty/Rex/Neovim visuals, desktop appearance, and live forwarding require a user session.

## Bootstrap gaps

Native dry-run prints hooks without executing them. `boot/boot.sh`, `boot/setup.sh`, and vendor integrations lack complete dry-run fixtures. `tests/setup/setup-provision.test.ts` covers only the setup hook's order against stub commands: Hub's `provision` runs first with the host identity, and its failure stops setup; it does not clone.

Real bootstrap installs/builds external projects, loads services, can push backups, restarts desktop processes, starts Botlake, and may change Tailscale serving.

Use a user-approved disposable Mac/VM for cold installation, privileged/PAM convergence, service loading, and reboot persistence. Homebrew/package availability and macOS integration need a real Mac; Touch ID, TCC, clipboard, and interactive desktop/session behavior need user verification.
