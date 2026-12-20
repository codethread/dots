# Component ownership

## Machine roles

Dots converges an Apple Silicon Mac from a durable checkout: registered jobs embed its path. Linux is a configuration/command portability target, not a full-bootstrap target.

[Profile selection](../config/env/base.sh) preserves explicit `MISE_ENV`; otherwise work identity selects `work`, `codethread` selects `personal`, and other accounts select `dev`.

- **Personal:** daily-use laptop without development services.
- **Dev:** public-project development host; SSH policy permits only `ct`, but Remote Login remains manual.
- **Work:** shared setup only. Dots ships nothing for the work realm: the work layer owns the work dashboard daemon. Dots no longer calls the private work repository: that layers over Dots, runs Dots' `mise run` first and converges itself. It owns the work Claude config dir (`~/.claude`) and `glab`, which a fresh Mac installs by hand before cloning it. Mixed personal/work files stay in dots; wholly work-specific files, overlays, tools, and services belong to it.

Dots publishes three paths on every host for a layer above it to link, and keeps them stable:

- `~/.config/claude/CLAUDE.md`, the rendered global instructions.
- The [`claude/`](../claude) directory of the checkout, the source of the per-file Claude links.
- The [`home/.agents/skills/`](../home/.agents/skills) directory of the checkout, the source of the skill links.

Dots exposes the [`claude-settings`](../home/.local/bin/claude-settings), [`mise-reviewed`](../oven/bin/mise-reviewed.ts) and [`account-guard`](#account-guard) commands for such a layer. Where it needs to drop in config, Dots' includes are skipped when the file is absent (`config/git/config`, `config/zsh/.zshrc`).

## Convergence and deployment

Mise owns declarative state; [setup](../boot/setup.sh) prepares dependencies that native resources cannot. The root [`mise.toml`](../mise.toml) keeps tasks, shared settings, and bootstrap hooks. The checkout discovers [packages](../.mise/conf.d/packages.toml), [repositories](../.mise/conf.d/repos.toml), [dotfiles](../.mise/conf.d/dotfiles.toml), and [macOS preferences and LaunchAgents](../.mise/conf.d/macos.toml) in [`.mise/conf.d/`](../.mise/conf.d/), alongside links that expose tools before global links exist.

The [Paseo daemon](../.mise/conf.d/paseo.dev.toml) loads only on `dev`. Dev's personal services (the Botlake dashboard, cc-notify, the notes backup, git maintenance, the Rako reader, Tailscale serve and Rako Rooms) belong to Hub: on dev, Hub registers itself as the converge entry point, and its `mise run` converges Dots first, then those services. See `docs/hosts.md` in Hub. Every profile [clones Hub](../.mise/conf.d/repos.toml) and no other project; [setup](../boot/setup.sh) first runs Hub's `provision` (`bun --no-install ~/dev/projects/hub/packages/scripts/src/provision.ts`, with the host's `CT_HOST` and `CT_SLICE`), which clones the projects Hub's `projects.json` maps to this host that are missing and leaves existing checkouts alone. Setup then installs Hub's locked runtime dependencies, generates [Botlake routes](botlake-routing.md) from Hub's project list, and starts the Hub lake at converge and at login.

Preserve the dependency order: on `dev`, bootstrap requires a connected Tailscale client at `/usr/local/bin/tailscale` before installing Ruby or Homebrew packages. Install and connect Tailscale before bootstrapping `dev`; `personal` and `work` do not require it. Check PAM safety before packages, install the remaining tools before repositories, and finish repository builds, links, and daemon registration before dotfiles and LaunchAgents. The post-repos hook runs before the dotfiles phase, so Hub's `provision` has cloned the `agents` checkout that Dots' agent config points into before any dotfile is applied. A failed clone stops setup. Dots' own repositories phase does not update provisioned checkouts (`mise run update` pulls only Dots' remaining entries). Moving preparation to the final bootstrap task is too late. Failed phases leave earlier changes applied.

### Dotfile review

After installing locked workspace dependencies, `mise run`, `mise run update` and `mise run link` show the native `mise dot diff` for their targets. Treat the output as private: templates can run commands and the diff can include local settings. If anything differs, [`mise-reviewed`](../oven/bin/mise-reviewed.ts) asks once before starting bootstrap or applying links. Pressing Enter declines. Neither `--yes` nor CI bypasses review. Without a terminal, changes stop the run without printing the patch.

Full setup checks the dots diff again just before the dotfiles phase. If a diff changed since review, rerun to see the new diff. `link` checks only its listed dots targets.

Any mise project can use the same review through [`mise-reviewed`](../oven/bin/mise-reviewed.ts), which acts on the project in the current directory and names it after that directory. `mise-reviewed bootstrap [--update] [--skip-dirty]` previews `mise dot diff`, asks once if it differs, then runs `mise bootstrap --yes` with `SETUP_REVIEW` set to the sha256 of the preview. `mise-reviewed link TARGET...` previews those targets, asks once, checks again and runs `mise dot apply --yes`. `mise-reviewed check` fails unless the current preview still matches `SETUP_REVIEW`; a project's `pre-dotfiles` hook calls it. Dots' own tasks and `pre-dotfiles` hook call it by checkout path (`bun oven/bin/mise-reviewed.ts`), because the hook runs before the links that put it on `PATH` exist.

Unattended convergence: the user has given agents standing permission to converge a host. From the host's entry point run `SETUP_REVIEW_UNATTENDED=1 mise run` (or `SETUP_REVIEW_UNATTENDED=1 mise run update`). With exactly that value, `mise-reviewed bootstrap` and `link` do not prompt for a non-empty diff: they save the review they would have shown to `${XDG_STATE_HOME:-$HOME/.local/state}/setup-review/<project>-<UTC timestamp>.diff` (file `0600`, directory `0700`), print one line naming the file, and continue as an approved run, with the same digest guarding the later `check`. The variable is inherited, so nested converges (a layer's `mise run` running Dots' first) behave the same. An empty diff saves nothing. Unset, nothing changes: without a terminal a non-empty diff still stops the run, and neither `CI` nor `--yes` bypasses review. Saved diffs are as private as the printed one; do not paste them into tasks, mail or external services.

### Setup lock, supervisor gate and the converge timer

One converge runs at a time per host. `mise-reviewed lock -- CMD...` takes a non-blocking `flock` on `${XDG_STATE_HOME:-$HOME/.local/state}/setup-review/lock`, runs CMD with `SETUP_REVIEW_LOCK_HELD=1` and returns its status. Busy exits 75 with one line naming the holder; that is not a failure. A process that sees `SETUP_REVIEW_LOCK_HELD=1` runs without locking again, so nested converges pass. Dots' `mise run` and `mise run update` run under it (after the `install` dependency), and `mise-reviewed bootstrap` takes it itself unless the mark is set. A layer above Dots wraps its own converge the same way, so its nested Dots converge shares one lock.

Never the supervisor: rewriting the LaunchAgent that runs Pitchfork (`dev.mise.pitchfork`) boots it out, which stops every Pitchfork daemon, the Botlake supervisor and its agents included. With `SETUP_REVIEW_UNATTENDED=1`, `mise-reviewed bootstrap` asks `mise bootstrap macos launchd-agents status --json` first. Mise rewrites and reloads every agent it does not report `loaded` (the installed plist differs from the one it would write, is missing, or is not loaded), so any other state for that agent, or a status mise cannot give, exits 76 without applying and says to rerun attended or with `SETUP_REVIEW_ALLOW_SUPERVISOR=1`. An undeclared agent, or a host without launchd, passes.

The `setup-auto` daemon (every profile; one-shot, every ten minutes and at boot) sources the login baseline and runs `mise-reviewed auto`, one tick:

- When `${XDG_STATE_HOME:-$HOME/.local/state}/setup-review/inhibit` exists, the tick does nothing but print one line with the file's first line as the reason: no converge, no reconcile, and not a failure. It is checked before the lock and again once the lock is held. An operator writes it before work a tick must not converge over half done, such as renaming an entry, and removes it to resume.
- The tick takes the lock, then reads the registration: the entry point is Dots, unless `${XDG_CONFIG_HOME:-$HOME/.config}/setup-review/entry.json` registers another: `{"entry": DIR, "watch": [DIR...], "report": WORKSPACE, "repo": KEY}`, every field optional (`watch` defaults to none, `report` to `hub`, `repo` to the entry's directory name). Reading it only under the lock means a tick never acts on a registration that a lock holder is replacing. Dots names no upper layer; this file is the only way another checkout becomes the entry.
- Under the lock, it skips when the entry's main checkout is dirty (untracked files included) or not on its default branch (`origin/HEAD`, else `main`). Otherwise it reads the `HEAD` of the entry and each watched checkout; when they equal the entry's receipt nothing runs. When they differ it runs `SETUP_REVIEW_UNATTENDED=1 mise run` in the entry, with both streams in a private log, and writes those revisions as the receipt only on exit 0. A `HEAD` that moves during the run therefore runs again next tick.
- Busy and the supervisor gate are neither failures nor receipts. After the second consecutive failure it reports once, as `bl --workspace REPORT work create` (purpose implementation, origin unplanned, repository key the registered `repo`), titled with the host and entry, with only the exit status and log path in the description. If the workspace refuses, the report stays pending and is retried on later ticks, skipped ones included. A success clears the count.
- Then, every tick that is not inhibited, it runs Hub's `packages/scripts/src/reconcile.ts` with `bun --no-install` when `~/dev/projects/hub` has it; its absence or failure never fails the tick.

State lives in `${XDG_STATE_HOME:-$HOME/.local/state}/setup-review/auto/`: per entry, one state file (receipt, failure count, pending report) and a log per run, keeping the newest 50. Logs are as private as saved diffs. `auto` imports only what `mise-reviewed` already did, because it runs before anything is installed for a new commit. A converge registers the daemon (`mise daemons register` in setup), so a host starts ticking after its next hand-run converge.

This is not a transaction. The diff covers what mise renders, not every operation inside a group, other bootstrap phases or later changes to the files. Earlier phases stay applied on failure. Direct `mise bootstrap`, `mise dot apply` and cold installation keep their native behavior.

### Deployment targets

The [`dots-home` group](../.mise/conf.d/dotfiles.toml) shares its target with any layer above Dots. Keep their group IDs distinct: mise tracks links by group and target, so reusing an ID can remove the other checkout's links.

`dots-home` includes untracked filesystem entries; Git-manifest groups deploy only indexed files. Stage additions before previewing them. Linked-file edits are immediate; additions and renames need another apply. Ordinary wildcard commands do not reconcile removals: retire the old target with an authorized `mise dot unapply ~/.local/bin/<old-command>` while its declaration and source still exist.

Codex skips a symlinked `SKILL.md`, so the [`agents-skills` group](../.mise/conf.d/dotfiles.toml) copies all of `home/.agents/skills`, including untracked files, into `~/.agents/skills`. `dots-home` excludes that tree. Host-local skills stay beside the copies, and the Claude skill directories remain links.

Use `mise run link` to add new skills and refresh installed copies. Applying a changed copy overwrites edits made to the installed file.

A plain apply keeps installed files that were removed or renamed in the source. Remove them by name, or use `mise dot apply --prune`. Pruning accepts no target and applies every declaration, so read its `--dry-run` output first.

Keep destination directories real so application-owned credentials, sessions, and metadata survive deployment.

[Global agent instructions](../templates/agents/README.md) share a Markdown base rendered by mise. `mise run link` applies the Claude and Pi global files and Codex's `developer_instructions` alongside symlinks; Pi keeps its session-dependent Nunjucks rules in place.

Settings have deliberately different ownership:

- Claude renders [one base](../templates/claude-settings.base.json) through the [`claude-settings`](../home/.local/bin/claude-settings) command (`claude-settings --config-dir DIR [--overlay FILE]` prints the JSON; it finds the base from its own real location and exits non-zero on a missing base, or on an explicit overlay that is not exactly one JSON object: empty, `null`, `false`, an array, two documents or malformed) into one whole owned file on every profile, [personal](../templates/claude-settings-personal.json.tera) `~/.config/claude/settings.json`, whose template calls it by checkout path with the [account guard](#account-guard)'s personal overlay. Dots no longer declares `~/.claude/settings.json`: the work layer renders it with `claude-settings --overlay`, whose overlay overrides ordinary keys while permission lists are unioned (overlays can add permissions, not revoke base permissions; overlays that are not one JSON object fail). Off `work`, the [baseline environment](../config/env/base.sh) sets `CLAUDE_CONFIG_DIR` to `~/.config/claude`, so launchers that bypass `cl`, such as Paseo, share it and `~/.claude` is unused. Each config dir Dots declares receives the `claude/` files, skills, and `CLAUDE.md`.
- [Codex](../templates/codex-config.toml) merges owned keys, preserves target-only keys, and replaces arrays. Removing a source key does not delete the target key. A separate `instructions` merge owns only `developer_instructions`, rendered from the [Codex instruction template](../templates/agents/codex.toml.tera), so either edit can be applied without the other.
- [Paseo](paseo.md#config-ownership) merges selected settings on `dev`; authentication, features, and terminal and agent profiles stay in the local file.

[Claude mods](../mods/README.md) are plugins of the folder marketplace `dots`, enabled by the same base settings and read in place from `~/dev/dots/mods`: edit, then `/reload-plugins`. The marketplace path is fixed to that checkout, as the `agents` marketplace's is to its own. They run in the engine's sandbox, so they are not Oven commands.

## Account guard

[`account-guard --policy FILE`](../oven/bin/account-guard.ts) is one evaluator for agent tool calls, so the rules follow the account rather than a repository. It reads a PreToolUse event `{cwd, tool_name, tool_input}` on stdin, exits 0 to allow and exits 2 to deny with the reason and the policy's `message` on stderr. The policy is one JSON object owned by the layer that wires the guard, with optional `denyTouch`, `denyEdit`, `allow` and `message`; `~` and `$HOME` are expanded.

It promises:

- `denyTouch`: no path, glob, working directory or command token in the tool input may resolve under a listed root, and the session's cwd may not be under one. File contents and edit text are not scanned.
- `denyEdit`: `Edit`, `Write`, `NotebookEdit`, Pi's `edit` and `write`, and patch add, update, delete and move headers may not change a file whose physical path, or that of its nearest existing parent, is under a listed root. That covers personal files linked into the home directory.
- `allow` exempts a subtree from both rules, per target; `ACCOUNT_GUARD_ALLOW`, when set, is one more. A missing or malformed policy or event denies.

It does not promise: writes made through a shell (redirects, `sed -i`, scripts), links followed by `denyTouch` (it judges the path as spelled), or context a harness loads before its first tool call. Same-user hooks stop accidents; they are not tamper-proof.

Dots wires it for the personal account:

- [Personal policy](../config/account-guard/personal.json), deployed to `~/.config/account-guard/personal.json`: `denyTouch` the work tree `~/pb`, `allow` the one directory there that [`pi-provider`](../pi/agent/extensions/pi-provider/settings.json) already routes to the personal provider. Inert on hosts with no work tree.
- Claude: the personal template renders the base with the [personal overlay](../templates/claude-settings-personal-overlay.json), whose one `PreToolUse` hook runs the guard on that policy for `Read|Edit|Write|NotebookEdit|Grep|Glob|Bash`. The shared base stays neutral; the work layer adds its own hook and `~/.config/account-guard/work.json`.
- Pi: the agents repository's `account-guard` extension reads `~/.pi/agent/extensions/account-guard/settings.json`, rendered from [a template](../templates/pi-account-guard-settings.json.tera). On a work-realm host (`CT_USER=work` in the render environment) `openai` uses the work policy and `openai-codex` the personal one, and other providers follow cwd, work under `~/pb` and personal elsewhere. Anywhere else, including with `CT_USER` unset, it names no work policy, which only the work layer deploys and whose absence would deny every call that selected it: `openai-codex` and every other provider use the personal policy.
- `cl` refuses to start a session on the personal config dir with a cwd under `~/pb`, unless `--mine` asks for it there; then it exports `ACCOUNT_GUARD_ALLOW` as that cwd, so the guard allows that subtree only, for the session and its children. A nested `cl` without `--mine` whose cwd is inside an inherited `ACCOUNT_GUARD_ALLOW` starts and keeps that value; outside it, it is refused. Passthrough subcommands are not checked.

## Runtime owners

Use [Oven](../oven/AGENTS.md) for dependencies, async behavior, shared logic, or tests; keep self-contained shell composition in [local helpers](../home/.local/bin/AGENTS.md).

Vendor installers own Claude, Codex, Pi, and Pi-Bolt through [mise-llm](../home/.local/bin/mise-llm). External repositories own their builds and behavior; dots owns preparation, linking, and scheduling. Preserve the pinned Todoist fork's API contract.

Pitchfork owns daemon supervision; launchd starts its single durable supervisor. Separate LaunchAgents are reserved for macOS scheduling/lifecycle requirements, not duplicate daemon ownership. Their environments cannot depend on interactive shell activation.

[Rako provisioning](../.mise/conf.d/rako.dev.toml) declares `~/sync/rako` on `personal` and `dev` only; Hub's `provision` clones `~/dev/projects/rako-dev` on the same hosts (dev and laptop). Dots leaves any `~/dev/projects/rako` checkout alone. `rako-dev` has no watcher on any profile.

- **Personal is the only writer.** Point the GUI at the program file in `~/sync/rako` and edit it only on personal. [Syncengine](../.mise/conf.d/macos.toml) commits changes across the backup clone and pushes to `origin` without pulling first. If a push is rejected, check `~/.local/state/com.codethread.syncengine/rako.log` and reconcile manually with that watcher paused.
- **Dev is a reader.** The Rako reader LaunchAgent, declared in Hub's `mise.dev.toml`, runs at load and at minute 0 and 30, even when no terminal is open and no files have changed. It fetches and fast-forwards only a clean, standalone checkout on `main` tracking `origin/main` at the declared SSH URL. It never commits, pushes, resets, or rebases; it leaves dirty, ahead, and diverged checkouts alone. See `~/.local/state/com.codethread.syncengine/rako-reader.log` for skips and failures. GitHub SSH access must work without prompts in the launchd session.
- **Work or no profile:** neither watches nor refreshes the backup clone. When switching away from `dev` on an existing machine, remove the installed reader with `mise bootstrap services remove syncengine-rako-read`; profile selection alone does not unload it. Reapply LaunchAgents for the new profile to update the shared watcher. When migrating an existing dev host, stop the old syncengine writer before enabling the reader.

Use ordinary bootstrap to provision without updating existing backup clones. Do not use `mise bootstrap --update` or `mise bootstrap repos update` on the backup: those are manual repository updates, not the guarded reader.

On `dev`, Hub's converge also builds and restarts the Rako Rooms daemons defined by `rako-dev`. To run just this step, use `mise -E dev run rako:deploy` from Hub. Tailscale must be running: the deployment serves HTTPS on tailnet port 4187 via the loopback backend on port 4188. The primary serves the LAN on port 4187 and is the only server that runs Auto and records events. Stop any old tmux-hosted Rooms servers before deploying.

Homebrew owns the Botlake CLI binaries; the `botlake-supervisor` mise daemon uses their stable opt path. Do not also enable its Homebrew service. Source checkouts do not install global CLIs during bootstrap; each lake retains its own Core and extensions. See [Botlake operations](botlake.md) for upgrades, restart impact, and lake recovery.

Login shells rebuild the [baseline environment](../config/env/base.sh); non-login children preserve the active project environment. Tmux imports that baseline through `config/env/emit.sh --tmux`, not interactive startup. The `botlake-supervisor`, `paseo`, `codex-usage` and `setup-auto` daemons source it directly, so lakes, agents, usage refreshes and timed converges inherit it. See [Paseo operations](paseo.md) for handover and restarts.

[Theme](../oven/bin/theme.ts) applies locally before forwarding explicit mode/family to a selected host; the receiver never forwards. Failures retain local changes, so retry an explicit mode, not `toggle`. Rex is never auto-started and shares no sessions with tmux. Rex palettes follow customized Kitty palettes; preserve their [Rose Pine](../config/rex/themes/LICENSE-rose-pine) and [TokyoNight](../config/rex/themes/LICENSE-tokyonight) licenses.
