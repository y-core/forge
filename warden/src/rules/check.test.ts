import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { gateFixtureRoot } from "../../../src/tooling/gate/checks/gate.fixture";
import { compileDetector, detectorReaches, compileGlobMatcher, buildRgArgv, matchRulePatterns } from "./check";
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
      },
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
    run("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base");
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
    run("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base");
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
  "export function makeClient() {}",
  "// oxlint-disable-next-line no-shadow -- see the note above",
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
  '  "overrides": [',
  '    "oxlint": "^1.94.0",',
  '    "wrangler": "4.164.0",',
  'return { ok: false, reason: "timeout" };',
  "const contact = parsed.data as Contact;",
  'return createFragmentResponse(renderError("Please try again later."), 500);',
  '<section class="bg-(--color-blue-50) py-16">',
  '<div style="color: rgb(12, 34, 56)">',
  "export type FieldResult = { ok: true; data: string } | { ok: false; errors: string[] };",
  "  constructor(options: ClientOptions) {",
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
].join("\n");

function materialise(glob: string): string {
  return glob
    .replace(/^\//, "")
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
      const placed = path.includes("/") ? path : `${detector.paths[0]?.replace(/^\.$/, "") ?? ""}/${path}`.replace(/^\//, "");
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
  // concurrent `verify:unit` runs and 9.5-14.5 s in each of two concurrent `bun test --parallel` runs, so 60 s is 4x the worst.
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
    { script: '"deploy": "forge verify && forge assets build && forge cf deploy"', expected: [] },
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
