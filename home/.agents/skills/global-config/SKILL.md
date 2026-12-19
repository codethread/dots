---
name: global-config
description: Use when changing dots, global settings or anything outside the current project, such as a brew package or system dependency
---

A change outside the current project belongs to the repository that owns it:

- `~/dev/dots/` owns shared tools, dotfiles and their configuration.
- `~/pb/adam.hall/workfiles/` owns work-specific setup, on a work device.

Check alignment with that repository's own guidance before changing anything, by having an agent run in the lake that owns it. Start from any session, whichever account it is on. A work-account session must not edit Dots itself: its guard denies the edit and points at this handoff.

For Dots, use the Hub lake. Start an agent now and pass the scope below in the prompt:

```sh
bl --workspace hub agent start --seat worker --cwd ~/dev/dots --prompt "..."
```

To leave the change for later, create the task instead:

```sh
bl --workspace hub work create "TITLE" --repo dots --purpose implementation --origin unplanned --description "..."
```

For the work repository, make the same calls against its own lake.

## Scope

A request to change something in `dots` covers fixing, verifying, landing and rolling out that change on this machine unless the user says hold. Pass that scope and any hold to the agent. A request to inspect or advise grants no rollout.

Rollout is the unattended converge, run from the host's entry point: the work repository on a work device, Dots elsewhere.

```sh
SETUP_REVIEW_UNATTENDED=1 mise run
```

It saves the dotfile diff it would have shown instead of prompting.
