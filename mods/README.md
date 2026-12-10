# Claude mods

Mods change Claude Code's own interface or behaviour: hooks, status line, panes. Each folder here is a plugin of the `dots` folder marketplace ([`marketplace.json`](.claude-plugin/marketplace.json)). Settings enable them as `<name>@dots`, so Claude reads them in place from this checkout: edit, then `/reload-plugins`.

| Mod | What it does |
| --- | --- |
| [`statusline`](statusline/hooks/register.ts) | The status line: dir, branch, model, effort, context, cost, rate limits, last response time, Botlake identity |

## Not Oven

Mods run in the engine's own sandbox: no DOM, no Node, no Bun, and a `$` object instead of imports. They are neither Oven commands nor Bun workspace packages, so [`tsconfig.json`](tsconfig.json) here differs from the root and Oven ones.

- Put logic that needs no `$` in its own file beside the hooks module (see [`format.ts`](statusline/hooks/format.ts)) and import it without an extension. Bun unit tests live in [`tests/mods`](../tests/mods).
- Keep `$` inside `register.ts`. The engine follows `$` only through functions declared at the top of that file, never into a closure.

## Types

The engine's declarations are vendored in [`types/claude-code.d.ts`](types/claude-code.d.ts), because an installed plugin's folder never receives them and CI has no session. Its first line names the Claude Code version that wrote it.

After a Claude Code update, regenerate rather than edit:

```sh
claude --plugin-dir mods/statusline   # the engine lays .claude-plugin/types/ (git-ignored) at load
bun run mods:types
```

## Checks

```sh
bun run check:mods        # biome, tsc -p mods, root tsc, bun test tests/mods
bun run fix:mods          # biome format and lint fixes
claude plugin validate mods/statusline
```
