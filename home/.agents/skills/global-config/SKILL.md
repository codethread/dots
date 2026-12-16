---
name: global-config
description: Use when changing dots, global settings or anything outside the current project, such as a brew package or system dependency
---

This machine is managed through a central dotfiles repo, with a supporting workfiles repo if its a work device:

- ~/dev/dots/
- ~/pb/adam.hall/workfiles/

Global systems are managed through `dots`, or if work specific, `workfiles`. Always send an agent to check alignment with these repos first, following the respective guidance in each (best done through a dedicated agent spawned in said repos)

A request to change something in `dots` covers fixing, verifying, landing and rolling out that change on this machine unless the user says hold. Pass that scope and any hold to the agent. A request to inspect or advise grants no rollout.
