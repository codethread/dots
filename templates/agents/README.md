# Global agent instructions

Mise renders each harness template with `common.md`. Claude and Pi get a complete global instruction file; Codex gets the complete text as the `developer_instructions` key merged into its config. Edit the base for shared rules and the harness template for additions.

The `developer_instructions` key gives Codex's global guidance developer priority, while a repository's `AGENTS.md` remains user-level.

| Template | Destination |
| --- | --- |
| `claude.md.tera` | `~/.config/claude/CLAUDE.md`, plus `~/.claude/CLAUDE.md` on `work` |
| `codex.toml.tera` | `developer_instructions` in `$CODEX_HOME/config.toml` (currently `~/.config/codex/config.toml`) |
| `pi.md.tera` | `$PI_CODING_AGENT_DIR/APPEND_SYSTEM.md` (currently `~/.pi/agent/APPEND_SYSTEM.md`) |

The shared base contains the `qlock`, cloning, Skillbox, and scratch instructions. Codex keeps its development and browser rules. Its template wraps the Markdown in a TOML multiline literal string, so the Markdown from that template and the shared base cannot contain `'''`. Pi's model, tool, UI, and directory conditions stay in [the existing Nunjucks file](../../pi/agent/agent.njk), evaluated by Pi at session startup. The cloning rule becomes unconditional for Pi, as it already is for Claude and Codex.

Pi discovers the global append file in its agent directory, rather than directly under `~/.pi`. A trusted project's `.pi/APPEND_SYSTEM.md` takes precedence over the global file; Pi does not concatenate the two discovered files.

Run from this checkout after editing the shared base, a harness template, or Pi's Nunjucks rules:

```sh
mise run link
```

This applies the repository's symlinks, renders the Claude and Pi instruction files, and merges Codex's `developer_instructions`. Plain `mise run` invokes the full workstation bootstrap.

Preview only the generated instruction changes:

```sh
mise dot diff "$HOME/.config/claude/CLAUDE.md" "$HOME/.config/codex/config.toml/instructions" "$HOME/.pi/agent/APPEND_SYSTEM.md"
```

Mise owns the generated files and the Codex key; edit these templates rather than the outputs. The merge leaves every other key in Codex's config alone. Pi's Nunjucks file continues deploying through the Pi symlink group. Start a new harness session or reload Pi to load changed instructions.

## Retire the old Codex global file

Machines that applied an earlier revision still have a generated `~/.config/codex/AGENTS.md`. Codex would load it alongside `developer_instructions`, repeating the policy. While the checkout is still at the older revision, which declares that file, run this once to remove it.

```sh
mise dot unapply "$HOME/.config/codex/AGENTS.md"
```

Then update the checkout and run `mise run link`. If the checkout was updated first, mise no longer declares the file. Check that it holds only the generated instructions, then delete it.
