# Work host setup

Use the work layer's checkout as the source of truth for work-specific host setup. On a work device it is the entry point registered in `${XDG_CONFIG_HOME:-$HOME/.config}/setup-review/entry.json`; it is not expected on non-work machines.

- If there is no such checkout, safely skip work-specific setup and report it as not applicable on this machine. Do not treat its absence as an error, clone it, request credentials, or create a replacement.
- If it is present, read its `AGENTS.md` when available, README, and current setup documentation before proposing changes. Follow its documented entrypoints and checks rather than embedding private installation recipes here. Report unreadable or invalid existing sources as blockers rather than treating them as absent.
- For shared host setup and the boundary between Dots and the work layer, read `~/dev/dots/AGENTS.md`, `docs/components.md`, and `docs/verification.md` in that checkout. Dots does not call the work layer; the work layer runs Dots first and converges itself. Keep wholly work-specific configuration owned by the work layer. Its tasks belong in its own lake. Load the `mise` skill when mise-managed host setup is in scope.

Preserve local changes in the work layer's checkout; do not pull, reset, or clean it as part of discovery. Obtain authorization before applying real-home changes, installing tools, running bootstrap, or operating services. After authorized changes, follow the work layer's current verification guidance and report checks passed, blockers, and exact untested behavior. Keep private work configuration in its source repository rather than copying it into this skill.
