import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { worktreeFixture } from "../../cli/worktree.fixture";
import {
  findClosingBracket,
  maskComments,
  maskSourceComments,
  blankSourceLiterals,
  collectFiles,
  collectSource,
  endOfCssString,
  endOfRegex,
  endOfString,
  isExcludedBy,
  findStylesheetComments,
  isTestSource,
  listDirectories,
  listFiles,
  resolveModuleFile,
  resolveSources,
  extractStringLiterals,
  extractPlacedStringLiterals,
  findLineAtIndex,
  unresolvedSourceEntries,
} from "./source-scan";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("findClosingBracket() — the bracket it closes", () => {
  const balanced: { source: string; label: string }[] = [
    { source: "cn(a)", label: "a flat call" },
    { source: "cn(f(g()))", label: "nested calls" },
    { source: `cn("(")`, label: "an unmatched paren inside a double-quoted string" },
    { source: "cn(')')", label: "an unmatched paren inside a single-quoted string" },
    { source: "cn(`(`)", label: "an unmatched paren inside a template" },
    { source: 'cn("\\")")', label: "an escaped quote before a paren" },
    { source: "cn(`${f(')')}`)", label: "a nested call inside an interpolation" },
    { source: "cn(`${{ a: 1 }}`)", label: "a nested brace inside an interpolation" },
    { source: "{ a }", label: "a brace span" },
    { source: '{ cn("}") }', label: "an unmatched brace inside a string" },
    { source: 'cn(/\\)/, "a")', label: "an unmatched closing paren inside a regex" },
    { source: 'cn(/\\(/, "a")', label: "an unmatched opening paren inside a regex" },
    { source: "{ re: /[}]/g }", label: "an unmatched brace inside a regex class" },
    { source: "cn(a / b, c / d)", label: "division, which opens no regex" },
  ];

  for (const { source, label } of balanced) {
    it(`closes ${label}: ${source}`, () => {
      expect(findClosingBracket(source, source.indexOf(source.startsWith("{") ? "{" : "("))).toBe(source.length - 1);
    });
  }

  const unbalanced: { source: string; open: number; label: string }[] = [
    { source: 'cn("a", "b"', open: 2, label: "a call that never closes" },
    { source: "{ a ", open: 0, label: "a brace that never closes" },
    { source: 'cn("a', open: 2, label: "a string that never closes" },
    { source: "cn(`${a`)", open: 2, label: "an interpolation that never closes" },
  ];

  for (const { source, open, label } of unbalanced) {
    it(`returns -1 for ${label}: ${source}`, () => {
      expect(findClosingBracket(source, open)).toBe(-1);
    });
  }

  it("returns -1 when the index names no opening bracket", () => {
    expect(findClosingBracket("cn(a)", 0)).toBe(-1);
  });
});

describe("endOfString() — the index just past a literal", () => {
  const closed: { label: string; literal: string }[] = [
    { label: "a double-quoted string holding an escaped quote", literal: String.raw`"a\"b"` },
    { label: "a template whose substitution holds a closing brace in a string", literal: '`x${ "}" }y`' },
  ];

  for (const { label, literal } of closed) {
    it(`closes ${label}`, () => {
      expect(endOfString(`${literal} + rest`, 0)).toBe(literal.length);
    });
  }

  it("returns -1 for a string that never closes", () => {
    expect(endOfString('"abc + rest', 0)).toBe(-1);
  });
});

describe("endOfCssString() — where a stylesheet string ends", () => {
  it("returns the index just past the closing quote", () => {
    expect(endOfCssString(`'a\\'b'; rest`, 0)).toBe(6);
  });

  it("returns the index of an unescaped newline, which ends a bad string", () => {
    expect(endOfCssString('"abc\n}', 0)).toBe(4);
  });

  it("continues past an escaped newline", () => {
    expect(endOfCssString('"a\\\nb"; rest', 0)).toBe(6);
  });

  it("returns -1 for a string still open at end of file", () => {
    expect(endOfCssString('"abc', 0)).toBe(-1);
  });
});

describe("endOfRegex() — the index just past a regex literal and its flags", () => {
  const closed: { label: string; literal: string }[] = [
    { label: "a regex whose class holds a slash", literal: "/[/]x/" },
    { label: "a regex holding an escaped slash", literal: String.raw`/a\/b/` },
    { label: "a regex with its flags", literal: "/ab/giu" },
  ];

  for (const { label, literal } of closed) {
    it(`closes ${label}`, () => {
      expect(endOfRegex(`${literal}.test(rest)`, 0)).toBe(literal.length);
    });
  }

  it("returns -1 for a regex a newline reaches before it closes", () => {
    expect(endOfRegex("/ab\ncd/", 0)).toBe(-1);
  });
});

describe("maskComments() — block comments only", () => {
  it("replaces the comment body with spaces and keeps the length", () => {
    expect(maskComments("a /* hi */ b")).toBe("a          b");
  });

  it("keeps the newlines inside a multi-line comment", () => {
    expect(maskComments("a\n/* one\ntwo */\nb").split("\n")).toEqual(["a", "      ", "      ", "b"]);
  });

  it("leaves a // alone, which is not a comment in CSS", () => {
    expect(maskComments('.a { background: url("//cdn.test/x.png"); }')).toBe('.a { background: url("//cdn.test/x.png"); }');
  });

  it("leaves a /* inside a CSS string alone", () => {
    expect(maskComments('.a::after { content: "/*"; color: red; }')).toBe('.a::after { content: "/*"; color: red; }');
  });

  it('keeps the code after a `"` string a newline ended, blanking only the real comment', () => {
    expect(maskComments('.a { content: "x /* y\n}\n/* real */\n')).toBe(`.a { content: "x /* y\n}\n${" ".repeat(10)}\n`);
  });
});

describe("findStylesheetComments() — block comments only", () => {
  it("finds each block with its offsets and opening line", () => {
    expect(findStylesheetComments("/* one */\n.a { color: red; }\n/* two\n   lines */\n")).toEqual([
      { kind: "block", start: 0, end: 9, line: 1, text: "/* one */" },
      { kind: "block", start: 29, end: 47, line: 3, text: "/* two\n   lines */" },
    ]);
  });

  it("opens no `//` comment in a `url(//…)`", () => {
    expect(findStylesheetComments(".a { background: url(//cdn.test/x.png); }\n")).toEqual([]);
  });

  it("opens no comment on the `/**` inside a quoted `@source` glob", () => {
    expect(findStylesheetComments('@source not "./**/*.{test,stories}.*";\n')).toEqual([]);
  });

  it('ends a `"` string at an unescaped newline, so a `/*` inside it opens no comment and the next real comment is found', () => {
    expect(findStylesheetComments('.a { content: "x /* y\n}\n/* real */\n')).toEqual([
      { kind: "block", start: 24, end: 34, line: 3, text: "/* real */" },
    ]);
  });

  it("reads a backtick as no string delimiter, so a comment between two backticks is found", () => {
    expect(findStylesheetComments(".a { --open: `; }\n/* real */\n.b { --close: `; }\n")).toEqual([
      { kind: "block", start: 18, end: 28, line: 2, text: "/* real */" },
    ]);
  });
});

describe("maskSourceComments() — what it blanks", () => {
  it("blanks a block comment", () => {
    expect(maskSourceComments('const a = /* cn("x") */ 1;')).toBe(`const a = ${" ".repeat(13)} 1;`);
  });

  it("blanks a whole-line // comment, indent kept", () => {
    expect(maskSourceComments('  // cn("x")\nconst a = 1;')).toBe("            \nconst a = 1;");
  });

  it("leaves a // inside a string alone", () => {
    expect(maskSourceComments('const u = "https://example.com";')).toBe('const u = "https://example.com";');
  });

  it("blanks a trailing // comment, the code before it kept", () => {
    expect(maskSourceComments("const a = 1; // a note")).toBe(`const a = 1; ${" ".repeat(9)}`);
  });

  it("blanks a trailing comment holding an apostrophe", () => {
    expect(maskSourceComments(`const a = 1; // don't\nconst b = 2;`)).toBe(`const a = 1; ${" ".repeat(8)}\nconst b = 2;`);
  });

  it("blanks a trailing comment holding a URL, its :// included", () => {
    expect(maskSourceComments("const a = 1; // see https://x.test/y")).toBe(`const a = 1; ${" ".repeat(23)}`);
  });

  it("leaves a URL string alone on a line that also carries a trailing comment", () => {
    expect(maskSourceComments('const u = "https://example.com"; // a note')).toBe(`const u = "https://example.com"; ${" ".repeat(9)}`);
  });

  it("reads an apostrophe in JSX text as data, so the comment after it still blanks", () => {
    expect(maskSourceComments("<p>don't</p> // a note")).toBe(`<p>don't</p> ${" ".repeat(9)}`);
  });

  it("leaves a /* inside a string alone, so the code after it survives", () => {
    const source = 'const a = "/* opener";\nconst b = "closer */";\nconst c = 1;';

    expect(maskSourceComments(source)).toBe(source);
  });

  it("blanks the real comment that follows a /*-bearing string literal", () => {
    const source = 'const a = "/* opener";\n/* gone */\nconst c = 1;';

    expect(maskSourceComments(source)).toBe(`const a = "/* opener";\n${" ".repeat(10)}\nconst c = 1;`);
  });

  it("blanks an unterminated block comment to the end", () => {
    expect(maskSourceComments("const a = 1;\n/* never closed")).toBe(`const a = 1;\n${" ".repeat(15)}`);
  });

  it("preserves every byte offset and the line count", () => {
    const source = 'const a = 1;\n  // a comment\n/* two\n   lines */\nconst b = "x";\n';
    const blanked = maskSourceComments(source);

    expect(blanked.length).toBe(source.length);
    expect(blanked.split("\n").length).toBe(source.split("\n").length);
    expect(blanked.indexOf('const b = "x";')).toBe(source.indexOf('const b = "x";'));
  });
});

describe("blankSourceLiterals() — what it blanks beyond comments", () => {
  it("blanks a string's body and keeps its quotes", () => {
    expect(blankSourceLiterals('const a = "import.meta.main";')).toBe(`const a = "${" ".repeat(16)}";`);
  });

  it("blanks a template's body across lines and keeps its backticks", () => {
    expect(blankSourceLiterals("const a = `x\n(`;")).toBe("const a = ` \n `;");
  });

  it("blanks a regex's pattern and keeps its slashes and flags", () => {
    expect(blankSourceLiterals("const re = /[(]/g;")).toBe("const re = /   /g;");
  });

  it("blanks comments as maskSourceComments does", () => {
    expect(blankSourceLiterals("const a = 1; // ( note")).toBe(`const a = 1; ${" ".repeat(9)}`);
  });

  it("preserves every byte offset and the line count", () => {
    const source = 'const a = "x";\nconst re = /\\)/;\nconst t = `a\nb`;\n';
    const blanked = blankSourceLiterals(source);

    expect([blanked.length, blanked.split("\n").length]).toEqual([source.length, source.split("\n").length]);
  });

  it("blanks a template's chunks and leaves its interpolation code and that code's quotes visible", () => {
    expect(blankSourceLiterals('const a = `x ${f("y")} z`;')).toBe('const a = `  ${f(" ")}  `;');
  });
});

describe("extractStringLiterals() — the literals a class check reads", () => {
  it("reads a quoted literal with the line it opens on", () => {
    expect(extractStringLiterals('const a = 1;\nconst BASE = "flex gap-2";')).toEqual([{ line: 2, text: "flex gap-2" }]);
  });

  it("reads both single and double quotes", () => {
    expect(extractStringLiterals(`const a = 'flex'; const b = "gap-2";`)).toEqual([
      { line: 1, text: "flex" },
      { line: 1, text: "gap-2" },
    ]);
  });

  it("cuts a template's interpolation out and keeps the chunks either side", () => {
    expect(extractStringLiterals("const a = `flex ${cls} gap-2`;")).toEqual([
      { line: 1, text: "flex " },
      { line: 1, text: " gap-2" },
    ]);
  });

  it("reads nothing out of a comment", () => {
    expect(extractStringLiterals('// const BASE = "flex gap-2";')).toEqual([]);
    expect(extractStringLiterals('/* const BASE = "flex gap-2"; */')).toEqual([]);
  });

  it("keeps an apostrophe in prose from swallowing the rest of the file", () => {
    expect(extractStringLiterals(`// don't\nconst BASE = "flex";`)).toEqual([{ line: 2, text: "flex" }]);
  });

  it("opens no template on a backtick inside a regex, so the literals after it are still read", () => {
    expect(extractStringLiterals('const re = /`/;\nconst BASE = "flex gap-2";\nconst a = `px-2`;')).toEqual([
      { line: 2, text: "flex gap-2" },
      { line: 3, text: "px-2" },
    ]);
  });

  it("opens no string on a quote inside a regex, so the literal after it is still read", () => {
    expect(extractStringLiterals('const re = /"/; const BASE = "flex gap-2";')).toEqual([{ line: 1, text: "flex gap-2" }]);
    expect(extractStringLiterals("const re = /'/; const BASE = 'flex gap-2';")).toEqual([{ line: 1, text: "flex gap-2" }]);
  });

  it("returns no regex body as a literal", () => {
    expect(extractStringLiterals("const re = /flex/;")).toEqual([]);
  });

  it("reads the literals inside an interpolation, and a nested template does not end the outer one", () => {
    const source = 'const a = `btn ${on ? `bg-primary ${x}` : "bg-muted"} px-2`;';
    expect(extractStringLiterals(source).map((literal) => literal.text)).toEqual(["btn ", "bg-primary ", "", "bg-muted", " px-2"]);
  });

  it("keeps a `}` inside a regex in an interpolation from closing it", () => {
    const source = 'const a = `a ${s.replace(/}/g, "")} b`; const c = "gap-2";';
    expect(extractStringLiterals(source).map((literal) => literal.text)).toEqual(["a ", "", " b", "gap-2"]);
  });

  it("reads a regex opening an interpolation as a regex, backtick and all", () => {
    const source = 'const a = `${/`/.test(s) ? "x" : "y"} z`;';
    expect(extractStringLiterals(source).map((literal) => literal.text)).toEqual(["", "x", "y", " z"]);
  });

  it("keeps a `}` inside a string in an interpolation from closing it", () => {
    expect(extractStringLiterals('const a = `a ${"}"} b`;').map((literal) => literal.text)).toEqual(["a ", "}", " b"]);
  });

  it("closes an interpolation on its own `}`, not on one closing an object inside it", () => {
    expect(extractStringLiterals("const a = `a ${f({ k: { j: 1 } })} b`;").map((literal) => literal.text)).toEqual(["a ", " b"]);
  });

  it("keeps an escaped backtick inside the template", () => {
    expect(extractStringLiterals("const a = `x\\`y`;")).toEqual([{ line: 1, text: "x\\`y" }]);
  });

  it("reports a literal inside an interpolation on the line it opens on", () => {
    expect(extractStringLiterals('const a = `${on\n  ? "flex"\n  : "grid"}`;').filter((literal) => literal.text !== "")).toEqual([
      { line: 2, text: "flex" },
      { line: 3, text: "grid" },
    ]);
  });
});

describe("extractStringLiterals() and extractPlacedStringLiterals() — the opening line of each literal", () => {
  const many = Array.from({ length: 12 }, (_, i) => `const a${i} = "x${i}"; const b${i} = 'y${i}';`).join("\n");
  const sources: { label: string; source: string }[] = [
    { label: "more than 20 literals over more than 10 lines", source: many },
    { label: "a template spanning three lines, followed by a string", source: 'const t = `one\ntwo\nthree`;\nconst s = "after";' },
    { label: "a literal on line 1", source: '"first";\nconst x = 1;\nconst y = "third";' },
  ];

  it.each(sources)("gives each literal the line of its first character, for $label", ({ source }) => {
    const placed = extractPlacedStringLiterals(source);

    expect(placed.map(({ line }) => line)).toEqual(placed.map(({ start }) => findLineAtIndex(source, start)));
    expect(extractStringLiterals(source)).toEqual(placed.map(({ line, text }) => ({ line, text })));
  });

  it("reads the literals of the three-line template and the string after it on lines 1 and 4", () => {
    expect(extractStringLiterals('const t = `one\ntwo\nthree`;\nconst s = "after";')).toEqual([
      { line: 1, text: "one\ntwo\nthree" },
      { line: 4, text: "after" },
    ]);
  });

  it("numbers 24 literals over 12 lines, two to a line", () => {
    expect(extractPlacedStringLiterals(many).map(({ line }) => line)).toEqual(Array.from({ length: 24 }, (_, i) => Math.floor(i / 2) + 1));
  });
});

describe("collectFiles() — a gitignored path", () => {
  it("walks no file and no directory git ignores, and still walks a tracked file a pattern matches", () => {
    const root = worktreeFixture({ ".gitignore": "src/gen/\nsrc/*.local.ts\nsrc/kept.ts\n", "src/a.ts": "" });
    roots.push(root);
    writeFileSync(join(root, "src/b.local.ts"), "", "utf-8");
    mkdirSync(join(root, "src/gen"), { recursive: true });
    writeFileSync(join(root, "src/gen/types.ts"), "", "utf-8");
    writeFileSync(join(root, "src/kept.ts"), "", "utf-8");
    spawnSync("git", ["add", "-f", "src/kept.ts"], { cwd: root });

    expect(collectFiles(root, "src", (name) => name.endsWith(".ts"))).toEqual(["src/a.ts", "src/kept.ts"]);
  });
});

describe("collectFiles() — a symbolic link", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-collect-links-"));
  roots.push(root);

  beforeAll(() => {
    mkdirSync(join(root, "shared"), { recursive: true });
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "shared/one.ts"), "", "utf-8");
    symlinkSync(join(root, "shared"), join(root, "src/linked"));
    symlinkSync(join(root, "shared/one.ts"), join(root, "src/alias.ts"));
    symlinkSync(join(root, "src"), join(root, "src/loop"));
    symlinkSync(join(root, "missing.ts"), join(root, "src/broken.ts"));
  });

  it("walks a linked file and a linked directory under the link's own path, once around a cycle, past a broken link", () => {
    expect(collectFiles(root, "src", (name) => name.endsWith(".ts"))).toEqual(["src/alias.ts", "src/linked/one.ts"]);
  });

  it("lists a linked file as a file and a linked directory as a directory", () => {
    expect(listFiles(join(root, "src"), () => true)).toEqual(["alias.ts"]);
    expect(listDirectories(join(root, "src"))).toEqual(["linked", "loop"]);
  });
});

describe("collectFiles() — the order and spelling a finding inherits", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-collect-"));
  roots.push(root);

  beforeAll(() => {
    mkdirSync(join(root, "src/b/deep"), { recursive: true });
    mkdirSync(join(root, "src/a"), { recursive: true });
    for (const path of ["src/z.ts", "src/a/one.ts", "src/b/deep/two.ts", "src/a/skip.md"]) {
      writeFileSync(join(root, path), "", "utf-8");
    }
  });

  it("returns sorted, posix-separated, repo-relative paths", () => {
    expect(collectFiles(root, "src", (name) => name.endsWith(".ts"))).toEqual(["src/a/one.ts", "src/b/deep/two.ts", "src/z.ts"]);
  });

  it("returns nothing for a directory that does not exist, rather than throwing", () => {
    expect(collectFiles(root, "absent", () => true)).toEqual([]);
  });

  it("reads a single file named directly, and rejects one the filter declines", () => {
    expect(collectSource(root, "src/z.ts", (name) => name.endsWith(".ts"))).toEqual(["src/z.ts"]);
    expect(collectSource(root, "src/a/skip.md", (name) => name.endsWith(".ts"))).toEqual([]);
  });

  it("lists only the immediate entries, files and directories apart", () => {
    expect(listFiles(join(root, "src"), () => true)).toEqual(["z.ts"]);
    expect(listDirectories(join(root, "src"))).toEqual(["a", "b"]);
  });
});

describe("isExcludedBy() — the prefix boundary", () => {
  it("excludes the prefix itself and what sits beneath it", () => {
    expect(isExcludedBy("src/ui/design", ["src/ui/design"])).toBe(true);
    expect(isExcludedBy("src/ui/design/catalog.md", ["src/ui/design"])).toBe(true);
  });

  it("does not exclude a sibling whose name merely starts with the prefix", () => {
    expect(isExcludedBy("src/ui/designer/index.ts", ["src/ui/design"])).toBe(false);
  });

  it("excludes nothing when no prefix is given", () => {
    expect(isExcludedBy("src/ui/design", [])).toBe(false);
  });

  it("matches a `**`-led prefix at any depth, on whole segments only", () => {
    expect(isExcludedBy(".wrangler/tmp/a.ts", ["**/.wrangler"])).toBe(true);
    expect(isExcludedBy("tests/fixtures/db-schema/.wrangler/tmp/a.ts", ["**/.wrangler"])).toBe(true);
    expect(isExcludedBy("tests/fixtures/db-schema/.wranglerrc/a.ts", ["**/.wrangler"])).toBe(false);
    expect(isExcludedBy("tests/fixtures/not.wrangler/a.ts", ["**/.wrangler"])).toBe(false);
  });
});

describe("resolveSources() — the walk a `!` entry narrows", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-resolve-"));
  roots.push(root);

  beforeAll(() => {
    for (const path of ["src/a.ts", "src/skip/b.ts", "src/skipper/c.ts", "src/d.md"]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), "", "utf-8");
    }
  });

  it("returns every accepted file under the sources, sorted", () => {
    expect(resolveSources(root, ["src"], (name) => name.endsWith(".ts"))).toEqual(["src/a.ts", "src/skip/b.ts", "src/skipper/c.ts"]);
  });

  it("drops the subtree a `!` entry names, and only that subtree", () => {
    expect(resolveSources(root, ["src", "!src/skip"], (name) => name.endsWith(".ts"))).toEqual(["src/a.ts", "src/skipper/c.ts"]);
  });

  it("dedupes a file two sources both reach", () => {
    expect(resolveSources(root, ["src", "src/a.ts"], (name) => name.endsWith(".ts"))).toEqual(["src/a.ts", "src/skip/b.ts", "src/skipper/c.ts"]);
  });

  it("returns nothing when every source is excluded", () => {
    expect(resolveSources(root, ["src", "!src"], () => true)).toEqual([]);
  });

  it("drops every `.wrangler` bundle a `!**/` entry names, whichever fixture holds it", () => {
    const scratch = mkdtempSync(join(tmpdir(), "forge-wrangler-"));
    const bundle = "tests/fixtures/db-schema/.wrangler/tmp/bundle-x/entry.ts";
    try {
      for (const path of ["tests/fixtures/db-schema/worker.ts", bundle]) {
        mkdirSync(dirname(join(scratch, path)), { recursive: true });
        writeFileSync(join(scratch, path), "", "utf-8");
      }

      expect(resolveSources(scratch, ["tests"], (name) => name.endsWith(".ts"))).toContain(bundle);
      expect(resolveSources(scratch, ["tests", "!**/.wrangler"], (name) => name.endsWith(".ts"))).toEqual(["tests/fixtures/db-schema/worker.ts"]);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe("unresolvedSourceEntries() — the entry a walk would skip silently", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-unresolved-"));
  roots.push(root);
  const named = (sources: readonly string[], admits?: "directory" | "file or directory"): string[] =>
    unresolvedSourceEntries(root, sources, admits).map((finding) => finding.message);

  beforeAll(() => {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "README.md"), "", "utf-8");
  });

  it("accepts a directory however it resolves — bare, with a trailing `/`, or with a leading `./`", () => {
    expect(named(["src", "src/", "./src"])).toEqual([]);
  });

  it("names every entry that resolves to nothing, beside one that does", () => {
    expect(named(["src", "srcc", "lib/"])).toEqual([
      "`sources` entry `srcc` names no directory under the root",
      "`sources` entry `lib/` names no directory under the root",
    ]);
  });

  it("refuses a file where only a directory is walked, and accepts one where a file is", () => {
    expect(named(["README.md"])).toEqual(["`sources` entry `README.md` names no directory under the root"]);
    expect(named(["README.md", "docs"], "file or directory")).toEqual(["`sources` entry `docs` names no file or directory under the root"]);
  });

  it("judges no `!` exclusion, which narrows a walk rather than declaring one", () => {
    expect(named(["src", "!src/gone"])).toEqual([]);
  });
});

describe("resolveModuleFile() — the file a module path names", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-module-file-"));
  roots.push(root);

  beforeAll(() => {
    const files = [
      "src/a.ts",
      "src/view.tsx",
      "src/both.ts",
      "src/both.tsx",
      "src/dir/mod.ts",
      "src/ui/mod.tsx",
      "src/shadow.ts",
      "src/shadow/mod.ts",
      "src/indexed/index.ts",
      "src/indexed-ui/index.tsx",
      "src/barrelled/mod.ts",
      "src/barrelled/index.ts",
    ];
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "", "utf-8");
    }
  });

  const cases: { label: string; modulePath: string; expected: string | null }[] = [
    { label: "a `.ts` file", modulePath: "src/a", expected: "src/a.ts" },
    { label: "a `.tsx` file", modulePath: "src/view", expected: "src/view.tsx" },
    { label: "the `.ts` file where a `.tsx` sits beside it", modulePath: "src/both", expected: "src/both.ts" },
    { label: "a directory's `mod.ts` barrel", modulePath: "src/dir", expected: "src/dir/mod.ts" },
    { label: "a directory's `mod.tsx` barrel", modulePath: "src/ui", expected: "src/ui/mod.tsx" },
    { label: "the file over a same-named directory's barrel", modulePath: "src/shadow", expected: "src/shadow.ts" },
    { label: "a directory's `index.ts`", modulePath: "src/indexed", expected: "src/indexed/index.ts" },
    { label: "a directory's `index.tsx`", modulePath: "src/indexed-ui", expected: "src/indexed-ui/index.tsx" },
    { label: "the `mod.ts` barrel over an `index.ts` beside it", modulePath: "src/barrelled", expected: "src/barrelled/mod.ts" },
    { label: "nothing for a path naming no file", modulePath: "src/missing", expected: null },
  ];

  for (const { label, modulePath, expected } of cases) {
    it(`resolves ${label}`, () => {
      expect(resolveModuleFile(root, modulePath)).toBe(expected);
    });
  }
});

describe("isTestSource() — the one suffix list every check reads", () => {
  it("marks the six test suffixes and nothing that merely reads like one", () => {
    const cases = [
      "src/alpha/a.test.ts",
      "src/alpha/a.test.tsx",
      "src/alpha/a.browser.ts",
      "src/alpha/a.browser.tsx",
      "src/alpha/a.fixture.ts",
      "src/alpha/a.fixture.tsx",
      "src/alpha/a.ts",
      "src/alpha/a.tsx",
      "src/alpha/testing.ts",
      "src/alpha/browser.ts",
      "src/alpha/fixture.ts",
      "src/alpha/a-fixture.ts",
    ];

    expect(cases.map((path) => [path, isTestSource(path)])).toEqual([
      ["src/alpha/a.test.ts", true],
      ["src/alpha/a.test.tsx", true],
      ["src/alpha/a.browser.ts", true],
      ["src/alpha/a.browser.tsx", true],
      ["src/alpha/a.fixture.ts", true],
      ["src/alpha/a.fixture.tsx", true],
      ["src/alpha/a.ts", false],
      ["src/alpha/a.tsx", false],
      ["src/alpha/testing.ts", false],
      ["src/alpha/browser.ts", false],
      ["src/alpha/fixture.ts", false],
      ["src/alpha/a-fixture.ts", false],
    ]);
  });

  it("judges a bare filename the same as a repo-relative path, which is how the walkers call it", () => {
    expect(["a.fixture.ts", "a.ts"].map((name) => isTestSource(name))).toEqual([true, false]);
  });
});
