# Route sessions to Hub

On every host with a route file, `cl`, `co`, and `piw` select Hub for native sessions in registered projects. Bootstrap writes the file on every profile. The login environment puts `config/botlake/bin` on `PATH` when a route file exists, so `bl` does the same, delegating to `/opt/homebrew/opt/botlake/bin/bl` without changing directories. Nothing sets a machine-wide `BL_WORKSPACE` or starts a lake. See [Botlake operations](botlake.md) for lifecycle commands.

## Select a lake

An explicit `BL_WORKSPACE` is left to Botlake. For `bl`, a prefixed `--workspace` or `--git-common-dir` also bypasses this routing; a prefixed `--cwd` selects the directory to inspect. Operation arguments remain untouched. `co` inspects Codex's `-C`/`--cd` directory if given, while `cl` and `piw` route from their current directory. Claude administrative subcommands passed through by `cl` are not routed.

Without an override, a Git common root containing `.botlake/package.json` keeps its own lake. Otherwise, an exact match in the route file selects `$HOME/dev/projects/hub`. The route file is `$HOME/.local/state/botlake/hub-projects`; when it is absent, the reader falls back to the pre-converge `${XDG_CONFIG_HOME:-$HOME/.config}/botlake/hub-projects`, so a host that pulled this change but has not converged keeps routing as before. The common root is the physical main checkout, not a linked worktree or a project subdirectory. Unlisted roots, unsupported Git layouts, and non-Git directories keep normal vendor behavior. With neither file, routing is a no-op. Direct launchers find the selector in `$DOTFILES`, defaulting to `$HOME/dev/dots` when unset or empty.

To run a raw vendor command with routing but without a launcher’s shortcuts, use a subshell. For example, to launch stock Pi:

```sh
(
  . "${DOTFILES:-$HOME/dev/dots}/config/botlake/workspace.sh" || exit
  botlake_route_workspace . || exit
  exec "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/bin/pi"
)
```

Use `exec claude`, `exec codex`, or `exec pi-bolt` for those raw entrypoints instead. The explicit stock Pi path avoids `~/.local/bin/pi`, which points to Pi-Bolt. If passing `codex --cd DIR`, also pass the same `DIR` to `botlake_route_workspace`. Raw commands run normally without the subshell; use a per-command `BL_WORKSPACE=/absolute/lake …` to choose an explicit lake. To bypass the shell `bl` shim entirely, invoke its Homebrew binary by absolute path.

## Regenerate the host-local list

Bootstrap regenerates the list on every profile. To do it by hand, run this from the durable dots checkout in a login shell:

```sh
./boot/update-botlake-routes.sh
# To replace the saved set of local opt-ins, pass every desired checkout:
./boot/update-botlake-routes.sh "$HOME/path/to/checkout" '/absolute/other checkout'
```

The command takes this host's projects from Hub's published list (`bun ~/dev/projects/hub/packages/recipes/src/projects-cli.ts`), which resolves the host from `CT_HOST` and `CT_SLICE`, or `MISE_ENV`. If that command fails, nothing is written. It reports and skips absent mapped checkouts. Explicit extras must exist; all included paths must name main Git checkout roots, not linked worktrees or subdirectories. It expands a literal `~/` against `HOME` and never scans sibling repositories.

`$HOME/.local/state/botlake/hub-projects` is the sorted allowlist of physical roots; it depends only on `HOME`, so cold boot, login and launchd agree. `${XDG_CONFIG_HOME:-$HOME/.config}/botlake/hub-projects.extra` is the private local opt-in set. Bootstrap and a manual run without arguments reuse any saved extras. Once every host has converged, the old `${XDG_CONFIG_HOME:-$HOME/.config}/botlake/hub-projects` is unused and can be removed. To clear all extras, move `hub-projects.extra` aside and regenerate; put it back if regeneration fails.

For rollback, before regenerating save any existing `hub-projects` and `hub-projects.extra` with `cp -p` into a private backup directory beside each. Note which files were absent. A validation error leaves both files unchanged. The command replaces each file atomically with mode `0600`, publishing `hub-projects` last, and makes no automatic backups. To roll back, restore `hub-projects.extra` first and then `hub-projects` by moving the saved files back over their originals; remove only the corresponding file if it was absent. If interrupted between the two replacements, either restore both files or rerun without arguments to rebuild routes from the saved extras. None of these actions changes a lake or stops a service.

## Verify and refresh launchers

Start a new login shell. In a mapped project and in a linked worktree, check `command -v bl` and `bl --dry-run help | jq '{workspace, cwd}'`. The workspace should be Hub while cwd remains the directory of the invocation. Confirm an isolated checkout or an explicit `--workspace` still selects its own lake. Filter the dry-run output as shown: the full request includes the invocation environment.

An already-running Paseo daemon can retain its old `PATH`: `cl`, `co`, and `piw` route individual launches once updated, but the Paseo server identity lookup needs the new baseline `PATH` to discover the `bl` shim. Refresh the daemon only at the authorized cutover. The idle-mail watcher does its own native workspace discovery and does not use the shim; this setup does not reroute it.
