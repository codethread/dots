# Botlake operations

Homebrew owns `botlake` and `bl` through `codethread/botlake/botlake`. Mise/Pitchfork owns the single `botlake-supervisor` daemon and its login startup. **Do not enable the Homebrew service** alongside it.

Bootstrap's `pre-repos` hook runs Homebrew's own tap/install commands before preparing repository dependencies and registering daemons. This is the sole package installer: mise 2026.10.4's native package resolver misroutes the formula's cross-tap Bun dependency. `HOMEBREW_NO_INSTALL_UPGRADE=1` keeps upgrades explicit. Botlake therefore does not appear in native mise package status/upgrade; do not prune Homebrew packages through mise.

The supervisor, readiness check, lake startup hook, and dev/work UI use `/opt/homebrew/opt/botlake/bin`, not development-checkout binaries. Homebrew builds the tagged formula release, not the working source tree. Bootstrap still installs frozen dependencies in the Botlake source checkout for Paseo's plugins and the work dashboard's lake. Dots clones only `~/dev/projects/hub`; Hub's `provision`, run first by the post-repos hook, clones the Botlake, Botlake UI and other source checkouts Hub maps to this host. Do not use the source checkout's `mise run install` to update the workstation CLI.

Core and extensions remain pinned in each lake's Bun workspace. A Homebrew CLI upgrade does not upgrade those packages.

## Inspect and start

Run mise commands from the durable dots checkout:

```sh
cd ~/dev/dots
mise daemons status botlake-supervisor
botlake status
botlake lake list
type -a botlake bl
```

`botlake` resolves through Homebrew. On a host with a route file, the [native routing guide](botlake-routing.md) describes the intentional `bl` shim, which delegates to Homebrew; without one, `bl` is Homebrew's. Remove old `~/.local/bin` binaries or mise shims that shadow these commands. Daemons use the stable Homebrew opt path explicitly, so upgrading the formula does not require changing their declaration.

```sh
cd ~/dev/dots
./boot/start-botlake.sh
```

The hook starts the managed supervisor unless an external supervisor already owns the socket, then starts `~/dev/projects/hub` on every profile when that checkout exists. The lake keeps the environment it starts with: `MISE_ENV` comes from the bootstrap's profile when the hook passes one (`BOTLAKE_PROFILE`, empty off dev), otherwise from the caller, and the [login baseline](../config/env/base.sh) resolves `CT_HOST` and `CT_SLICE`, which Hub uses to pick this host's projects. Starting an active lake leaves it and its environment alone. At login, the one-shot `botlake-hub` daemon runs `boot/start-botlake.sh --lake-only` after the supervisor, so a thin host's repository sync does not wait for the first `bl` call. The dev dashboard independently starts and selects Hub; the work dashboard still starts and selects `~/dev/projects/botlake` for Tasks. Personal has no dashboard. Dots does not set `BOTLAKE_UI_MR_WORKSPACE`; preserve independent overrides. Before a future work UI upgrade, verify its Botlake Tasks lake remains available and explicitly configure a work-owned MR/seat lake if the old UI checkout lake is retiring. Do not point work at the dev Hub as a fallback.

## Dev-only dialogue capture cutover

The shared Botlake pins for Codex, Claude and Pi do not opt a machine in. Do this only on the authorized dev Mac, after verifying the installed `plugins-v0.5.0` release and that the installed Agents release no longer writes dialogue. Keep the Claude `harness@agents` plugin enabled for window titles only.

In the dev Mac's local Codex config (`$CODEX_HOME/config.toml`, normally `~/.config/codex/config.toml`), remove any `[plugins."harness@agents"]` and `[plugins."codex-harness@agents"]` sections. The [shared merge](components.md#deployment-targets) no longer owns either section and preserves target-only keys, so applying it alone does not remove installed entries. Keep the Agents marketplace and its other plugins.

To opt in, create an empty regular, non-symlink file at `${XDG_STATE_HOME:-$HOME/.local/state}/botlake/dialogue.enabled`. Use the same absolute, user-owned state directory the harnesses use; do not deploy or sync the marker. In fresh Codex, Claude and Pi sessions, submit a synthetic prompt and confirm that each is recorded once by Botlake Identity.

To stop capture, remove the marker. There is no legacy fallback. Do not migrate or reimport legacy capture logs or native session logs; leave native session logs untouched. No Botlake supervisor restart is needed for this cutover.

## Dev dashboard cutover without a supervisor restart

Use this procedure only on the authorized dev host. Start from the durable `~/dev/dots` checkout with the new declaration, a built UI version that defaults MR and seats to its selected workspace, and a running **mise-owned** supervisor and UI already registered under the `dev` profile. This is not a profile switch. Have the approved Hub checkout and any migrated data in place, with the expected extensions. Check the UI's managed environment: if `BOTLAKE_UI_MR_WORKSPACE` still names a retiring lake, update or remove that override at its source before the cutover. Leave intentional independent owners alone. Preserve the previous UI declaration, build and environment for rollback.

```bash
set -euo pipefail
cd "$HOME/dev/dots"
botlake=/opt/homebrew/opt/botlake/bin/botlake
hub="$HOME/dev/projects/hub"

(cd "$hub" && bun install --frozen-lockfile --filter @hub/botlake --production --ignore-scripts)
managed_pid=$(mise -E dev daemons status botlake-supervisor --json | jq -er '.pid | numbers')
before=$("$botlake" status | jq -er '.pid | numbers')
test "$before" = "$managed_pid"
MISE_ENV=dev "$botlake" lake start --workspace "$hub"
"$botlake" lake info --workspace "$hub"
```

Check the Hub snapshot before replacing the UI. Starting an already active lake does not replace its captured environment; if Hub wasn't started with `MISE_ENV=dev`, arrange a separate authorized Hub-only stop and dev start. The next two commands stop only the UI, then register **all** daemons in the dev dots project and start only the UI and any unmet dependencies. Use the durable checkout and preinstalled mise tools. Do not use `mise daemons restart botlake-ui`: Pitchfork restart also restarts its dependencies, including the Botlake supervisor.

```bash
mise -E dev daemons stop botlake-ui
mise -E dev daemons start botlake-ui
test "$("$botlake" status | jq -er '.pid | numbers')" = "$before"
curl -fsS http://127.0.0.1:4174/api/health |
  jq -e --arg workspace "$hub" '.ok == true and .workspace == $workspace'
```

If verification fails, restore the previous UI build, environment and declaration, then use the same UI-only stop/start procedure. On success, verify the MR/seat owner separately; `/api/health` only reports the selected Tasks workspace. Retire an active dots lake only after its remaining callers, work and archives have been accounted for: `"$botlake" lake stop --workspace "$HOME/dev/dots"`. Leave its database and sidecars in place.

## Upgrade and restart

**A supervisor restart terminates all its managed processes, including agents, and clears its active lakes.** Arrange a quiet window and run the upgrade from a terminal outside Botlake's managed agents.

For lake configuration changes, `botlake lake restart --workspace /absolute/workspace` reloads a lake without replacing the supervisor. With both the CLI and supervisor on v0.5.0 or later, it keeps the lake's launch environment. Use `--replace-env` only when you want to replace that environment with the caller's entire environment.

Direct `botlake` stop and restart commands check the serving home reported by `botlake status` against the selected `BL_HOME` (default `~/.botlake`). For an older supervisor that doesn't report its home, an operator who verifies the target independently can pass `--allow-default-home`; this cannot override a reported mismatch. The managed Pitchfork restart below doesn't need that flag.

For an authorized dev CLI upgrade, use this Bash recipe in one shell. Record the active lakes for inspection, not automatic replay:

```bash
set -euo pipefail
cd ~/dev/dots
botlake=/opt/homebrew/opt/botlake/bin/botlake
lakes="$("$botlake" lake list)"
printf '%s\n' "$lakes" | jq -r '.[].path'
brew upgrade codethread/botlake/botlake
mise -E dev daemons restart botlake-supervisor botlake-ui
MISE_ENV=dev "$botlake" lake start --workspace "$HOME/dev/projects/hub"
"$botlake" --version
"${botlake%/*}/bl" --version
"$botlake" status
```

Verify that both `cli_version` values and the running `botlakeVersion` match the intended release. Check `botlake lake list` for the expected active lakes.

For a restart without an upgrade, omit the `brew upgrade` line. On work, use `mise -E work daemons restart botlake-supervisor botlake-ui`; on personal, restart only `botlake-supervisor`. On either, then run `./boot/start-botlake.sh --lake-only` to start Hub. This does not restore terminated agent sessions or other processes. Start any intentionally active isolated lake separately only after verifying its current owner and configuration. Do not replay the saved list: it may contain retired personal lakes.

On dev/work, restart both daemons in the **same invocation** as above. Pitchfork's `restart` also restarts dependencies: restarting `botlake-ui` separately after restoring lakes would replace the supervisor again and clear those lakes. Check the UI without another restart:

```sh
curl --fail http://127.0.0.1:4174/api/health
```

Use `mise daemons logs botlake-supervisor` (or `botlake-ui`) for service diagnostics. `brew services restart` is not the restart command for this setup.
