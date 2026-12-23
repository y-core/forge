import { describe, expect, it } from "bun:test";

import { isToolingDirective, validateCommentBudget } from "./comment-budget-parse";
import { findComments } from "./source-scan";
import type { CommentSpan } from "./types";

const messages = (source: string, licensed = false): string[] =>
  validateCommentBudget("src/a.ts", source, licensed).map((finding) => finding.message);

const messagesIn = (file: string, source: string): string[] => validateCommentBudget(file, source).map((finding) => finding.message);

const lines = (source: string): (number | undefined)[] => validateCommentBudget("src/a.ts", source).map((finding) => finding.line);

const only = (source: string): CommentSpan => findComments(source)[0] as CommentSpan;

describe("findComments() — the lexer, not a regex", () => {
  it("finds a one-line block and a `//` comment with their opening lines", () => {
    expect(findComments("/** one */\nconst a = 1; // two\n")).toEqual([
      { kind: "block", start: 0, end: 10, line: 1, text: "/** one */" },
      { kind: "line", start: 24, end: 30, line: 2, text: "// two" },
    ]);
  });

  it("opens no comment inside a string literal — the `/**` in a glob is data", () => {
    expect(findComments('const glob = "src/**/*.test.ts";\n')).toEqual([]);
  });

  it("opens no comment inside a template literal spanning lines", () => {
    expect(findComments("const header = `/** generated\\n *  do not edit\\n */`;\n")).toEqual([]);
  });

  it("opens no string inside a comment — an apostrophe in prose swallows nothing", () => {
    expect(findComments("// don't\nconst a = 1;\n").map((span) => span.text)).toEqual(["// don't"]);
  });

  it("opens no template literal on a backtick inside a regex", () => {
    // The regex holds three backticks, so a lexer blind to regex literals opens a template on the odd one.
    const source = "const B = /`([^`]+)`/g;\n/** One.\n *  Two. */\nexport const a = 1;\n";

    expect(findComments(source).map((span) => span.line)).toEqual([2]);
  });

  it("still reads a `/` that divides as a `/`, so the comment after it is found", () => {
    expect(findComments("const ratio = width / height; // a note").map((span) => span.text)).toEqual(["// a note"]);
  });

  it("does not read a JSX closing tag as a regex, which would swallow the comment beside it", () => {
    expect(findComments("<p>don't</p> // a note").map((span) => span.text)).toEqual(["// a note"]);
  });

  it("finds a comment inside an interpolation as well as the one after the template", () => {
    expect(findComments("const a = `${x /* c */}`; // d").map((span) => span.text)).toEqual(["/* c */", "// d"]);
  });

  it("opens no comment on a `//` inside a template nested in an interpolation", () => {
    expect(findComments("const t = `a ${q(`https://${h}`)} b`;\nconst z = 1;")).toEqual([]);
  });

  it("finds a comment after a template whose interpolation holds a regex with a quote", () => {
    const source = 'const v = `"${s.replace(/"/g, \'\\\\"\')}"`; // note';
    expect(findComments(source).map((span) => span.text)).toEqual(["// note"]);
  });

  it("carries the line an unterminated block opens on, rather than dropping it", () => {
    expect(only("const a = 1;\n/* never closed")).toEqual({ kind: "block", start: 13, end: 28, line: 2, text: "/* never closed" });
  });
});

describe("isToolingDirective() — outside the budget entirely", () => {
  it("is true of a lint suppression, in either comment spelling", () => {
    expect([only("// eslint-disable-next-line no-explicit-any"), only("/* eslint-disable */")].map(isToolingDirective)).toEqual([true, true]);
  });

  it("is true of the `oxlint-` spelling too, which `bun lint` still honors as a suppression", () => {
    expect([only("// oxlint-disable-next-line no-explicit-any"), only("/* oxlint-disable */")].map(isToolingDirective)).toEqual([true, true]);
  });

  it("is true of a warden allow marker, in either comment spelling", () => {
    const marker = ["warden", "allow"].join("-");
    expect([only(`// ${marker} forge-x — a reason`), only(`/* ${marker} forge-x — a reason */`)].map(isToolingDirective)).toEqual([true, true]);
  });

  it("is false of a block that opens with a directive and runs on into prose", () => {
    const source =
      "/* eslint-disable no-explicit-any\n   because the upstream types are wrong\n   and nothing here can fix them */\nconst a = 1;\n";

    expect(isToolingDirective(only(source))).toBe(false);
    expect(messages(source)).toEqual(["inline why spans 3 lines — the comment budget caps one at two"]);
  });

  it("is true of a JSX pragma", () => {
    expect(isToolingDirective(only("/** @jsxImportSource @y-core/forge/render/jsx */"))).toBe(true);
  });

  it("is true of the `<marker>: <rule> — <reason>` form a check reads", () => {
    expect(isToolingDirective(only("/* modern-css-allow: forge-ui-platform-isolation — behind an ancestor on purpose */"))).toBe(true);
  });

  it("is false of a marker carrying no reason, which suppresses nothing either", () => {
    expect(isToolingDirective(only("/* modern-css-allow: forge-ui-platform-isolation */"))).toBe(false);
  });

  it("is true of a block holding a whole-line `--` marker, which needs three lines to exist at all", () => {
    expect(isToolingDirective(only("/*\n-- row-removal-authorized-by: retention-policy\n*/"))).toBe(true);
  });

  it("is true of a `--` marker block carrying more than one marker line", () => {
    expect(isToolingDirective(only("/*\n  -- row-removal-authorized-by: feat-1\n  -- reviewed-by: feat-2\n*/"))).toBe(true);
  });

  it("is false of a marker sharing its line with the delimiters, which no whole-line reader can parse", () => {
    expect(isToolingDirective(only("/* -- row-removal-authorized-by: feat-1 */"))).toBe(false);
  });

  it("is false of a marker sharing its line with the closing delimiter alone", () => {
    expect(isToolingDirective(only("/*\n-- row-removal-authorized-by: feat-1 */"))).toBe(false);
  });

  it("is false of a `--` marker block that also carries prose", () => {
    expect(isToolingDirective(only("/*\n-- row-removal-authorized-by: feat-1\nthe epic is gone by then\n*/"))).toBe(false);
  });

  it("is false of a TSDoc block, so `--` in documentation buys no exemption", () => {
    expect(isToolingDirective(only("/**\n-- row-removal-authorized-by: feat-1\n*/"))).toBe(false);
  });

  it("is true of every triple-slash directive TypeScript reads", () => {
    const directives = [
      '/// <reference path="./worker.d.ts" />',
      '/// <reference types="bun" />',
      '/// <reference lib="dom" />',
      '/// <amd-module name="worker" />',
      '/// <amd-dependency path="legacy" />',
    ];

    expect(directives.map((source) => isToolingDirective(only(source)))).toEqual([true, true, true, true, true]);
  });

  it("is false of a triple-slash XML doc tag, which is prose in directive clothing", () => {
    expect(isToolingDirective(only("/// <summary>"))).toBe(false);
  });

  it("is true of each `@ts-` directive TypeScript reads, and false of prose that opens with the prefix", () => {
    for (const directive of ["// @ts-ignore", "// @ts-expect-error", "// @ts-nocheck", "// @ts-check"]) {
      expect(isToolingDirective(only(directive))).toBe(true);
    }
    expect(isToolingDirective(only("// @ts-rationale: the cast below narrates what the code does"))).toBe(false);
  });

  it("is false of prose that merely opens with a word", () => {
    expect(isToolingDirective(only("// globally unique across every ledger"))).toBe(false);
  });

  it("is true of a block `global` list the linters read, and false of a line comment opening with the word", () => {
    const sources = [
      "/* global Bun, caches: readonly */",
      "/* globals HTMLRewriter */",
      "// global state lives here",
      "/* global state lives here */",
    ];
    expect(sources.map((source) => isToolingDirective(only(source)))).toEqual([true, true, false, false]);
  });

  it("is true of a well-formed `forge curate` marker, in a `//` line or a one-line block", () => {
    const sources = [
      "// feature:showcase",
      "// feature:showcase:begin",
      "// feature:showcase:end",
      "// feature:showcase,contact:begin",
      "/* feature:showcase */",
      "/* feature:showcase:end */",
    ];
    expect(sources.map((source) => isToolingDirective(only(source)))).toEqual([true, true, true, true, true, true]);
  });

  it("is false of prose opening with `feature:`, a malformed marker, a TSDoc block and a block spanning lines", () => {
    const sources = [
      "// feature: showcase is the demo",
      "// feature:showcase:middle",
      "/** feature:showcase */",
      "/*\n  feature:showcase\n*/",
      "// feature:Showcase",
    ];
    expect(sources.map((source) => isToolingDirective(only(source)))).toEqual([false, false, false, false, false]);
  });

  it("is false of a `<marker>: <rule> — <reason>` block that runs past its first line", () => {
    expect(isToolingDirective(only("/* modern-css-allow: forge-ui-platform-isolation — behind an ancestor\n   and an essay below it\n*/"))).toBe(
      false,
    );
  });
});

describe("validateCommentBudget() — §5a form 1, one line of TSDoc", () => {
  it("passes a block that closes on the line it opens on", () => {
    expect(messages('/** Renders a fragment. @public */\nexport function render(): string {\n  return "";\n}\n')).toEqual([]);
  });

  it("fails one that does not, and reports its opening line", () => {
    const source = "const a = 1;\n/** Renders a fragment.\n *  Twice, for two reasons.\n */\nexport function render(): void {}\n";

    expect(messages(source)).toEqual(["TSDoc spans 3 lines — the comment budget permits one"]);
    expect(lines(source)).toEqual([2]);
  });

  it("fails each TSDoc block stacked directly on another, on an export and on a member", () => {
    const stacked = "TSDoc block directly above another — the comment budget permits one line of TSDoc on an export";
    const source = "/** The unit is bytes. */\n/** Capped at ten. */\n\n/** Read once. */\nexport const a = 1;\n";

    expect(messages(source)).toEqual([stacked, stacked]);
    expect(lines(source)).toEqual([1, 2]);
    expect(messages("export interface P {\n  /** Read as raw bytes. */\n  /** Never decoded. */\n  a: string;\n}\n")).toContain(stacked);
  });

  it("passes a one-line header opening the file, set off by a blank line, and fails one set directly above", () => {
    expect(messages("/** a.ts — GENERATED. */\n\n/** Reads once. */\nexport const a = 1;\n")).toEqual([]);
    expect(messages("/** The unit is bytes. */\n/** Reads once. */\nexport const a = 1;\n")).toHaveLength(1);
    expect(messages("export const z = 1;\n/** The unit is bytes. */\n\n/** Reads once. */\nexport const a = 1;\n")).toHaveLength(1);
  });

  it("passes two JSX pragmas above a documented export, and a TSDoc on each of two exports", () => {
    const pragmas = "/** @jsxRuntime automatic */\n/** @jsxImportSource @y-core/forge/render/jsx */\n";
    expect(messages(`${pragmas}/** Renders a fragment. */\nexport const a = 1;\n/** Renders it twice. */\nexport const b = 2;\n`)).toEqual([]);
  });

  it("does not flag a `/**` block a string literal only looks like", () => {
    expect(messages('const header = "/**\\n *  generated\\n */";\n')).toEqual([]);
  });
});

describe("validateCommentBudget() — §5a form 1, TSDoc sits on an exported symbol", () => {
  const unexported = (name: string): string =>
    `TSDoc on \`${name}\`, which is not exported — the comment budget permits TSDoc only on an exported symbol`;
  const declarations = [
    ["function", "function render(): void {}\n"],
    ["const", "const render = 1;\n"],
    ["type", "type render = string;\n"],
    ["interface", "interface render {}\n"],
    ["class", "class render {}\n"],
    ["enum", "enum render {}\n"],
    ["async function", "async function render(): Promise<void> {}\n"],
    ["abstract class", "abstract class render {}\n"],
  ] as const;

  it.each(declarations)("fails a block on a non-exported %s, in source and in a test file", (_, declaration) => {
    const source = `/** Renders a fragment. */\n${declaration}`;

    expect([messagesIn("src/a.ts", source), messagesIn("src/a.test.ts", source)]).toEqual([[unexported("render")], [unexported("render")]]);
  });

  it.each(declarations)("passes a block on an exported %s", (_, declaration) => {
    expect(messages(`/** Renders a fragment. */\nexport ${declaration}`)).toEqual([]);
  });

  it("passes a block on a default export", () => {
    expect(messages("/** Renders a fragment. */\nexport default function render(): void {}\n")).toEqual([]);
  });

  it("passes a block on a declaration an export list or a default export names, under its own name or an alias", () => {
    const source =
      "/** One. */\nconst one = 1;\n/** Two. */\ntype Two = 2;\n/** Three. */\nconst three = 3;\nexport { one, three as third };\nexport type { Two };\n";

    expect(messages(source)).toEqual([]);
    expect(messages("/** Renders. */\nfunction render(): void {}\nexport default render;\n")).toEqual([]);
  });

  it("fails a block on a declaration only a re-export from another module shares its name with", () => {
    expect(messages('/** One. */\nconst one = 1;\nexport { one } from "./one";\n')).toEqual([unexported("one")]);
  });

  it("fails a block on a statement that declares nothing, such as a module header above the imports", () => {
    expect(messages('/** The gate the release runs. */\n\nimport { a } from "./a";\n\nexport const b = a;\n')).toEqual([
      "TSDoc on a statement that declares nothing — the comment budget permits TSDoc only on an exported symbol",
    ]);
  });

  it("fails `@internal` on a non-exported symbol, since the tag earns a block no placement", () => {
    expect(messages("/** Renders. @internal */\nfunction render(): void {}\n")).toEqual([unexported("render")]);
  });

  it("passes `@internal` on an exported symbol", () => {
    expect(messages("/** Renders a fragment. @internal */\nexport function render(): void {}\n")).toEqual([]);
  });

  it("judges each overload signature as the declaration it is", () => {
    const overloads = (prefix: string): string =>
      `/** From a string. */\n${prefix}function parse(a: string): number;\n/** From a number. */\n${prefix}function parse(a: number): number;\n${prefix}function parse(a: unknown): number {\n  return Number(a);\n}\n`;

    expect([messages(overloads("export ")), messages(overloads(""))]).toEqual([[], [unexported("parse"), unexported("parse")]]);
  });

  it("passes a member of an exported interface, class or object literal, which §5f judges as a symbol of its holder", () => {
    const source =
      "export interface Options {\n  /** Hard ceiling in bytes. */\n  maxBytes: number;\n}\n" +
      "export class Store {\n  /** Entries by key, oldest first. */\n  readonly entries = new Map<string, number>();\n}\n" +
      "export const DEFAULTS = {\n  /** In milliseconds. */\n  timeout: 1000,\n};\n" +
      'export type Reason =\n  | "locked"\n  /** The key its secret needs is missing. */\n  | "unusable";\n';

    expect(messages(source)).toEqual([]);
  });

  it("passes a member of an unexported holder an export reaches, directly or through another, where a consumer's editor shows it", () => {
    const source =
      "type Shared = {\n  /** Defaults to `Close`. */\n  label?: string;\n};\n" +
      "type AlertProps = Shared & { tone?: string };\n" +
      "const AlertRoot = (props: AlertProps): string => String(props.tone);\n" +
      "export const Alert = AlertRoot;\n";

    expect(messages(source)).toEqual([]);
  });

  it("passes a member of an unexported holder an exported signature names, by parameter, return or annotation", () => {
    const row = "interface Row {\n  /** Clamped to the viewport. */\n  width: number;\n}\n";

    expect(messages(`${row}export function measure(row: Row): number {\n  return row.width;\n}\n`)).toEqual([]);
    expect(messages(`${row}export function first(): Row {\n  return { width: 1 };\n}\n`)).toEqual([]);
    expect(messages(`${row}export const ROWS: readonly Row[] = [];\n`)).toEqual([]);
    expect(messages(`${row}export const toRow = (width: number): Row => ({ width });\n`)).toEqual([]);
  });

  it("fails a member of an unexported holder only an exported function's body names, which no consumer's editor shows", () => {
    const reach = "TSDoc on a member of `Row`, which no export reaches — the comment budget permits TSDoc only on an exported symbol";
    const row = "interface Row {\n  /** Clamped to the viewport. */\n  width: number;\n}\n";

    expect(messages(`${row}export function measure(): number {\n  const row: Row = { width: 1 };\n  return row.width;\n}\n`)).toEqual([reach]);
    expect(messages(`${row}export const measure = (): number => {\n  const row: Row = { width: 1 };\n  return row.width;\n};\n`)).toEqual([reach]);
    expect(
      messages(`${row}export class Ruler {\n  measure(): number {\n    const row: Row = { width: 1 };\n    return row.width;\n  }\n}\n`),
    ).toEqual([reach]);
  });

  it("fails a member of an unexported holder no export reaches, as in a test's fixture shape", () => {
    const source = "interface Seed {\n  /** Whether the seeded identity is an administrator. */\n  admin?: boolean;\n}\nconst seed: Seed = {};\n";

    expect(messagesIn("src/a.test.ts", source)).toEqual([
      "TSDoc on a member of `Seed`, which no export reaches — the comment budget permits TSDoc only on an exported symbol",
    ]);
  });

  it("fails a block inside a statement that exports nothing, such as a `describe` callback", () => {
    const source = 'describe("a", () => {\n  interface Case {\n    /** Read as raw bytes, never decoded. */\n    input: string;\n  }\n});\n';

    expect(messagesIn("src/a.test.ts", source)).toEqual([
      "TSDoc on a symbol inside a statement that exports nothing — the comment budget permits TSDoc only on an exported symbol",
    ]);
  });

  it("fails a block on a local declaration, even inside an exported function", () => {
    const source =
      "export function render(): string {\n  /** The fragment. */\n  const html = '';\n  /** Wraps it. */\n  function wrap(): string {\n    return html;\n  }\n  return wrap();\n}\n";

    expect(messages(source)).toEqual([
      "TSDoc on a local declaration — the comment budget permits TSDoc only on an exported symbol",
      "TSDoc on a local declaration — the comment budget permits TSDoc only on an exported symbol",
    ]);
  });

  it("passes what a `declare global` or `declare module` block holds, and every declaration of a `.d.ts`", () => {
    expect(messages("declare global {\n  /** True in the entry module. */\n  var main: boolean;\n}\n")).toEqual([]);
    expect(messages('declare module "node:fs" {\n  /** Reads a file. */\n  function readFileSync(path: string): string;\n}\n')).toEqual([]);
    expect(messagesIn("types/a.d.ts", "interface ImportMeta {\n  /** True in the entry module. */\n  main: boolean;\n}\n")).toEqual([]);
  });

  it("passes a JSX pragma above the imports, which is a directive rather than TSDoc", () => {
    expect(messagesIn("src/a.tsx", '/** @jsxImportSource @y-core/forge/render/jsx */\n\nimport { a } from "./a";\n')).toEqual([]);
  });

  it("passes §5d's note on an adversarial fixture as the one-line `//` it is, and fails it as TSDoc", () => {
    const note = "Carries a NUL byte inside the quoted name.";
    const fixture = 'const header = "a\\u0000b";\n';

    expect([messagesIn("src/a.test.ts", `// ${note}\n${fixture}`), messagesIn("src/a.test.ts", `/** ${note} */\n${fixture}`)]).toEqual([
      [],
      [unexported("header")],
    ]);
  });
});

describe("validateCommentBudget() — §5a form 2, the allow-listed tags", () => {
  it("passes `@public` and `@internal`", () => {
    expect(messages("/** The first count. @public */\nexport const one = 1;\n/** The second count. @internal */\nexport const two = 2;\n")).toEqual(
      [],
    );
  });

  it("fails `@example`, whose usage belongs in the unit's README", () => {
    expect(messages("/** Builds a config. @example `buildConfig()` @public */\nexport const a = 1;\n")).toEqual([
      "`@example` — the comment budget permits only `@public`, `@internal`, `@jsxImportSource`, `@jsxRuntime` and an inline `{@link}`",
    ]);
  });

  it("fails `@param` and `@defaultValue`, which restate the signature", () => {
    expect(
      messages("/** One. @param one - the first @public */\nexport const one = 1;\n/** Two. @defaultValue `0` */\nexport const two = 2;\n"),
    ).toEqual([
      "`@param` — the comment budget permits only `@public`, `@internal`, `@jsxImportSource`, `@jsxRuntime` and an inline `{@link}`",
      "`@defaultValue` — the comment budget permits only `@public`, `@internal`, `@jsxImportSource`, `@jsxRuntime` and an inline `{@link}`",
    ]);
  });

  it("passes the inline `{@link}` cross-reference, which costs the reader no line", () => {
    expect(messages("/** A {@link ZoneConfig} whose `apex` is filled in. @public */\nexport const a = 1;\n")).toEqual([]);
  });

  it("fails `@default`, which no allow-list entry names", () => {
    expect(messages("/** Two. @default 0 */\nexport const a = 1;\n")).toEqual([
      "`@default` — the comment budget permits only `@public`, `@internal`, `@jsxImportSource`, `@jsxRuntime` and an inline `{@link}`",
    ]);
  });

  it("fails a tag nobody has heard of, so the list permits rather than forbids", () => {
    expect(messages("/** Two. @remarkable */\nexport const a = 1;\n")).toEqual([
      "`@remarkable` — the comment budget permits only `@public`, `@internal`, `@jsxImportSource`, `@jsxRuntime` and an inline `{@link}`",
    ]);
  });

  it("passes the JSX pragmas, which are compiler input rather than tags", () => {
    expect(messages("/** @jsxRuntime automatic */\n/** @jsxImportSource @y-core/forge/render/jsx */\n")).toEqual([]);
  });

  it("passes an at-rule named inside a code span, which is prose about CSS rather than a tag", () => {
    expect(messages("/** Reads `@source` and `@theme` out of the stylesheet. @public */\nexport const a = 1;\n")).toEqual([]);
  });

  it("passes a package scope, which is not a tag", () => {
    expect(messages("/** Wraps `@remix-run/headers` for `@y-core/forge`. @public */\nexport const a = 1;\n")).toEqual([]);
  });
});

describe("validateCommentBudget() — §5a form 3, a one-or-two-line inline why", () => {
  it("passes two consecutive `//` lines", () => {
    expect(messages("// The platform rewrites this header at the edge, so the inbound\n// value is not the client's.\nconst ip = 1;\n")).toEqual(
      [],
    );
  });

  it("fails three, and reports the line the run opens on", () => {
    const source = "const a = 1;\n// one\n// two\n// three\nconst b = 2;\n";

    expect(messages(source)).toEqual(["3 comment lines in one run — the comment budget caps an inline why at two"]);
    expect(lines(source)).toEqual([2]);
  });

  it("counts only comments that own their line, so three trailing notes are three whys", () => {
    expect(messages("const a = 1; // one\nconst b = 2; // two\nconst c = 3; // three\n")).toEqual([]);
  });

  it("breaks a run on a directive, which is not prose the reader pays for", () => {
    expect(messages("// one\n// two\n// eslint-disable-next-line no-explicit-any\n// three\n// four\n")).toEqual([]);
  });

  it("passes a two-line why directly under a `/// <reference>`, which does not join the run", () => {
    expect(
      messages('/// <reference path="./worker.d.ts" />\n// The runtime types come from the pool,\n// not from the package.\nconst a = 1;\n'),
    ).toEqual([]);
  });

  it("joins a run across blank lines with no code between, so a why split into paragraphs is one why", () => {
    expect(messages("// one\n// two\n\n// three\nconst a = 1;\n")).toEqual([
      "3 comment lines in one run — the comment budget caps an inline why at two",
    ]);
  });

  it("joins stacked one-line blocks into a run, and a block beside `//` lines", () => {
    expect(messages("/* one */\n/* two */\n/* three */\nconst a = 1;\n// four\n/* five\n   six */\nconst b = 2;\n")).toEqual([
      "3 comment lines in one run — the comment budget caps an inline why at two",
      "3 comment lines in one run — the comment budget caps an inline why at two",
    ]);
  });

  it("passes a two-line why under a curation marker, which does not join the run", () => {
    const source =
      "const a = 1;\n// feature:showcase:begin\n// Workers caps a subrequest at fifty, so this batches.\n// Fewer would starve the queue under load.\nconst b = 2;\n";
    expect(messages(source)).toEqual([]);
  });

  it("passes a two-line block-form why, and fails a three-line one", () => {
    expect(messages("/* one\n   two */\nconst a = 1;\n/* one\n   two\n   three */\nconst b = 2;\n")).toEqual([
      "inline why spans 3 lines — the comment budget caps one at two",
    ]);
  });
});

describe("validateCommentBudget() — §5d, a test-intent comment in a test", () => {
  const ABOVE = "test-intent comment above a test case — a test's name says what it proves";
  const ON_ASSERTION = "test-intent comment on an assertion — a test's name says what it proves";
  const SELF = "test-intent comment naming the test's own claim — a test's name says what it proves";

  it("fails a `//` run above a test case, at the line the run opens on, in every test suffix", () => {
    const source = 'describe("x", () => {\n  // The platform folds case,\n  // so the decoy is live.\n  it("strips it", () => {});\n});\n';
    for (const file of ["src/a.test.ts", "src/a.test.tsx", "src/a.browser.ts", "tests/workerd/a.workerd.ts", "tests/a.accept.ts"]) {
      expect(validateCommentBudget(file, source).map((finding) => [finding.message, finding.line])).toEqual([[ABOVE, 2]]);
    }
  });

  it("fails one above a modified or table-driven case, and above a Playwright `test`", () => {
    expect(messagesIn("src/a.test.ts", '// why\nit.each([1])("n %d", () => {});\n// why\nit.skip("n", () => {});\n')).toEqual([ABOVE, ABOVE]);
    expect(messagesIn("tests/a.workerd.ts", '// why\ntest("n", async () => {});\n')).toEqual([ABOVE]);
  });

  it("fails prose above a test case at its own line, whether a lint directive or a curation marker stands between or not", () => {
    for (const between of ["", "  // eslint-disable-next-line no-explicit-any\n", "  // feature:showcase:begin\n"]) {
      const source = `describe("x", () => {\n  // The platform folds case.\n${between}  it("n", () => {});\n});\n`;
      expect(validateCommentBudget("src/a.test.ts", source).map((finding) => [finding.message, finding.line])).toEqual([[ABOVE, 2]]);
    }
  });

  it("passes a lint directive alone above a test case", () => {
    expect(
      messagesIn("src/a.test.ts", 'describe("x", () => {\n  // eslint-disable-next-line no-explicit-any\n  it("n", () => {});\n});\n'),
    ).toEqual([]);
  });

  it("fails a trailing note on an assertion line", () => {
    expect(messagesIn("src/a.test.ts", 'it("n", () => {\n  expect(f()).toBe(3); // three, because two rounds up\n});\n')).toEqual([ON_ASSERTION]);
  });

  it("fails a trailing note on an assertion a directive block opens the line of", () => {
    const source = 'it("n", () => {\n  /* @ts-expect-error */ expect(f()).toBe(3); // three, because two rounds up\n});\n';
    expect(validateCommentBudget("src/a.test.ts", source).map((finding) => [finding.message, finding.line])).toEqual([[ON_ASSERTION, 2]]);
  });

  it("fails a note inside a case that names the test's own claim", () => {
    const source =
      'it("n", async () => {\n  // Draining here is what this test must not do.\n  await run();\n  // so reaching this line proves it\n});\n';
    expect(messagesIn("src/a.test.ts", source)).toEqual([SELF, SELF]);
  });

  it("passes a one-line note on an adversarial fixture, beside a `describe` and outside a case", () => {
    const source =
      'describe("x", () => {\n  // NUL becomes U+FFFD in an HTML parser.\n  const href = "\\u0000#a";\n  it("n", () => {\n    // a mixed-case handler HTML lowercases\n    const input = "OnClick";\n    expect(f(input, href)).toBe(1);\n  });\n});\n';
    expect(messagesIn("src/a.test.ts", source)).toEqual([]);
  });

  it("passes a note above a `test.skip(condition, reason)` inside a case, which opens no case", () => {
    const source = 'test("n", async ({ browserName }) => {\n  // Firefox lacks it.\n  test.skip(browserName === "firefox", "no overlay");\n});\n';
    expect(messagesIn("tests/a.browser.ts", source)).toEqual([]);
  });

  it("passes a curation region around a test case, in `//` and in one-line block form", () => {
    const line = 'describe("x", () => {\n  // feature:showcase:begin\n  it("n", () => {});\n  // feature:showcase:end\n});\n';
    const block = 'describe("x", () => {\n  /* feature:showcase:begin */\n  it("n", () => {});\n  /* feature:showcase:end */\n});\n';
    expect([messagesIn("src/a.test.ts", line), messagesIn("src/a.test.ts", block)]).toEqual([[], []]);
  });

  it("passes a curation marker trailing an assertion", () => {
    expect(messagesIn("src/a.test.ts", 'it("n", () => {\n  expect(1).toBe(1); // feature:showcase\n});\n')).toEqual([]);
  });

  it("fails prose that opens with `feature:` above a test case, which is no marker", () => {
    expect(messagesIn("src/a.test.ts", 'describe("x", () => {\n  // feature: showcase is gated\n  it("n", () => {});\n});\n')).toEqual([ABOVE]);
  });

  it("passes a `//` above a test case in a source that is not a test", () => {
    expect(messagesIn("src/a.ts", '// why\nit("n", () => {});\n')).toEqual([]);
  });

  it("passes a run separated from the case by code, and a `test.describe` block", () => {
    expect(messagesIn("tests/a.workerd.ts", '// why\nconst a = 1;\ntest("n", () => {});\n// why\ntest.describe("g", () => {});\n')).toEqual([]);
  });
});

describe("validateCommentBudget() — §5b, forbidden outright", () => {
  it("fails a section banner", () => {
    expect(messages("// ---- helpers ----\nconst a = 1;\n")).toEqual(["section banner — file structure is what files and exports are for"]);
  });

  it("fails a box-drawing separator", () => {
    expect(messages("// ────────────\nconst a = 1;\n")).toEqual(["section banner — file structure is what files and exports are for"]);
  });

  it("fails a commented-out binding, import and lone closer", () => {
    expect(messages('// const a = 1;\nconst b = 2;\n// import { x } from "./x";\nconst c = 3;\n// });\nconst d = 4;\n')).toEqual([
      "commented-out code — git holds it",
      "commented-out code — git holds it",
      "commented-out code — git holds it",
    ]);
  });

  it("does not mistake prose opening with a keyword for code", () => {
    expect(
      messages("// if the header is absent, the platform supplies one\n// return the first match rather than the longest\nconst a = 1;\n"),
    ).toEqual([]);
  });

  it("fails `TODO` in a directive's reason, which is a comment like any other", () => {
    expect(messages("// eslint-disable-next-line no-console -- TODO remove\nconsole.log(1);\n")).toEqual([
      "`TODO`/`FIXME`/`XXX` in a comment — open a ledger task",
    ]);
  });

  it("fails `TODO`, `FIXME` and `XXX`, whichever comment carries them", () => {
    expect(messages("// TODO: widen this\n/** FIXME @public */\nexport const a = 1; // XXX\n")).toEqual([
      "`TODO`/`FIXME`/`XXX` in a comment — open a ledger task",
      "`TODO`/`FIXME`/`XXX` in a comment — open a ledger task",
      "`TODO`/`FIXME`/`XXX` in a comment — open a ledger task",
    ]);
  });
});

describe("validateCommentBudget() — a section banner in a block comment", () => {
  it("fails a box-drawing rule opening a stylesheet comment", () => {
    expect(messagesIn("src/a.css", "/* ── danger ──── */\n")).toEqual(["section banner — file structure is what files and exports are for"]);
  });

  it("fails an equals rule opening a TypeScript block comment", () => {
    expect(messagesIn("src/a.ts", "/* ==== Types ==== */\n")).toEqual(["section banner — file structure is what files and exports are for"]);
  });
});

describe("validateCommentBudget() — a stylesheet", () => {
  it("reads no comment out of a `url(//…)`, so a TODO in the path is data", () => {
    expect(messagesIn("src/a.css", "a { background: url(https://a.test/TODO.png); }\n")).toEqual([]);
  });

  it("holds a `/**` block to the inline-why cap, since a stylesheet exports nothing to document", () => {
    expect(messagesIn("src/a.css", "/** One.\n   Two. */\n")).toEqual([]);
    expect(messagesIn("src/a.css", "/** One.\n   Two.\n   Three. */\n")).toEqual(["inline why spans 3 lines — the comment budget caps one at two"]);
  });

  it("passes a `modern-css-allow:` directive", () => {
    expect(
      messagesIn("src/a.css", "/* modern-css-allow: forge-ui-platform-isolation — behind an ancestor on purpose */\n.a { isolation: isolate; }\n"),
    ).toEqual([]);
  });

  it("passes a two-line block", () => {
    expect(messagesIn("src/a.css", "/* yellow-500 inverts its foreground,\n   because white on it fails contrast. */\n")).toEqual([]);
  });

  it("reads no tag out of an at-rule a stylesheet comment names", () => {
    expect(messagesIn("src/a.css", "/* Sits outside @layer on purpose. */\n")).toEqual([]);
  });
});

describe("validateCommentBudget() — §5f, a field gloss that earns nothing", () => {
  const field = (gloss: string, declaration: string): string => `export interface Options {\n  ${gloss}\n  ${declaration}\n}\n`;

  it("fails a gloss whose words reduce to the field's own name", () => {
    expect(messages(field("/** The user's name. */", "name: string;"))).toEqual([
      "`name` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
  });

  it("fails the same gloss written on the field's own line", () => {
    expect(messages("export interface Options {\n  /** Repository root. */ root: string;\n}\n")).toEqual([
      "`root` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
  });

  it("fails a gloss whose comma opens no clause, only the field's name and one word", () => {
    expect(messages(field("/** The engines, verbatim. */", "engines?: Readonly<Record<string, string>>;"))).toEqual([
      "`engines` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
  });

  it("passes a gloss whose second clause adds a fact", () => {
    expect(messages(field("/** Repository root; every reported path is relative to it. */", "root: string;"))).toEqual([]);
  });

  it("passes a gloss carrying a default", () => {
    expect(messages(field('/** Directories walked for source files. Defaults to `["src"]`. */', "dirs?: string[];"))).toEqual([]);
  });

  it("passes a gloss that names the field and two things besides", () => {
    expect(messages(field("/** The role step it resolves through. */", "step: string;"))).toEqual([]);
  });

  it("passes a gloss that never names the field at all", () => {
    expect(messages(field("/** The custom property an exemption is about. */", "token: string;"))).toEqual([]);
  });

  it("splits a camel-case field name before comparing", () => {
    expect(messages(field("/** The largest bytes. */", "maxBytes?: number;"))).toEqual([]);
    expect(messages(field("/** Max bytes. */", "maxBytes?: number;"))).toEqual([
      "`maxBytes` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
  });

  it("reads an expanded abbreviation as the field's own name", () => {
    expect(messages(field("/** The maximum bytes. */", "maxBytes?: number;"))).toEqual([
      "`maxBytes` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
    expect(messages(field("/** Creates the tag on HEAD. */", "create: (tag: string) => void;"))).toEqual([]);
  });

  it("fails a gloss whose only addition restates the declared type", () => {
    expect(messages(field("/** The query-string parameter. */", "readonly param: string;"))).toEqual([
      "`param` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
    expect(messages(field("/** Fills string-keyed slots. */", "slots?: Record<string, JSXNode | NavSlotRender> | undefined;"))).toEqual([
      "`slots` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
    expect(messages(field("/** The list of tags. */", "tags: readonly string[];"))).toEqual([
      "`tags` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
  });

  it("reads the type only up to the end of the field's own declaration", () => {
    expect(messages(field("/** The query-string parameter. */", "readonly param: number;\n  string: string;"))).toEqual([]);
  });

  it("judges a top-level export's TSDoc by its name, not by its type — a declaration is not a property signature", () => {
    expect(messages("/** The root. */\nexport const root = 1;\n")).toEqual([
      "`root` — the TSDoc spells the export's name back, which the comment budget has no room for",
    ]);
    expect(messages("/** Repository root. */\nexport const root = 1;\n")).toEqual([]);
  });

  it("fails an export's TSDoc that spells its camel-case name back, whatever it declares", () => {
    const restating = "the TSDoc spells the export's name back, which the comment budget has no room for";
    expect(messages("/** The docs check options. @public */\nexport interface DocsCheckOptions {}\n")).toEqual([
      `\`DocsCheckOptions\` — ${restating}`,
    ]);
    expect(messages("/** Parses a section. */\nexport function parseSection(): void {}\n")).toEqual([`\`parseSection\` — ${restating}`]);
    expect(messages("/** The theme. */\nexport default class Theme {}\n")).toEqual([`\`Theme\` — ${restating}`]);
  });

  it("passes an export's TSDoc that adds a word the name lacks, or a second clause", () => {
    expect(messages("/** Parses a section heading. */\nexport function parseSection(): void {}\n")).toEqual([]);
    expect(messages("/** Repository root; every path is relative to it. */\nexport const root = 1;\n")).toEqual([]);
  });

  it("judges no TSDoc above an unexported declaration or one indented inside a block", () => {
    expect(messages("export function a(): void {\n  /** The root. */\n  const root = 1;\n}\n")).not.toContain(
      "`root` — the TSDoc spells the export's name back, which the comment budget has no room for",
    );
  });

  it("fails a method gloss whose words reduce to the method's name and the verb it performs", () => {
    expect(messages(field("/** Draws page furniture. */", "furniture(kind: PdfArtifact, draw: () => void): void;"))).toEqual([
      "`furniture` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
  });

  it("fails a gloss whose words only restate the declared type, plural or singular", () => {
    expect(messages(field("/** The elements this one contains. */", "children?: readonly PdfElement[] | undefined;"))).toEqual([
      "`children` — the gloss restates the declared type, which the comment budget has no room for",
    ]);
  });

  it("passes a filter gloss whose added word is the fact the name lacks", () => {
    expect(messages(field("/** Only detectors at this level. */", 'readonly level?: RgDetector["level"];'))).toEqual([]);
  });

  it("judges no control-flow keyword as a member", () => {
    expect(messages("export function a(x: boolean): void {\n  /** The guard. */ if (x) return;\n}\n")).not.toContain(
      "`if` — the gloss spells the field name back, which the comment budget has no room for",
    );
  });

  it("reads past the visibility tags, which are markers rather than words", () => {
    expect(messages(field("/** Repository root. @internal */", "root: string;"))).toEqual([
      "`root` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
  });
});

describe("validateCommentBudget() — §5f, one gloss per member", () => {
  const doubled = (name: string): string =>
    `\`//\` beside the TSDoc gloss on \`${name}\` — one symbol earns one gloss, which the comment budget counts across both`;

  it("fails a `//` run directly above a member's TSDoc gloss, at the run's first line", () => {
    const source =
      "export interface Props {\n  // Required: a dot carries its meaning in color,\n  // and an unnamed image announces nothing.\n  /** Accessible name for what the dot reports. */\n  label: string;\n}\n";
    expect(validateCommentBudget("src/a.ts", source).map((finding) => [finding.line, finding.message])).toEqual([[2, doubled("label")]]);
  });

  it("passes a `//` above a member with no gloss, and one a blank line parts from the gloss", () => {
    expect(messages("export interface Props {\n  // Required by the wire format.\n  label: string;\n}\n")).toEqual([]);
    expect(
      messages(
        "export interface Props {\n  // Required by the wire format.\n\n  /** Accessible name for what the dot reports. */\n  label: string;\n}\n",
      ),
    ).toEqual([]);
  });

  it("leaves a `//` above a top-level export's TSDoc to the inline-why budget", () => {
    expect(
      messages('// The platform rewrites this header at the edge.\n/** The header a request is traced by. */\nexport const TRACE = "x-trace";\n'),
    ).toEqual([]);
  });
});

describe("validateCommentBudget() — TSDoc on a re-export", () => {
  it("fails TSDoc on a re-export of several symbols or of a whole module, which documents no one of them", () => {
    expect(messages('/** Server utilities for `pkg/htmx`. @public */\n\nexport { createHxAttrs, hxBoost } from "./htmx-attrs";\n')).toEqual([
      "TSDoc on a re-export list, which documents no one symbol — the comment budget permits TSDoc only on an exported symbol",
    ]);
    expect(messages('/** Everything. */\nexport * from "./a";\n')).toEqual([
      "TSDoc on a re-export list, which documents no one symbol — the comment budget permits TSDoc only on an exported symbol",
    ]);
  });

  it("passes TSDoc on a re-export of one symbol, which documents that symbol", () => {
    expect(messages('/** Result of a validation pass. @public */\nexport type { ValidationResult } from "../result/types";\n')).toEqual([]);
  });

  it("passes TSDoc on a local export list's own declaration", () => {
    expect(messages("/** The answer. */\nconst a = 1;\nexport { a };\n")).toEqual([]);
  });
});

describe("validateCommentBudget() — a `//` summary on an unexported helper", () => {
  const refused = (name: string): string =>
    `\`//\` on \`${name}\`, which is not exported — the comment budget permits a summary only on an exported symbol`;

  it("fails a `//` run directly above an unexported function, at the run's first line", () => {
    const result = validateCommentBudget("src/a.ts", "const a = 1;\n// Parses the header.\n// Then checks it.\nfunction parse(): void {}\n");

    expect(result.map((finding) => [finding.line, finding.message])).toEqual([[2, refused("parse")]]);
  });

  it("fails one above an unexported arrow-function constant", () => {
    expect(messages("// Doubles it.\nconst double = (n: number): number => n * 2;\n")).toEqual([refused("double")]);
    expect(messages("// Waits.\nconst wait = async (): Promise<void> => {};\n")).toEqual([refused("wait")]);
  });

  it("passes a `//` above an exported function, a value constant, or a helper it does not touch", () => {
    expect(messages("// The platform rewrites this.\nexport function parse(): void {}\n")).toEqual([]);
    expect(messages("// The platform rewrites this.\nconst parse = (): void => {};\nexport default parse;\n")).toEqual([]);
    expect(messages("// The platform rewrites this.\nconst LIMIT = 4;\n")).toEqual([]);
    expect(messages("// The platform rewrites this.\n\nfunction parse(): void {}\n")).toEqual([]);
    expect(messages("function parse(): void {\n  // The platform rewrites this.\n  return;\n}\n")).toEqual([]);
  });

  it("passes a helper inside a curation region", () => {
    const source = "// feature:showcase:begin\nfunction helper(): number {\n  return 1;\n}\n// feature:showcase:end\nexport const x = helper();\n";
    expect(messages(source)).toEqual([]);
  });

  it("passes a helper whose only comment is a tooling directive", () => {
    expect(messages("// eslint-disable-next-line no-unused-vars\nfunction parse(): void {}\n")).toEqual([]);
  });

  it("fails a `//` above an unexported function at its own line, whether a lint directive stands between or not", () => {
    for (const between of ["", "// eslint-disable-next-line no-unused-vars\n"]) {
      const result = validateCommentBudget("src/a.ts", `// Parses the header.\n${between}function parse(): void {}\n`);
      expect(result.map((finding) => [finding.line, finding.message])).toEqual([[1, refused("parse")]]);
    }
  });

  it("passes a `//` a blank line parts from the lint directive above an unexported function", () => {
    expect(messages("// The platform rewrites this.\n\n// eslint-disable-next-line no-unused-vars\nfunction parse(): void {}\n")).toEqual([]);
  });
});

describe("validateCommentBudget() — an inventory count", () => {
  it("fails a definite count of what exists", () => {
    expect(messages("// the five reads a model is built from\nconst a = 1;\n")).toEqual([
      "inventory count `the five reads` — a comment records that a thing exists, not how many",
    ]);
  });

  it("passes a count carried by a spec citation", () => {
    expect(messages("// RFC 5869 Appendix A, the three SHA-256 cases\nconst a = 1;\n")).toEqual([]);
  });

  it("passes a count carried by a unit", () => {
    expect(messages("// two variant bits in octet 8\nconst a = 1;\n")).toEqual([]);
  });

  it("passes a count that is a rule of the thing, not a tally of it", () => {
    expect(messages("// gets its full three guesses\nconst a = 1;\n")).toEqual([]);
    expect(messages("// all four arrow keys\nconst a = 1;\n")).toEqual([]);
    expect(messages("// its four fixed parts\nconst a = 1;\n")).toEqual([]);
  });

  it("passes a count the comment immediately enumerates", () => {
    expect(messages("// the four states — populated, empty, loading and failed\nconst a = 1;\n")).toEqual([]);
  });

  it("fails a count with modifier words between it and its noun", () => {
    expect(messages("// The four shipped schemes, in order.\nconst a = 1;\n")).toEqual([
      "inventory count `The four shipped schemes` — a comment records that a thing exists, not how many",
    ]);
  });

  it("fails a count with three modifier words between it and its noun", () => {
    expect(messages("/** The seven ratified presentational prop names. */\nexport const a = 1;\n")).toEqual([
      "inventory count `The seven ratified presentational prop names` — a comment records that a thing exists, not how many",
    ]);
  });

  it("fails a count followed by a clause, which is not the items", () => {
    expect(messages("// the four stores, so no method can lie\nconst a = 1;\n")).toEqual([
      "inventory count `the four stores` — a comment records that a thing exists, not how many",
    ]);
  });

  it("passes a modified count the comment immediately enumerates", () => {
    expect(messages("// the four shipped schemes — light, dark, dim and contrast\nconst a = 1;\n")).toEqual([]);
  });

  it("judges a block comment by the same rule", () => {
    expect(messages("/** Resolves the five reads. */\nexport const a = 1;\n")).toEqual([
      "inventory count `the five reads` — a comment records that a thing exists, not how many",
    ]);
  });
});

describe("validateCommentBudget() — the license allowance", () => {
  const header = "// Adapted from upstream (MIT, Copyright (c) upstream)\n// itself after another (ISC)\n// https://example.test/upstream\n";

  it("waives the run cap for the leading run when the file is listed", () => {
    expect(messages(`${header}const a = 1;\n`, true)).toEqual([]);
  });

  it("holds the same run when it is not", () => {
    expect(messages(`${header}const a = 1;\n`)).toEqual(["3 comment lines in one run — the comment budget caps an inline why at two"]);
  });

  it("waives the leading run alone — a later one is prose, listed or not", () => {
    expect(messages(`${header}const a = 1;\n// one\n// two\n// three\n`, true)).toEqual([
      "3 comment lines in one run — the comment budget caps an inline why at two",
    ]);
  });
});

describe("validateCommentBudget() — the rule each finding reports under", () => {
  const rules = (source: string) => validateCommentBudget("src/a.ts", source).map((finding) => finding.rule);
  const ledgerId = ["feat", "261121", "07"].join("-");

  it("reports a comment over the budget's size or tags under the budget rule", () => {
    expect(rules("/** One.\n *  Two.\n */\nexport const a = 1;\n")).toEqual(["code-rules-comment-budget"]);
    expect(rules("/** Renders. @example */\nexport const a = 1;\n")).toEqual(["code-rules-comment-budget"]);
    expect(rules("const a = 1;\n/* one\n   two\n   three */\n")).toEqual(["code-rules-comment-budget"]);
    expect(rules("// one\n// two\n// three\nconst a = 1;\n")).toEqual(["code-rules-comment-budget"]);
  });

  it("reports a test-intent comment under the budget rule", () => {
    expect(validateCommentBudget("src/a.test.ts", '// why\nit("n", () => {});\n').map((finding) => finding.rule)).toEqual([
      "code-rules-comment-budget",
    ]);
  });

  it("reports a gloss that spells the field back under the field-gloss rule", () => {
    expect(rules("export interface Options {\n  /** Repository root. */ root: string;\n}\n")).toEqual(["code-rules-field-gloss"]);
  });

  it("reports a ledger id in a comment under the forbidden-comment rule", () => {
    expect(rules(`// see ${ledgerId}\nconst a = 1;\n`)).toEqual(["code-rules-comment-forbidden"]);
  });
});
