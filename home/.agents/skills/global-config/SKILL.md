---
name: global-config
description: Use when changing dots, global settings or anything outside the current project, such as a brew package or system dependency
---

A change outside the current project belongs to the repository that owns it:

- `~/dev/dots/` owns shared tools, dotfiles and their configuration.
- The work layer's checkout owns work-specific setup, on a work device.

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

Rollout is automatic. Land the change on main and every host applies it by itself within about ten minutes: the `setup-auto` timer runs `mise-reviewed auto`, which converges from the host's entry point (Hub on dev, the work repository on a work device, Dots on the laptop; `~/.config/setup-review/entry.json` names it when it is not Dots) when the `HEAD` of a watched checkout moves. Confirm it arrived by the saved diff in `~/.local/state/setup-review/` and the receipt under its `auto/` directory.

Converge by hand only when the result is needed at once, from the host's entry point:

```sh
SETUP_REVIEW_UNATTENDED=1 mise run
```

It saves the dotfile diff it would have shown instead of prompting. A converge started while another runs exits 75, which is not a failure. A converge never replaces the Botlake supervisor: unattended, it refuses a plan that would and exits 76.
