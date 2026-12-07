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
- **`border`** — `none`, `ascii`, `single` or `markdown`. `none` is not "spaces instead of lines": it is a border whose every slot is zero width,
  and a zero-width slot is skipped rather than drawn.

If the grid still does not fit, `renderGrid` repeatedly takes width from the **widest** column that is still above its floor. The floor of a
wrapping column is about one word, and the floor of a truncating column is `abc…`. When every column is at its floor, the grid overflows.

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
sequence is one cell two columns wide. Box-drawing characters and the horizontal ellipsis stay at one, which is what lets a grid measure its own
borders.

```ts
import { measureStringWidth } from "@y-core/forge/tooling/term";

measureStringWidth("日本語"); // 6
measureStringWidth("[31mred[39m"); // 3
```

`truncate` returns the width alongside the text, so a caller laying out a column never measures the same string twice.

To lay out a cell yourself, `padAlign` pads a string to a width as `measureStringWidth` measures it, so a styled cell lines up with a plain one.
Before you write styled text to a file, `stripAnsi` removes the escapes; `hasAnsi` tells you whether there are any.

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

A style written for a richer level degrades to what `level` allows, so `hex` and `rgb` are safe to use unconditionally. `PLAIN` is the styler that
returns its input — the right default for a renderer whose caller has not resolved a level.

---

## Gotchas

**`RE_ANSI` is for replacement only — never scan with it.** It carries `g`, and a `g`-flagged `.test()` with a manually assigned `lastIndex`
searches _from_ that offset rather than anchoring _at_ it, so a later match is consumed together with every visible character in between. Scan with
a `"y"`-flagged clone instead.

**A renderer takes its color level from you.** Pass a `Colorize` for the stream it writes to; it defaults to `PLAIN`, and a renderer resolves no
level of its own ([`BUILD_TOOLING.md`][bt-5] §5).

**Nesting restores the outer style rather than resetting**, so `red(green(x) + "y")` comes back red. A style is also closed at every newline and
reopened after it, so a background color cannot bleed to the right edge and a multi-line cell cannot break the grid drawn around it. `wrapLines`
reopens on each line whatever was still open when the previous one ended, for the same reason.

**Grids are rectangular.** A grid supports no row or column spanning, and no junction selection beyond the corners.

---

## See also

- [`docs/BUILD_TOOLING.md`][bt-5] §5 — why output is returned as strings, color is threaded, and the namespace imports no other tooling
- [`src/tooling/cli/README.md`][cli-readme] — the command layer that renders with these primitives

[bt-5]: ../../../docs/BUILD_TOOLING.md#5-terminal-output-measured-in-one-place
[cli-readme]: ../cli/README.md
