---
title: Terminal Measurement and Output
description: "How wide a string is, how wide the window is, how to lay text out in columns, and how much color the stream can carry."
audience: consumer
---

# `@y-core/forge/tooling/term`

When you print a table to a terminal, you are measuring, not concatenating strings: a CJK character is two columns wide, an ANSI escape is zero,
and an emoji built from four code points is one cell. This namespace measures and lays out text for you. Reach for it when your output has to line
up, fit a window, or carry color, as in your app's own `config/commands.config.ts`.

```ts
import { createColorize, renderDefinitionList, renderGrid, resolveColorLevel, measureStringWidth } from "@y-core/forge/tooling/term";
```

---

## Getting started

`renderGrid` takes rows as plain records and returns lines. Columns are derived from the first row's key order unless you declare them.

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

Everything here returns strings, so you decide where the output goes ([`BUILD_TOOLING.md`][bt-5] §5).

---

## Fitting a grid into a narrow window

These options decide what happens when the content is wider than the window, in the order they take effect:

- **`maxWidth`** — omit it and the grid is as wide as its content, which is right for a file and wrong for a terminal. Pass `readTerminalWidth()`
  for a grid a person will read.
- **`wrap` on a column** — marks the column that gives up width first and wraps rather than truncating. This is usually the one free-text
  column. If no column wraps, every column truncates.
- **`border`** — `none`, `ascii`, `single` or `markdown`. `none` separates columns by the grid's `gap` alone.

A column shrinks no further than its floor: about one word for a wrapping column, and `abc…` for a truncating one. When every column is at its
floor, the grid overflows.

---

## Laying out a two-column list

`renderDefinitionList` is the borderless shape `--help` needs — terms on the left, wrapping descriptions on the right.

```ts
import { renderDefinitionList, readTerminalWidth } from "@y-core/forge/tooling/term";

const lines = renderDefinitionList(
  [
    { term: "--only <step>", description: "Run one step. Any step label works." },
    { term: "--list", description: "Print the steps of the selected tier and run none." },
  ],
  { width: readTerminalWidth(), indent: 2 },
);
```

---

## Measuring a string yourself

`measureStringWidth` counts terminal columns: ANSI escapes and combining marks are zero, East-Asian wide characters two, a tab eight, and an emoji
sequence is one cell two columns wide. Pass `WidthOptions` to change any of those counts.

```ts
import { measureStringWidth } from "@y-core/forge/tooling/term";

measureStringWidth("日本語"); // 6
measureStringWidth("\u001B[31mred\u001B[39m"); // 3
```

To lay out a column yourself, cut each cell with `truncate` and line it up with `padAlign`, which keeps a styled cell in step with a plain one.
Before you write styled text to a file, pass it through `stripAnsi`.

```ts
import { hasAnsi, padAlign, stripAnsi } from "@y-core/forge/tooling/term";

const cell = "\u001b[32mok\u001b[39m";

padAlign(cell, 6, "right"); // four spaces, then the styled "ok"
hasAnsi(cell); // true
stripAnsi(cell); // "ok"
```

---

## Adding color

Resolve what the stream can carry, then build a styler for that level.

```ts
import process from "node:process";
import { createColorize, resolveColorLevel } from "@y-core/forge/tooling/term";

const level = resolveColorLevel({ env: process.env, isTTY: process.stderr.isTTY === true, argv: process.argv });
const c = createColorize(level);
const count = 3;

process.stderr.write(c.red.bold("failed") + c.dim(` (${count} findings)`) + "\n");
```

A style written for a richer level degrades to what `level` allows, so `hex` and `rgb` are safe to use unconditionally.

---

## Gotchas

**A renderer takes its color level from you.** Pass a `Colorize` for the stream it writes to; it defaults to `stylePlain`, and a renderer resolves
no level of its own ([`BUILD_TOOLING.md`][bt-5] §5).

**Nesting restores the outer style rather than resetting**, so `red(green(x) + "y")` comes back red. A style is closed at every newline and
reopened after it, and `wrapLines` reopens on each line the styles still open at the end of the previous one, so you can wrap or split styled
text freely.

**Grids are rectangular.** A grid supports no row or column spanning, and no junction selection beyond the corners.

**A cell is printed as given, control characters and escapes included**, because the escapes in it are the styling you applied. Pass text read
from outside the program, such as a remote name or a file's content, through `stripAnsi` and then `escapeControls` before it becomes a cell, or it
can move the cursor or rewrite the terminal's title. `escapeControls` spells every control character but tab and newline as a visible `\uXXXX`.

---

## See also

- [`docs/BUILD_TOOLING.md`][bt-5] §5 — why output is returned as strings, color is threaded, and the namespace imports no other tooling
- [`src/tooling/cli/README.md`][cli-readme] — the command layer that renders with these primitives

[bt-5]: ../../../docs/BUILD_TOOLING.md#5-terminal-output-measured-in-one-place
[cli-readme]: ../cli/README.md
