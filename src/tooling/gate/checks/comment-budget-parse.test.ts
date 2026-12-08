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

  // The regex holds three backticks, so a lexer blind to regex literals opens a template on the odd one.
  it("opens no template literal on a backtick inside a regex", () => {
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
    expect([only("// oxlint-disable-next-line no-explicit-any"), only("/* oxlint-disable */")].map(isToolingDirective)).toEqual([true, true]);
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
    expect(messages("/** Renders. @internal */\nexport function render(): void {}\n")).toEqual([]);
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
    expect(messages("/** One. @public */\nexport const one = 1;\n/** Two. @internal */\nexport const two = 2;\n")).toEqual([]);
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

    expect(messages(source)).toEqual(["3 consecutive `//` lines — the comment budget caps an inline why at two"]);
    expect(lines(source)).toEqual([2]);
  });

  it("counts only comments that own their line, so three trailing notes are three whys", () => {
    expect(messages("const a = 1; // one\nconst b = 2; // two\nconst c = 3; // three\n")).toEqual([]);
  });

  it("breaks a run on a directive, which is not prose the reader pays for", () => {
    expect(messages("// one\n// two\n// oxlint-disable-next-line no-explicit-any\n// three\n// four\n")).toEqual([]);
  });

  it("passes a two-line why directly under a `/// <reference>`, which does not join the run", () => {
    expect(
      messages('/// <reference path="./worker.d.ts" />\n// The runtime types come from the pool,\n// not from the package.\nconst a = 1;\n'),
    ).toEqual([]);
  });

  it("passes a two-line block-form why, and fails a three-line one", () => {
    expect(messages("/* one\n   two */\nconst a = 1;\n/* one\n   two\n   three */\nconst b = 2;\n")).toEqual([
      "inline why spans 3 lines — the comment budget caps one at two",
    ]);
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
    expect(messages(field("/** The maximum bytes. */", "maxBytes?: number;"))).toEqual([]);
    expect(messages(field("/** Max bytes. */", "maxBytes?: number;"))).toEqual([
      "`maxBytes` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
  });

  it("judges a field, not an export — a declaration is not a property signature", () => {
    expect(messages("/** Repository root. */\nexport const root = 1;\n")).toEqual([]);
  });

  it("reads past the visibility tags, which are markers rather than words", () => {
    expect(messages(field("/** Repository root. @internal */", "root: string;"))).toEqual([
      "`root` — the gloss spells the field name back, which the comment budget has no room for",
    ]);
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
    expect(messages(`${header}const a = 1;\n`)).toEqual(["3 consecutive `//` lines — the comment budget caps an inline why at two"]);
  });

  it("waives the leading run alone — a later one is prose, listed or not", () => {
    expect(messages(`${header}const a = 1;\n// one\n// two\n// three\n`, true)).toEqual([
      "3 consecutive `//` lines — the comment budget caps an inline why at two",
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

  it("reports a gloss that spells the field back under the field-gloss rule", () => {
    expect(rules("export interface Options {\n  /** Repository root. */ root: string;\n}\n")).toEqual(["code-rules-field-gloss"]);
  });

  it("reports a ledger id in a comment under the forbidden-comment rule", () => {
    expect(rules(`// see ${ledgerId}\nconst a = 1;\n`)).toEqual(["code-rules-comment-forbidden"]);
  });
});
