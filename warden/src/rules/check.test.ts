import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { gateFixtureRoot } from "../../../src/tooling/gate/checks/gate.fixture";
import { compileDetector, detectorReaches, compileGlobMatcher, buildRgArgv, matchRulePatterns } from "./check";
import type { CheckOptions } from "./check";
import { loadRegister } from "./load";
import type { RegisteredRule, RgDetector } from "./types";

const repoPath = resolve(import.meta.dir, "../../..");

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): string {
  const root = gateFixtureRoot(files, "warden-check-");
  roots.push(root);
  return root;
}

function rule(id: string, detector: Omit<RgDetector, "kind">): RegisteredRule {
  return {
    id,
    statement: `Never ${id}.`,
    detectors: [{ kind: "rg", ...detector }],
    origin: "repo",
    scope: ["libs"],
    rationale: { corpus: "project", path: "docs/R.md", section: "1", line: 3, chunk: "project:docs/R.md#1" },
    declaredIn: "config/rules.config.ts",
  };
}

describe("globMatcher", () => {
  it("matches a glob without a slash against the basename when including, and against any segment when excluding", () => {
    expect(compileGlobMatcher("*.test.ts*", "include")("src/a/b.test.tsx")).toBe(true);
    expect(compileGlobMatcher("*.test.ts*", "include")("src/a.test/b.ts")).toBe(false);
    expect(compileGlobMatcher("design", "exclude")("src/ui/design/x.md")).toBe(true);
  });

  it("anchors a glob with a slash at the root, `**/` matching zero or more directories", () => {
    expect(compileGlobMatcher("src/app/config.ts", "exclude")("src/app/config.ts")).toBe(true);
    expect(compileGlobMatcher("src/app/config.ts", "exclude")("lib/src/app/config.ts")).toBe(false);
    expect(compileGlobMatcher("**/*.mjs", "exclude")("a.mjs")).toBe(true);
    expect(compileGlobMatcher("**/*.mjs", "exclude")("src/x/a.mjs")).toBe(true);
    expect(compileGlobMatcher("src/testing/d1/*.ts", "exclude")("src/testing/d1/deep/a.ts")).toBe(false);
  });

  it("excludes everything under a directory an anchored glob names", () => {
    expect(compileGlobMatcher("src/client", "exclude")("src/client/a/b.ts")).toBe(true);
    expect(compileGlobMatcher("src/client/**", "exclude")("src/client/a.ts")).toBe(true);
  });

  it("reads `[!…]` as a negated class and `{a,b}` as alternatives", () => {
    expect(compileGlobMatcher("[!a]*.ts", "include")("b.ts")).toBe(true);
    expect(compileGlobMatcher("[!a]*.ts", "include")("a.ts")).toBe(false);
    expect(compileGlobMatcher("*.{ts,tsx}", "include")("x.tsx")).toBe(true);
    expect(compileGlobMatcher("*.{ts,tsx}", "include")("x.js")).toBe(false);
  });
});

describe("compileDetector", () => {
  it("refuses a lookaround without `pcre`, which rg's default engine rejects", () => {
    const result = compileDetector({ kind: "rg", pattern: "a(?!b)", paths: ["."], level: "fail" });
    expect(result).toEqual({ ok: false, error: "uses lookaround or a backreference without `pcre: true`" });
  });

  it("names the engine's complaint when the pattern does not compile", () => {
    const result = compileDetector({ kind: "rg", pattern: "a(", paths: ["."], level: "fail" });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toStartWith("does not compile — ");
  });

  it("compiles case-insensitively under `ignoreCase`", () => {
    const result = compileDetector({ kind: "rg", pattern: "host", paths: ["."], ignoreCase: true, level: "warn", triage: "t" });
    expect(result.ok && result.data.test("HOST")).toBe(true);
  });
});

describe("buildRgArgv", () => {
  it("spells the detector as the rg command it stands for", () => {
    const detector: RgDetector = {
      kind: "rg",
      pattern: "x(?=y)",
      paths: ["src/"],
      include: ["*.ts"],
      exclude: ["src/a/**"],
      pcre: true,
      ignoreCase: true,
      level: "fail",
    };
    expect(buildRgArgv(detector)).toEqual(["rg", "-n", "-P", "-i", "-e", "x(?=y)", "src/", "--glob", "*.ts", "--glob", "!src/a/**"]);
  });

  it("passes a pattern that opens with a dash as the pattern, never as a flag", () => {
    const root = fixture({ "src/a.ts": "// x -- see the note\nconst y = 1;\n" });
    const detector: RgDetector = { kind: "rg", pattern: String.raw`--\s*see`, paths: ["src/"], level: "warn" };
    const [, ...args] = buildRgArgv(detector);
    const rg = spawnSync("rg", ["--no-heading", "--with-filename", ...args], { cwd: root, encoding: "utf-8" });
    if (rg.error !== undefined) throw new Error(`this test runs ripgrep, and \`rg\` could not be started — install ripgrep: ${rg.error.message}`);
    expect([rg.status, rg.stdout.trim()]).toEqual([0, "src/a.ts:1:// x -- see the note"]);
  });
});

describe("detectorReaches", () => {
  it("needs a path, any include and no exclude to match", () => {
    const detector: RgDetector = { kind: "rg", pattern: "x", paths: ["src/"], include: ["*.ts"], exclude: ["src/gen/**"], level: "fail" };
    expect(detectorReaches(detector, "src/a.ts")).toBe(true);
    expect(detectorReaches(detector, "srcs/a.ts")).toBe(false);
    expect(detectorReaches(detector, "src/a.md")).toBe(false);
    expect(detectorReaches(detector, "src/gen/a.ts")).toBe(false);
  });

  it("anchors a path at the repository root, so warden's source needs its own path", () => {
    const detector: RgDetector = { kind: "rg", pattern: "x", paths: ["src/"], level: "warn" };
    expect(detectorReaches(detector, "warden/src/rules/check.ts")).toBe(false);
    expect(detectorReaches({ ...detector, paths: ["src/", "warden/src/"] }, "warden/src/rules/check.ts")).toBe(true);
  });

  it("reaches a hidden entry its path names, and skips one only a walk below the path reaches, as rg does", () => {
    const detector: RgDetector = { kind: "rg", pattern: "x", paths: [".oxlintrc.json", ".github/"], level: "warn" };
    expect(detectorReaches(detector, ".oxlintrc.json")).toBe(true);
    expect(detectorReaches(detector, ".github/workflows/ci.yml")).toBe(true);
    expect(detectorReaches(detector, ".github/.cache/x.yml")).toBe(false);
    expect(detectorReaches({ ...detector, paths: ["."] }, ".oxlintrc.json")).toBe(false);
    expect(detectorReaches({ ...detector, paths: ["src/"] }, "src/.hidden/a.ts")).toBe(false);
  });
});

describe("matchRulePatterns", () => {
  const FILES = {
    "src/a.ts": "const k = c.env.API_KEY;\nconst db = c.env.DB;\nok\n",
    "src/app/config.ts": "const k = c.env.API_KEY;\n",
    "src/blob.bin": "c.env.X\0",
  };
  const RAW_ENV = rule("raw-env", {
    pattern: String.raw`c\.env\.[A-Z_]+`,
    paths: ["src/"],
    exclude: ["src/app/config.ts"],
    level: "warn",
    triage: "a binding is fine",
  });
  const NEVER = rule("never-ok", { pattern: "^ok$", paths: ["src/"], level: "fail" });

  it("reports each matching line with its rule, level and match, each named rule once with its triage, and each text file it skips for a NUL byte, never a binary one", () => {
    const root = fixture(FILES);
    writeFileSync(resolve(root, "src/image.bin"), Uint8Array.of(0x63, 0x00, 0xff, 0xfe));
    const result = matchRulePatterns({ root, rules: [RAW_ENV, NEVER] });
    expect(result).toEqual({
      ok: true,
      data: {
        findings: [
          { rule: "raw-env", level: "warn", file: "src/a.ts", line: 1, match: "const k = c.env.API_KEY;" },
          { rule: "raw-env", level: "warn", file: "src/a.ts", line: 2, match: "const db = c.env.DB;" },
          { rule: "never-ok", level: "fail", file: "src/a.ts", line: 3, match: "ok" },
        ],
        rules: [
          { id: "raw-env", statement: "Never raw-env.", rationale: "project:docs/R.md#1", triage: "a binding is fine" },
          { id: "never-ok", statement: "Never never-ok.", rationale: "project:docs/R.md#1" },
        ],
        scanned: 2,
        skipped: ["src/blob.bin"],
        allowProblems: [],
      },
    });
  });

  describe("warden-allow markers", () => {
    const found = (files: Record<string, string>, ids?: readonly string[]) => {
      const result = matchRulePatterns({ root: fixture(files), rules: [RAW_ENV, NEVER], ...(ids === undefined ? {} : { ids }) });
      if (!result.ok) throw new Error(result.error);
      return {
        hits: result.data.findings.map((finding) => `${finding.rule} ${finding.file}:${finding.line}`),
        problems: result.data.allowProblems.map((problem) => `${problem.kind} ${problem.rule} ${problem.file}:${problem.line}`),
      };
    };

    it("drops a warn hit a reasoned marker covers on its own line, or alone on the line above, but not the line below a trailing one", () => {
      const source = [
        "const a = c.env.A; // warden-allow raw-env — a binding the schema cannot hold",
        "const b = c.env.B;",
        "  // warden-allow raw-env — read once at boot",
        "const d = c.env.D;",
        "const e = c.env.E;",
      ].join("\n");

      expect(found({ "src/a.ts": source })).toEqual({ hits: ["raw-env src/a.ts:2", "raw-env src/a.ts:5"], problems: [] });
    });

    it("takes `--` or `-` for the em dash, and the markdown, block and JSX comment forms", () => {
      const files = {
        "src/a.ts":
          "c.env.A; // warden-allow raw-env -- a reason\nc.env.B; // warden-allow raw-env - a reason\nc.env.C; /* warden-allow raw-env — a reason */\n",
        "src/b.tsx": "{/* warden-allow raw-env — a reason */}\n<p>{c.env.D}</p>\n",
        "src/c.md": "<!-- warden-allow raw-env — a reason -->\nc.env.E\n",
      };

      expect(found(files)).toEqual({ hits: [], problems: [] });
    });

    it("reads no marker in a markdown fence or code span, and still reads a comment marker outside code", () => {
      const files = {
        "docs/fence.md": "Write it like this:\n\n```ts\nconst x = 1; // warden-allow raw-env — shows the marker\n```\n",
        "docs/span.md": "Write `// warden-allow raw-env — shows the marker` on the line.\n",
        "src/d.md": "<!-- warden-allow raw-env — a reason -->\nc.env.F\n",
      };

      expect(found(files)).toEqual({ hits: [], problems: [] });
      expect(found({ "src/e.md": "<!-- warden-allow raw-env — nothing below -->\nclean\n" })).toEqual({
        hits: [],
        problems: ["orphan raw-env src/e.md:1"],
      });
    });

    it("fails a marker stating no reason, and keeps the hit it would have covered", () => {
      const source = "c.env.A; // warden-allow raw-env\nc.env.B; // warden-allow raw-env —\nc.env.C; // warden-allow raw-env because\n";

      expect(found({ "src/a.ts": source })).toEqual({
        hits: ["raw-env src/a.ts:1", "raw-env src/a.ts:2", "raw-env src/a.ts:3"],
        problems: ["no-reason raw-env src/a.ts:1", "no-reason raw-env src/a.ts:2", "no-reason raw-env src/a.ts:3"],
      });
    });

    it("fails a marker covering no warn hit of its rule — none there, a fail-level hit, or a rule the register does not hold", () => {
      const source = [
        "// warden-allow raw-env — nothing below",
        "clean",
        "// warden-allow never-ok — fail-level",
        "ok",
        "// warden-allow raw-envy — a typo",
        "c.env.A",
      ].join("\n");

      expect(found({ "src/a.ts": source })).toEqual({
        hits: ["raw-env src/a.ts:6", "never-ok src/a.ts:4"],
        problems: ["orphan raw-env src/a.ts:1", "orphan never-ok src/a.ts:3", "orphan raw-envy src/a.ts:5"],
      });
    });

    it("reads no pattern into a marker's own rule id or reason", () => {
      expect(found({ "src/a.ts": "clean // warden-allow raw-env — reads c.env.A\n" })).toEqual({
        hits: [],
        problems: ["orphan raw-env src/a.ts:1"],
      });
    });

    it("still tests the code after a closed marker, so a fail hit there is reported", () => {
      const source = "/* warden-allow raw-env — a reason */ok\n<!-- warden-allow raw-env — a reason -->c.env.A\n";

      expect(found({ "src/a.ts": source })).toEqual({ hits: ["never-ok src/a.ts:1"], problems: ["orphan raw-env src/a.ts:1"] });
    });

    it("fails, in a run no id or level narrows, a marker naming a rule with no rg detector, and one in a file no detector reaches", () => {
      const LINT_ONLY: RegisteredRule = {
        ...rule("lint-only", { pattern: "x", paths: ["src/"], level: "warn" }),
        detectors: [{ kind: "lint", key: "x/lint-only" }],
      };
      const root = fixture({
        "src/a.ts": "// warden-allow lint-only — the lint rule's own case\nx\n",
        "docs/b.md": "<!-- warden-allow raw-env — out of reach -->\nc.env.A\n",
      });
      const problems = (options: Partial<CheckOptions>) => {
        const result = matchRulePatterns({ root, rules: [RAW_ENV, NEVER, LINT_ONLY], ...options });
        return result.ok ? result.data.allowProblems.map((problem) => `${problem.kind} ${problem.rule} ${problem.file}:${problem.line}`) : [];
      };

      expect(problems({}).sort()).toEqual(["orphan lint-only src/a.ts:1", "orphan raw-env docs/b.md:1"]);
      expect([problems({ ids: ["raw-env"] }), problems({ level: "warn" })]).toEqual([[], []]);
    });

    it("judges no marker in a file every rg detector excludes, and still judges one only some exclude", () => {
      const excluding = (id: string, paths: string[], exclude: string[]) => rule(id, { pattern: "never", paths, exclude, level: "fail" });
      const root = fixture({ "src/plants.ts": "// warden-allow raw-env — a planted line\n" });
      const problems = (rules: RegisteredRule[]) => {
        const result = matchRulePatterns({ root, rules });
        return result.ok ? result.data.allowProblems.map((problem) => `${problem.kind} ${problem.file}`) : [result.error];
      };

      expect(problems([excluding("a", ["src/"], ["src/plants.ts"]), excluding("b", ["lib/"], ["src/**"])])).toEqual([]);
      expect(problems([excluding("a", ["src/"], ["src/plants.ts"]), excluding("b", ["lib/"], [])])).toEqual(["orphan src/plants.ts"]);
    });

    it("leaves a marker for a registered rule this run does not match unjudged", () => {
      expect(found({ "src/a.ts": "ok\n// warden-allow raw-env — nothing below\n" }, ["never-ok"])).toEqual({
        hits: ["never-ok src/a.ts:1"],
        problems: [],
      });
    });
  });

  it("checks only the named files, rules and level", () => {
    const root = fixture(FILES);
    const byFile = matchRulePatterns({ root, rules: [RAW_ENV, NEVER], files: ["src/app/config.ts"] });
    expect(byFile.ok && byFile.data.findings).toEqual([]);
    const byRule = matchRulePatterns({ root, rules: [RAW_ENV, NEVER], ids: ["never-ok"] });
    expect(byRule.ok && byRule.data.findings.map((finding) => finding.rule)).toEqual(["never-ok"]);
    const byLevel = matchRulePatterns({ root, rules: [RAW_ENV, NEVER], level: "fail" });
    expect(byLevel.ok && byLevel.data.findings.map((finding) => finding.rule)).toEqual(["never-ok"]);
  });

  it("resolves a `./`-prefixed and an absolute file to the same repository path", () => {
    const root = fixture(FILES);
    const plain = matchRulePatterns({ root, rules: [RAW_ENV, NEVER], files: ["src/a.ts"] });

    expect(plain.ok && plain.data.findings.length).toBe(3);
    expect(matchRulePatterns({ root, rules: [RAW_ENV, NEVER], files: ["./src/a.ts"] })).toEqual(plain);
    expect(matchRulePatterns({ root, rules: [RAW_ENV, NEVER], files: [resolve(root, "src/a.ts")] })).toEqual(plain);
  });

  it("refuses a file that does not exist, a directory, and a path outside the root", () => {
    const root = fixture(FILES);
    const refusal = (file: string) => matchRulePatterns({ root, rules: [RAW_ENV], files: [file] });

    expect(refusal("src/absent.ts")).toEqual({ ok: false, error: `\`src/absent.ts\` names no file under ${root}` });
    expect(refusal("src")).toEqual({ ok: false, error: `\`src\` names no file under ${root}` });
    expect(refusal("../elsewhere.ts")).toEqual({ ok: false, error: `\`../elsewhere.ts\` is not a file under ${root}` });
  });

  it("refuses a rule id the register does not hold", () => {
    expect(matchRulePatterns({ root: fixture(FILES), rules: [RAW_ENV], ids: ["nope"] })).toEqual({
      ok: false,
      error: "no registered rule is named `nope`",
    });
  });

  it("refuses a detector whose pattern does not compile, naming its rule", () => {
    const broken = rule("broken", { pattern: "a(?=b)", paths: ["."], level: "fail" });
    expect(matchRulePatterns({ root: fixture(FILES), rules: [broken] })).toEqual({
      ok: false,
      error: "rule `broken`'s pattern uses lookaround or a backreference without `pcre: true`",
    });
  });

  it("checks only files changed against a git ref, untracked ones included, under --diff", () => {
    const root = fixture({ "src/old.ts": "ok\n", "src/edited.ts": "fine\n" });
    const run = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf-8" });
    run("init", "-q");
    run("add", ".");
    run("-c", "maintenance.auto=false", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base");
    writeFileSync(resolve(root, "src/edited.ts"), "ok\n");
    writeFileSync(resolve(root, "src/new.ts"), "ok\n");

    const result = matchRulePatterns({ root, rules: [NEVER], diff: "HEAD" });
    expect(result.ok && result.data.findings.map((finding) => finding.file)).toEqual(["src/edited.ts", "src/new.ts"]);
    expect(matchRulePatterns({ root, rules: [NEVER], diff: "no-such-ref" }).ok).toBe(false);
  });

  it("checks a diff from a root below the repository's top level, naming files from that root", () => {
    const top = fixture({ "app/src/old.ts": "fine\n", "other/src/x.ts": "fine\n" });
    const run = (...args: string[]) => spawnSync("git", args, { cwd: top, encoding: "utf-8" });
    run("init", "-q");
    run("add", ".");
    run("-c", "maintenance.auto=false", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base");
    writeFileSync(resolve(top, "app/src/old.ts"), "ok\n");
    writeFileSync(resolve(top, "other/src/x.ts"), "ok\n");

    const result = matchRulePatterns({ root: resolve(top, "app"), rules: [NEVER], diff: "HEAD" });
    expect(result.ok && result.data.findings.map((finding) => finding.file)).toEqual(["src/old.ts"]);
  });
});

// One line that every registered pattern should find, and the decoys beside them a pattern must not.
const PLANTS = [
  "const key = c.env.API_KEY;",
  "const db = c.env.DB;",
  'const res = await fetch("https://api.example.com");',
  'import { mount } from "@y-core/forge/ui/client";',
  'import { x } from "./client.ts";',
  "<script>alert(1)</script>",
  "<script nonce={nonce}>boot()</script>",
  'expect(html).toContain("<p>");',
  "expect(list.includes(3)).toBe(true);",
  'const origin = request.headers.get("X-Forwarded-Host");',
  'const next = url.searchParams.get("next");',
  'return Response.redirect(url.searchParams.get("next") ?? "/", 303);',
  'headers.set("Location", `https://${request.headers.get("Host")}/`);',
  'const method = form.get("_method");',
  'const cls = "focus-visible:ring-2 disabled:opacity-50";',
  'import * as v from "valibot";',
  "import { object } from 'valibot';",
  'import { Headers } from "../http/mod";',
  'import { v } from "../validation/mod";',
  'const file = Bun.file("x");',
  'import { readFileSync } from "node:fs";',
  "const handle = setTimeout(tick, 10);",
  "  icon: ForgeIcon<string>;",
  "  icon?: ForgeIcon;",
  '    statement: "A surface shall prefer one radius.",',
  '  icon: ForgeIcon<"chevron-down">;',
  'authenticatorSelection: { userVerification: "preferred" },',
  "if (results.prf.enabled) return true;",
  'headers.set("Content-Disposition", "attachment");',
  'logger.info("request", { cookie: request.headers.get("Cookie") });',
  "  id INTEGER PRIMARY KEY AUTOINCREMENT,",
  "return { ok: true, data };",
  "const text = issues[0].message;",
  "const secretKey = root.dataset.secret;",
  "const ring = await importKeyRing([c.env.APP_KEY_A]);",
  'import { MatcherResourceError } from "@remix-run/route-pattern/match";',
  'import { deriveRecoveryCodesFromSecret } from "../factors/recovery-code-derivation";',
  "const field = csrfFieldCtx.get(c);",
  'const user = c.get("user");',
  "<a href={sanitizeUrl(next)}>Continue</a>",
  '  fontSrc: ["\'self\'", "https://fonts.gstatic.com"],',
  'app.use("*", createCors(options));',
  "rateLimits: { LOGIN: { limit: 5, period: 60 } },",
  ") STRICT, WITHOUT ROWID;",
  "const store = createKVStore(env.LOGS);",
  'const ring = await importKeyRing(["3e8f0241998536b82050a9b2cdb21c47ee4215e1bd4ec7a04ec2ad348757f370"]);',
  "const db = c.env.DB as unknown as D1Database;",
  'if (failure.message.includes("UNIQUE")) return err("taken");',
  "See [the source](../../src/a.ts) for the rule.",
  'bun test && echo "EXIT:$?"',
  "let current = null;",
  "const seen = new Map<string, number>();",
  "export function makeClient() {}",
  "// eslint-disable-next-line no-shadow -- see the note above",
  "  debugger; // eslint-disable-line",
  'logger.info("signed in", { email: user.email });',
  "logger.error(`failed for ${id}`);",
  "const store = resolveKVStore(c, { required: false });",
  'headers.set("Cache-Control", "public, max-age=60");',
  "return { ok: true, data };",
  'import { x } from "../node_modules/pkg/x.js";',
  "export function createWidget(config: WidgetConfig) {}",
  'import { expect } from "vitest";',
  '"bun-types": "1.0.0",',
  '"happy-dom": "1.0.0",',
  "expect(spy).toHaveBeenCalled();",
  'describe("a suite", () => {});',
  '"sinon": "1.0.0",',
  "steps.push(createTypeAwareLintStep({ sources }));",
  'import { x } from "@y-core/forge/src/http/mod";',
  '"forge": "https://codeload.github.com/y/forge/tar.gz/v1",',
  'expect(res.headers.get("x-frame-options")).toContain("DENY");',
  "expect(res.status).toBeLessThan(500);",
  'it.skip("slow", () => {});',
  'const origin = "http://localhost:8788";',
  'const origin = "https://auth.localhost:8790";',
  '"port": 8788,',
  "  port: 8788,",
  "  retries: 2,",
  'const key = "AKIAIOSFODNN7EXAMPLE";',
  '"deploy": "wrangler deploy --force",',
  '"deploy": "forge assets build && forge cf deploy",',
  "return c.env.ASSETS.fetch(request);",
  'const wasm = "node_modules/harfbuzzjs/dist/hb.wasm";',
  'const skip = (name: string) => name.endsWith(".test.ts");',
  'import type { Plugin } from "oxlint";',
  'const url = git(["remote", "get-url", "origin"]);',
  "return { ok: false, findings, summary };",
  'import { icons } from "@assets";',
  '"devDependencies": { "bun-types": "1.1.0" },',
  'preload = ["@happy-dom/global-registrator"]',
  'const track = getComputedStyle(el, "::-webkit-slider-runnable-track");',
  '/// <reference types="@cloudflare/workers-types" />',
  'spyOn(createFakeKV(), "put");',
  'import type { TestD1 } from "./mod";',
  '<div data-selected="true">',
  "<div data-state={JSON.stringify(state)}>",
  '<span data-tone="primary">',
  "const name = STATE_ATTRS[key];",
  'class={cn("field-chrome", "state-invalid", cls)}',
  '<div class={cn("p-4", "flex")} />',
  "class={cn(resolveButtonClasses({ tone }), cls)}",
  'class={cn(cls, "p-4")}',
  "window.turnstile.ready(render);",
  "openPopoverAt(popup, x, y, { afterPointerUp: true });",
  "announce(text, { channel: ANNOUNCE_TOAST_CHANNEL });",
  'document.addEventListener("htmx:finally:request", cancel);',
  'root.addEventListener("command", onCommand);',
  '<script src="https://unpkg.com/htmx.org@2"></script>',
  'document.body.addEventListener("htmx:error", cancel);',
  "<!-- rule:design-wrong-prefix -->",
  "<!-- rule:forge-ui-misplaced -->",
  '[data-slot="button"] { gap: 0; }',
  'Turnstile({ siteKey: "0x4AAAAAAA" });',
  'const FRAME = "inline-flex overflow-x-hidden";',
  "const parts = value.split(/\\s+/);",
  'import { Drawer } from "../core/drawer";',
  '<button data-on-click="toggle">',
  '<Dialog.Trigger shape="icon" class="size-8">',
  '<nav role="menubar">',
  '<main class="h-screen">',
  '<span class="text-sm leading-snug font-medium">',
  '"@radix-ui/colors": "3.0.0",',
  '<form data-scope="passkey" data-passkey-mode="registration">',
  "sql`UPDATE auth_factors SET failed_attempts = 0, last_verified_at = ${at}`",
  "const webhooks = createWebhookSigning({ secrets });",
  "const storage = createMemorySessionStorage();",
  "await Bun.sleep(1100);",
  '"./storage": "./src/storage/mod.ts",',
  '"./crypto/primitives": "./src/crypto/primitives/mod.ts",',
  'expect(href).toBe("/assets/main.3f9a2b1c.css");',
  'import { Resumable } from "../server/mod";',
  "A status colo\u0075r carries no meaning alone.",
  "// The header is normalised before the match.",
  "app.use(createSessionMiddleware(storage, cookie));",
  "  return markSafeHtml(`<p>${message}</p>`);",
  "  throw new Error(`Invalid environment: ${field}`);",
  "/** @deprecated Use createApp. */",
  '  target: c.req.query("target"),',
  '  return markSafeHtml(`<button hx-on:click="${handler}">go</button>`);',
  '  "hx-on:click"?: string | undefined;',
  '  sync: "closest form:abort",',
  "  if (isHxRequest(c)) return fragment;",
  "  schema: v.object({ name: v.string() }),",
  'app.use("*", createSecurityHeaders(options));',
  'app.use("/admin/*", createSecurityHeaders(options));',
  "app.use(createRateLimiter(options));",
  'app.use("*", createRateLimiter(options));',
  'app.use("/api/*", requireFormContentType());',
  'app.use("/api/*", validateD1Binding("DB"));',
  "  createKvLogChannel(env.LOGS_KV, { persistStack: true }),",
  '  minLevel: "debug",',
  "htmx.config.defaultSettleDelay = 200;",
  "@media (color-gamut: p3) {",
  '  script.setAttribute("data-nonce", nonce);',
  "    anchor-name: --forge-tooltip;",
  '<button {...(label !== undefined ? { "aria-label": label } : {})} />',
  "export default createApp<Bindings>({ config: appConfig });",
  'import { appConfig } from "../app/config";',
  '} from "../app/config";',
  '  "overrides": [',
  '    "@playwright/test": "^1.66.1",',
  '    "wrangler": "4.164.0",',
  'return { ok: false, reason: "timeout" };',
  "const contact = parsed.data as Contact;",
  'return createFragmentResponse(renderError("Please try again later."), 500);',
  '<section class="bg-(--color-blue-50) py-16">',
  '<div style="color: rgb(12, 34, 56)">',
  "export type FieldResult = { ok: true; data: string } | { ok: false; errors: string[] };",
  "export class ClientOptions {",
  'import { Select as CoreSelect } from "../core/select";',
  "export default function respond() {}",
  'logger.error("request failed", { requestId, stack: error.stack });',
  'const log = createLogger("app", { redact: "allow-unredacted-logs" });',
  "rg -n TODO src/file.{ts,tsx}",
  "const readout = root.querySelector(\"[data-slot~='slider-output']\");",
  "export async function saveContact(db: D1Database, form: FormData): Promise<void> {}",
  "if (signingKey) await verifyRequest(c);",
  'const tone = "bg-blue-500 text-white";',
  '    ".": "./src/mod.ts",',
  "    void flush(batch).catch(() => undefined);",
  'import steps from "../config/steps.config";',
  'await mock.module("./csrf", () => ({ verifyCsrfToken: () => true }));',
  'mock.module("node:child_process", () => ({ spawnSync }));',
  'spyOn(crypto.subtle, "verify").mockResolvedValue(true);',
  'const BROWSER_SET = { testDir: "tests/e2e", testMatch: "**/*.browser.ts" };',
  'import { expect, test } from "@playwright/test";',
  'expect(html).toBe("<td>O\'Brien & Associates</td>");',
  "reuseExistingServer: !process.env.CI,",
  'import { env } from "cloudflare:workers";',
  'url.protocol = "https:";',
  'secure: env.ENVIRONMENT === "production",',
  '"run_worker_first": true,',
  'const CARD = "rounded-[10px] border bg-card";',
  "  box-shadow: 0 1px 2px light-dark(var(--black-a3), var(--white-a2));",
  'const PANEL = "bg-red-50 dark:bg-red-950";',
  'const HEADER = "border-b border-field border-border px-4";',
  'const CARD = "rounded-lg border bg-card shadow-sm";',
  '<Spinner icon={AppIcon} size="sm" />',
  '<div class="w-14 shrink-0 has-[[data-slot~=navbar][open]]:w-64">',
  'const TEXTAREA_BASE = "field-sizing-content h-auto min-h-16 resize-y";',
  "  const node = document.getElementById(id);",
  "  onRefuse: (_c, refusal) => createJsonResponse({ reason: refusal.reason }, refusal.status),",
  'const field = "_csrf";',
  '    const doc = html`<html lang="en">',
  '  renderSuccess(message, { successAttr: c.req.query("marker") })',
  "  const url = await createSignedObjectUrl(ringOf(c.env.APP_KEY_A), base, key);",
  'import { defineLintRule } from "../report";',
  '  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);',
  '  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);',
  'import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";',
  "export async function verifyJws(token: string, key: CryptoKey): Promise<boolean> {",
  "  return ok({ id_token: signed, access_token: token });",
  '  const href = parseOtpauthTotpUri(form.get("uri") ?? "");',
  '  getLogger(c).info("called", { apiKey, displayName: user.name });',
  '  logger.info("seen", user.email);',
  "  signingKey && (await verifyRequest(c));",
  "  if (signingKey !== undefined) {",
  "  ...(isProduction ? { hsts: { maxAge: 1 } } : {}),",
  '  return createRedirectResponse(url.searchParams.get("after") ?? "/", 303);',
  '  const target = url.searchParams.get("callbackUrl");',
  '  const SESSION_SECRET = "d41d8cd98f00b204e9800998ecf8427e";',
  '  const auth = "github_pat_EvalPlant000000000000";',
].join("\n");

function materialise(glob: string): string {
  return glob
    .replace(/^\//, "")
    .replace(/\*\*$/, "deep/er/x.ts")
    .replaceAll("**", "deep/er")
    .replaceAll("*", "x")
    .replace(/\{([^,}]*)[^}]*\}/g, "$1")
    .replace(/\/$/, "/x.ts");
}

const NAMES_ONE_FILE = /^[^/]*\.[a-z]+$/;

function parityTree(detectors: readonly RgDetector[]): Record<string, string> {
  const files: Record<string, string> = {};
  const plantFile = (path: string): void => {
    files[path] = PLANTS;
  };
  const plantDir = (path: string): void => {
    const dir = path === "." ? "" : `${path.replace(/\/$/, "")}/`;
    for (const name of ["plant.ts", "nested/plant.tsx", "plant.test.ts", "plant.test.tsx", "plant.md", "plant.mjs", "plant.browser.ts"])
      plantFile(`${dir}${name}`);
  };
  for (const detector of detectors) {
    for (const path of detector.paths) (NAMES_ONE_FILE.test(path) ? plantFile : plantDir)(path);
    for (const glob of [...(detector.include ?? []), ...(detector.exclude ?? [])]) {
      const path = materialise(glob);
      const base = detector.paths[0]?.replace(/^\.$/, "") ?? "";
      const placed = path.includes("/") ? path : `${NAMES_ONE_FILE.test(base) ? "" : base}/${path}`.replace(/^\//, "");
      files[placed.endsWith("/x") ? `${placed}.ts` : placed] = PLANTS;
    }
  }
  return files;
}

describe("parity with rg", () => {
  const register = loadRegister({ root: repoPath, kind: "libs", trees: ["shared", "libs", "apps"] });
  const rules = register.ok ? register.data.filter((entry) => entry.detectors.some((detector) => detector.kind === "rg")) : [];

  it("finds the registered patterns to compare", () => {
    expect(register.ok).toBe(true);
    expect(rules.length).toBeGreaterThanOrEqual(15);
  });

  // One rg spawn per registered detector, several hundred of them. Measured at 2.9-3.0 s alone, 7.0-8.1 s in each of two
  // concurrent `verify:review` runs and 9.5-14.5 s in each of two concurrent `bun test --parallel` runs, so 60 s is 4x the worst.
  const RG_PARITY_TIMEOUT_MS = 60_000;

  it(
    "finds, per registered rg detector taken alone, exactly the lines rg finds over the same tree",
    () => {
      const detectors = rules.flatMap((entry) => entry.detectors.filter((detector): detector is RgDetector => detector.kind === "rg"));
      const saved = process.env.TMPDIR;
      const own = fixture({});
      process.env.TMPDIR = own;
      try {
        compareWithRg(detectors);
      } finally {
        if (saved === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = saved;
      }
    },
    RG_PARITY_TIMEOUT_MS,
  );

  function compareWithRg(detectors: readonly RgDetector[]): void {
    const root = fixture(parityTree(detectors));
    mkdirSync(dirname(resolve(root, "src/bin/x")), { recursive: true });
    writeFileSync(resolve(root, "src/bin/blob.ts"), `${PLANTS}\0`);

    const mismatches: string[] = [];
    let compared = 0;
    for (const entry of rules) {
      for (const detector of entry.detectors) {
        if (detector.kind !== "rg") continue;
        const [, ...args] = buildRgArgv(detector);
        const rg = spawnSync("rg", ["--no-heading", "--with-filename", ...args], { cwd: root, encoding: "utf-8" });
        expect(rg.error).toBeUndefined();
        const expected = rg.stdout
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => line.split(":").slice(0, 2).join(":").replace(/^\.\//, "").replaceAll("//", "/"))
          .sort();
        const swept = matchRulePatterns({ root, rules: [{ ...entry, detectors: [detector] }] });
        const actual = swept.ok ? swept.data.findings.map((finding) => `${finding.file}:${finding.line}`).sort() : [];
        if (expected.length === 0) mismatches.push(`${entry.id}: the fixture plants nothing rg finds, so parity proves nothing`);
        compared += expected.length;
        if (JSON.stringify(actual) !== JSON.stringify(expected))
          mismatches.push(`${entry.id}: rg ${JSON.stringify(expected)} vs warden ${JSON.stringify(actual)}`);
      }
    }
    expect(mismatches).toEqual([]);
    expect(compared).toBeGreaterThan(0);
  }
});

describe("narrowed detectors", () => {
  const register = loadRegister({ root: repoPath, kind: "libs", trees: ["shared", "libs", "apps"] });
  const registered = register.ok ? register.data : [];
  const rgDetectorsOf = (id: string): RgDetector[] =>
    registered.find((entry) => entry.id === id)?.detectors.filter((detector): detector is RgDetector => detector.kind === "rg") ?? [];
  const reports = (id: string, [file, line]: readonly [string, string]): boolean =>
    rgDetectorsOf(id).some((detector) => {
      const pattern = compileDetector(detector);
      return pattern.ok && detectorReaches(detector, file) && pattern.data.test(line);
    });

  const HELD_ELSEWHERE: readonly (readonly [string, string])[] = [
    ["forge-substring-markup", "lint"],
    ["forge-valibot-facade", "lint"],
    ["namespace-design-no-sibling-barrel", "lint"],
  ];

  it("holds the repository's warn-level excludes out of warn-level detectors only, so a fail-level one still reads a fixture app", () => {
    const fail = registered.flatMap((entry) =>
      entry.detectors.filter((detector): detector is RgDetector => detector.kind === "rg" && detector.level === "fail"),
    );
    const warn = rgDetectorsOf("forge-ui-one-radius")[0];

    expect(fail.filter((detector) => (detector.exclude ?? []).some((glob) => glob === "tests/fixtures/**" || glob === "*.node.mjs"))).toEqual([]);
    expect(
      rgDetectorsOf("forge-db-schema-by-specifier").some((detector) => detectorReaches(detector, "tests/fixtures/db-schema/config/db.config.ts")),
    ).toBe(true);
    expect(warn !== undefined && detectorReaches(warn, "tests/fixtures/workers-consumer/src/index.ts")).toBe(false);
  });

  for (const [id, kind] of HELD_ELSEWHERE) {
    it(`holds ${id} by its ${kind} detector alone, with no line pattern`, () => {
      const detectors = registered.find((entry) => entry.id === id)?.detectors ?? [];
      expect(detectors.map((detector) => detector.kind)).not.toContain("rg");
      expect(detectors.map((detector) => detector.kind)).toContain(kind);
    });
  }

  const CASES: readonly { id: string; hits: readonly (readonly [string, string])[]; misses: readonly (readonly [string, string])[] }[] = [
    {
      id: "libs-testing-concrete-import",
      hits: [
        ["src/session/store.test.ts", 'import { createSession } from "./mod";'],
        ["src/session/store.test.ts", '} from "../mod";'],
      ],
      misses: [
        ["src/session/mod.test.ts", 'import { createSession } from "./mod";'],
        ["src/session/store.test.ts", "  const source = 'import { createSession } from \"./mod\";';"],
        ["src/ui/conformance.test.tsx", 'import { Button } from "./core/mod";'],
      ],
    },
    {
      id: "forge-client-timer-cleared",
      hits: [["src/ui/client/toast.ts", "    timer = win.setTimeout(() => dismissToast(root), remaining);"]],
      misses: [
        ["src/ui/client/lazy.browser.ts", "    await new Promise((resolve) => setTimeout(resolve, 300));"],
        ["src/ui/client/lazy.test.ts", "  return new Promise<void>((resolve) => setTimeout(resolve, 0));"],
        ["src/ui/client/dom.fixture.ts", "  setTimeout(fn: () => void, ms = 0): number {"],
      ],
    },
    {
      id: "forge-refusal-reason-not-sent",
      hits: [
        ["src/app/api.ts", "  onRefuse: (_c, refusal) => createJsonResponse({ reason: refusal.reason }, refusal.status),"],
        ["src/app/api.ts", "  return new Response(`refused: ${refusal.reason}`, { status: 403 });"],
      ],
      misses: [
        ["src/auth/web/guards.ts", '    refusal.reason !== "no-policy" &&'],
        ["src/testing/auth-client.ts", "  return refusals[refusal.reason];"],
      ],
    },
    {
      id: "forge-no-guard-form-spread",
      hits: [["src/ui/core/button.tsx", '<button {...(label !== undefined ? { "aria-label": label } : {})} />']],
      misses: [
        ["src/ui/core/carousel.tsx", '      {...(label !== undefined ? { role: "region", "aria-label": label } : {})}'],
        ["src/ui/contracts/vocabulary.ts", '    ...(presentation.tone === undefined ? {} : { "data-tone": presentation.tone }),'],
      ],
    },
    {
      id: "forge-test-suffix-one-list",
      hits: [
        ["src/tooling/gate/checks/modern-css.ts", 'const skip = (name: string) => name.endsWith(".test.ts");'],
        ["src/tooling/gate/checks/modern-css.ts", "const skip = (name: string) => /\\.(test|browser)\\.tsx?$/.test(name);"],
      ],
      misses: [
        [
          "src/tooling/gate/checks/packaging.ts",
          '    "negate a suffix class such as `!**/*.fixture.ts`, and give the file a home one already covers",',
        ],
        ["src/tooling/gate/checks/types.ts", "  /** Directories walked for `*.browser.ts` specs, relative to `root`. */"],
      ],
    },
    {
      id: "forge-jsx-over-html-tag",
      hits: [["src/app/not-found.ts", '    const doc = html`<html lang="en">']],
      misses: [["src/app/error-page.ts", '    const doc = html`<html lang="en">']],
    },
    {
      id: "forge-crypto-asymmetric-post-quantum",
      hits: [["src/security/webhook.ts", '  return crypto.subtle.sign("Ed25519", key, body);']],
      misses: [["src/security/web-bot-auth/key.ts", '  return await crypto.subtle.verify({ name: "Ed25519" }, key, signature, base);']],
    },
    {
      id: "forge-design-rule-in-corpus",
      hits: [["docs/UI_SSR_COMPONENTS.md", "<!-- rule:forge-ui-misplaced --> Prose."]],
      misses: [
        ["docs/NAMESPACES.md", "<!-- rule:forge-ui-core-no-dom --> `ui/core` renders on the Worker."],
        ["docs/UI_CLASS_COMPOSITION.md", "<!-- rule:forge-ui-color-no-dark-utility --> The corpus lets an app's own hue carry a twin."],
      ],
    },
    {
      id: "code-rules-fake-capture",
      hits: [
        ["src/session/store.test.ts", "    expect(put).toHaveBeenCalledTimes(1);"],
        ["src/session/store.test.ts", "    expect(put).toHaveBeenCalled();"],
        ["src/tooling/release/release.test.ts", "    expect(runGate.mock.calls.length).toBe(1);"],
        ["src/session/store.test.ts", "expect(put.mock.calls.length).toEqual(1);"],
        ["src/session/store.test.ts", "    expect(put.mock.calls.length).toStrictEqual(1);"],
        ["src/session/store.test.ts", "    expect(put).toHaveBeenCalledOnce();"],
      ],
      misses: [
        ["src/session/store.test.ts", "    expect(put).not.toHaveBeenCalled();"],
        ["src/session/store.test.ts", "    expect(put).toHaveBeenCalledTimes(0);"],
        ["src/session/store.test.ts", "    expect([put.mock.calls.length, put.mock.calls[0]?.[0]]).toEqual([1, key]);"],
      ],
    },
    {
      id: "code-rules-module-state",
      hits: [
        ["src/render/pdf/icc.ts", "let decoded: Uint8Array<ArrayBuffer> | undefined;"],
        ["src/ui/assets/glyphs.ts", "const spriteGlyphs = new Map<string, GlyphSource>();"],
        ["src/form/parse-form-data.ts", "const cache = new WeakMap<Request, CachedParse>();"],
        ["src/ui/core/utils/part-props.ts", "export const aliases: Map<ComponentFn, () => void> = new Map();"],
      ],
      misses: [
        ["src/form/parse-form-data.ts", "  const cache = new WeakMap<Request, CachedParse>();"],
        ["src/render/pdf/text.ts", "const WIN_ANSI: ReadonlyMap<number, number> = new Map(["],
        ["src/ui/client/signal.ts", "let flushing = false;"],
        ["src/auth/client/passkey.ts", "let prfHandler: PasskeyPrfHandler | null = null;"],
        ["src/auth/web/web.fixture.ts", "let realFetch: typeof globalThis.fetch | undefined;"],
        ["src/testing/d1/open.ts", "let bound = false;"],
        ["src/testing/harness.ts", "let harnessGeneration = 0;"],
      ],
    },
    {
      id: "code-rules-config-class-factory",
      hits: [["src/storage/client.ts", "export class ClientOptions {"]],
      misses: [
        ["src/storage/errors.ts", "export class StorageError extends Error {"],
        ["src/storage/errors.ts", "  constructor(kind: StorageErrorKind, message: string) {"],
      ],
    },
    {
      id: "code-rules-import-alias",
      hits: [["src/ui/controls/select.tsx", 'import { Select as CoreSelect } from "../core/select";']],
      misses: [
        ["src/tooling/gate/checks/paths.test.ts", "  const source = 'import { Select as CoreSelect } from \"./select\";';"],
        ["src/tooling/playwright/config.node.mjs", 'import { Select as CoreSelect } from "./select";'],
      ],
    },
    {
      id: "plain-language-us-spelling-code",
      hits: [
        ["src/http/headers.ts", "// The header is normalised before the match."],
        ["src/tooling/root/bin.ts", 'const command = "warden catalogue";'],
      ],
      misses: [["warden/src/checks/docs-style.test.ts", '  ["The value is normalised before the match.", ["normalised"]],']],
    },
    {
      id: "code-rules-named-exports",
      hits: [["src/http/respond.ts", "export default function respond(body: string): Response {"]],
      misses: [
        ["tests/workerd/harness-consumer.workerd.ts", "export default { fetch: (request, env, ctx) => app.fetch(request, env, ctx) };"],
        ["tests/workerd/tmp.setup.ts", "export default function setupWorkerdTmp(): () => void {"],
        ["src/tooling/lint/plugin.ts", "export default lintPlugin;"],
      ],
    },
    {
      id: "library-architecture-web-apis-only",
      hits: [["src/storage/kv/store.ts", 'import { readFileSync } from "node:fs";']],
      misses: [
        ["src/testing/d1/open.ts", 'import { tmpdir } from "node:os";'],
        ["src/testing/harness.ts", "  process.env[name] = value;"],
        ["src/testing/snapshot.ts", 'import { dirname } from "node:path";'],
        ["src/ui/assets/build/cursors.ts", 'import { readFileSync } from "node:fs";'],
      ],
    },
    {
      id: "libs-error-handling-result-literal",
      hits: [
        ["src/storage/kv/store.ts", "  return { ok: true, data };"],
        ["src/storage/kv/store.ts", '  return { ok: false, error: "missing" };'],
        ["src/storage/kv/store.ts", "  return { ok: true as const, data };"],
      ],
      misses: [
        ["src/storage/db/client.ts", "  return { ok: true, data: answer.data, meta };"],
        ["src/auth/clients/back-channel.ts", "/** A call's result: `{ ok: true, data }`, or `{ ok: false, error }`. @internal */"],
        ["src/app/health.ts", '  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });'],
      ],
    },
    {
      id: "namespace-design-behaviour-suffix",
      hits: [["src/ui/widget.ts", "export function createWidget(config: WidgetConfig) {}"]],
      misses: [["src/tooling/gate/checks/dev-bundle.ts", "  findings.push(createFailure(`did not bundle: ${message}`, { file: workerConfig }));"]],
    },
    {
      id: "libs-boundaries-split-contract",
      hits: [
        ["src/ui/core/client.ts", "const readout = root.querySelector(\"[data-slot~='slider-output']\");"],
        ["src/ui/core/client.ts", 'const el = root.closest("[data-menu-root]");'],
      ],
      misses: [["src/ui/client/toast.ts", "const body = toast.querySelector(`[data-slot~='${TOAST_SLOTS.body}']`) ?? toast;"]],
    },
    {
      id: "libs-boundaries-required-false",
      hits: [["src/security/csrf.ts", "const csrf = createCsrf({ required: false });"]],
      misses: [["src/storage/kv/bindings.ts", "  opts: KVBindingOptions<Bindings, T, NS> & { required: false },"]],
    },
    {
      id: "libs-boundaries-log-fields",
      hits: [["src/app/sink.ts", "logger.error(`failed for ${id}`);"]],
      misses: [["src/tooling/cf/gen/cf-env-command.ts", "  log.info(`wrote ${entries.length} entries to ${outPath}`);"]],
    },
    {
      id: "agent-workflow-no-brace-expansion",
      hits: [["docs/BUILD_TOOLING.md", "rg -n TODO src/file.{ts,tsx}"]],
      misses: [
        ["docs/INPUT_VALIDATION.md", "`[A-Za-z0-9_-]{1,32}` when the route is defined"],
        ["docs/SCHEMA_COMPOSITION.md", '-- forge:compose {"desired":{"a.sql":"<sha256>","b.sql":"<sha256>"}}'],
      ],
    },
    {
      id: "libs-testing-colocated",
      hits: [["tests/unit/app.test.ts", 'describe("the home page", () => {']],
      misses: [["src/app/app.test.ts", 'describe("the home page", () => {']],
    },
    {
      id: "library-architecture-waituntil-covers-work",
      hits: [["src/logging/sink.ts", "    void flush(batch).catch(() => undefined);"]],
      misses: [
        ["src/ui/client/dom.ts", "  else void Promise.allSettled(running.map((animation) => animation.finished)).then(settle);"],
        ["src/testing/d1/open.ts", "  void Promise.allSettled([...live].map((dispose) => dispose())).then(() => process.exit(1));"],
      ],
    },
  ];

  for (const { id, hits, misses } of CASES) {
    it(`${id}: still reports its defect and passes the case it was narrowed off`, () => {
      expect(register.ok).toBe(true);
      expect(hits.filter((example) => !reports(id, example))).toEqual([]);
      expect(misses.filter((example) => reports(id, example))).toEqual([]);
    });
  }
});

describe("workers-platform-gate-before-deploy", () => {
  const register = loadRegister({ root: repoPath, kind: "libs", trees: ["shared", "libs", "apps"] });
  const entry = register.ok ? register.data.find((candidate) => candidate.id === "workers-platform-gate-before-deploy") : undefined;
  const PACKAGE = [
    "{",
    '  "scripts": {',
    '    "deploy": "forge verify && forge assets build && wrangler deploy",',
    '    "deploy:staging": "forge assets build && forge cf deploy --env staging",',
    '    "upload": "forge verify && forge cf upload -- --tag x",',
    '    "deploy:production": "forge verify && forge assets build && forge cf deploy --env production",',
    '    "deploy:check": "forge assets build && forge cf deploy --check",',
    '    "check:bundle": "wrangler deploy --dry-run --outdir dist"',
    "  }",
    "}",
    "",
  ].join("\n");
  const WORKFLOW = "jobs:\n      - uses: cloudflare/wrangler-action@v3\n";

  function sweep() {
    if (entry === undefined) throw new Error("the register holds no workers-platform-gate-before-deploy");
    const root = fixture({ "package.json": PACKAGE, ".github/workflows/deploy.yml": WORKFLOW });
    return matchRulePatterns({ root, rules: [entry] });
  }

  it("fails wrangler run directly, its action and a passthrough, warns on a forge deploy without the gate, and passes the rest", () => {
    expect(register.ok).toBe(true);
    const swept = sweep();
    const found = swept.ok ? swept.data.findings.map((finding) => `${finding.level} ${finding.file}:${finding.line}`).sort() : [];
    expect(found).toEqual(["fail .github/workflows/deploy.yml:2", "fail package.json:3", "fail package.json:5", "warn package.json:4"]);
  });

  function levels(files: Record<string, string>): string[] {
    if (entry === undefined) throw new Error("the register holds no workers-platform-gate-before-deploy");
    const swept = matchRulePatterns({ root: fixture(files), rules: [entry] });
    return swept.ok ? swept.data.findings.map((finding) => `${finding.level} ${finding.file}:${finding.line}`).sort() : [swept.error];
  }

  const SCRIPTS: readonly { script: string; expected: readonly string[] }[] = [
    { script: '"deploy": "wrangler deploy"', expected: ["fail package.json:3"] },
    { script: '"upload:staging": "forge verify && bunx wrangler@4 versions upload --env staging"', expected: ["fail package.json:3"] },
    { script: '"preview": "forge verify && forge assets build && wrangler preview --name pr-42"', expected: ["fail package.json:3"] },
    { script: '"deploy": "forge verify && forge assets build && forge cf deploy -- --keep-vars"', expected: ["fail package.json:3"] },
    { script: '"preview": "forge verify && forge cf preview -- --name pr-42"', expected: ["fail package.json:3"] },
    { script: '"deploy": "wrangler deploy --force"', expected: ["fail package.json:3", "warn package.json:3"] },
    { script: '"deploy": "forge assets build && forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"upload:staging": "forge assets build && forge cf upload --env staging"', expected: ["warn package.json:3"] },
    { script: '"preview": "forge assets build && forge cf preview --preview-name pr-42"', expected: ["warn package.json:3"] },
    { script: '"deploy": "forge verify && forge assets build --force && forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"predeploy": "git commit --no-verify -am release"', expected: ["warn package.json:3"] },
    { script: '"deploy": "forge cf deploy && forge verify"', expected: ["warn package.json:3"] },
    { script: '"deploy": "forge verify --only lint && forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"deploy": "forge verify --tier=unit && forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"deploy": "forge verify --list && forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"deploy": "forge verify ; forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"deploy": "forge verify || forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"deploy": "forge verify && forge assets build; forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"deploy": "forge verify | tee out && forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"deploy": "echo forge verify && forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"deploy": "forge cf deploy && forge verify && forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"ship": "forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"ship": "forge assets build --force && forge verify && forge cf deploy"', expected: ["warn package.json:3"] },
    { script: '"deploy": "wrangler --env production deploy"', expected: ["fail package.json:3"] },
    { script: '"deploy": "wrangler -c w.jsonc deploy"', expected: ["fail package.json:3"] },
    { script: '"ship": "wrangler --config=w.jsonc versions upload"', expected: ["fail package.json:3"] },
    { script: '"bundle": "wrangler -c w.jsonc deploy --dry-run"', expected: [] },
    { script: '"secrets": "wrangler --env production secret put deploy"', expected: [] },
    { script: '"deploy": "forge verify && forge assets build && forge cf deploy"', expected: [] },
    { script: '"deploy": "bun run verify && forge cf deploy --env production"', expected: [] },
    { script: '"ship": "bunx forge verify && forge cf deploy"', expected: [] },
    { script: '"ship": "forge cf deploy --check"', expected: [] },
    { script: '"upload": "forge verify && forge assets build && forge cf upload --env staging"', expected: [] },
    { script: '"preview": "forge verify && forge assets build && forge cf preview --preview-name pr-42"', expected: [] },
    { script: '"check:bundle": "wrangler deploy --dry-run --outdir dist"', expected: [] },
    { script: '"preview:clean": "wrangler preview delete --name pr-42"', expected: [] },
    { script: '"db:reset": "forge db reset --force"', expected: [] },
    { script: '"dev": "forge assets build && forge cf dev"', expected: [] },
  ];

  for (const { script, expected } of SCRIPTS) {
    it(`reports ${expected.length === 0 ? "nothing" : expected.map((found) => found.split(" ")[0]).join(" and ")} for ${script}`, () => {
      expect(levels({ "package.json": `{\n  "scripts": {\n    ${script}\n  }\n}\n` })).toEqual([...expected]);
    });
  }

  it("fails a workflow step that runs wrangler, and leaves a dry run and a forge deploy to the gate", () => {
    const workflow = [
      "jobs:",
      "  deploy:",
      "    steps:",
      "      - run: npx wrangler deploy --env production",
      "      - run: npx wrangler deploy --dry-run --outdir dist",
      "      - run: bun run forge cf deploy --env production",
      "",
    ].join("\n");
    expect(levels({ ".github/workflows/deploy.yml": workflow })).toEqual(["fail .github/workflows/deploy.yml:4"]);
  });
});
