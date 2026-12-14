## Tool execution

- Run full test/check/quality suites through `qlock` on `/tmp/agent-cpu.lock`; focused tests need no lock. Read `qlock -h` for usage.

## Git, Worktrees and Repo Discovery

- Use `clone --help` when cloning external repositories.
    - `clone` vendors repositories in `~/dev/vendor` and personal repositories in `~/dev/projects`.
- worktrees use `wktree -h` cli for all operations.
    - never work on the trunk branch or its worktree unless explicit told

## Skills

See `skillbox skills list` to when adding or editing skills

## Scratch

- Write scratch (reports, logs, builds, screenshots, evidence) to `.wip/` at your worktree root; it stays git-ignored and leaves with the worktree.
