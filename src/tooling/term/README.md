---
title: Terminal Measurement and Output
description: "How wide a string is, how wide the window is, how to lay text out in columns, and how much color the stream can carry."
audience: consumer
---

# `@y-core/forge/tooling/term`

Measure and lay out terminal text that has to line up, fit a window or carry color, where a CJK character is two columns and an ANSI escape is zero.
Every function returns strings, so you decide where the output goes.

```ts
import { createColorize, renderDefinitionList, renderGrid, resolveColorLevel, measureStringWidth } from "@y-core/forge/tooling/term";
```

## Getting started

`renderGrid` takes rows as plain records and returns lines:

```ts
import { BORDERS, renderGrid, readTerminalWidth } from "@y-core/forge/tooling/term";

const lines = renderGrid(
  [
    { step: "typecheck", result: "pass", detail: "1.4s" },
    { step: "lint", result: "fail", detail: "3 findings in src/ui" },
  ],
  { border: BORDERS.single, maxWidth: readTerminalWidth(), columns: [{ key: "step" }, { key: "result" }, { key: "detail", wrap: true }] },
);

for (const line of lines) process.stderr.write(`${line}\n`);
```

Pass `maxWidth` for a grid a person reads; without it the grid is as wide as its content. The `wrap` column gives up width first; with none, every
column truncates. For the borderless two-column shape `--help` uses, call `renderDefinitionList(entries, { width, indent })`.

## Measuring and aligning a cell yourself

`measureStringWidth("日本語")` is `6`, and an escape counts zero. Cut a cell with `truncate`, and line it up with `padAlign`, which keeps a styled cell
in step with a plain one. Pass styled text through `stripAnsi` before you write it to a file.

## Adding color

Resolve what the stream can carry, then build a styler for that level:

```ts
import process from "node:process";
import { createColorize, resolveColorLevel } from "@y-core/forge/tooling/term";

const c = createColorize(resolveColorLevel({ env: process.env, isTTY: process.stderr.isTTY === true, argv: process.argv }));
process.stderr.write(c.red.bold("failed") + c.dim(" (3 findings)") + "\n");
```

A style for a richer level degrades to what the level allows, so `hex` and `rgb` are safe anywhere. A renderer takes its `Colorize` from you and
defaults to `stylePlain` ([`BUILD_TOOLING.md`][bt-5] §5).

## Gotchas

- **Pass outside text through `stripAnsi` and then `escapeControls` before it becomes a cell**, or a remote name can move the cursor or retitle the
  terminal.
- **Grids are rectangular**: no row or column spanning.

## See also

- [`src/tooling/cli/README.md`][cli-readme] — the command layer that renders with these primitives

[bt-5]: ../../../docs/BUILD_TOOLING.md#5-terminal-output-measured-in-one-place
[cli-readme]: ../cli/README.md
