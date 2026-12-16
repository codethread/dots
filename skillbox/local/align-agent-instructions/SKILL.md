---
name: align-agent-instructions
description: sync the agent instructions
argument-hint: [accurate-file]
disable-model-invocation: true
---

Maintain shared rules in @templates/agents/common.md and harness-specific additions in @templates/agents/claude.md.tera, @templates/agents/codex.toml.tera, and @templates/agents/pi.md.tera. Keep Pi's session-dependent rules in @pi/agent/agent.njk.

- Read @templates/agents/README.md for deployment and loading behavior.
- Inspect git status/history to preserve intentional harness differences.
- Keep shared rules in the common base once; fix typos and grammar where needed.
- Preview the three generated targets with `mise dot diff` before applying. A request to change these instructions includes verifying, landing and applying the change on this machine unless the user says hold. A request to inspect or advise includes no apply. Apply only the changed targets with `mise dot apply <target>`, such as `"$HOME/.config/codex/config.toml/instructions"`. Use `mise run link` when the change needs every link.
- For Pi's runtime template variables, consult `~/dev/projects/agents/pi/extensions/system-prompt/README.md`.
