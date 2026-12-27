import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { CliError } from "../../cli/errors";
import { execute } from "../../cli/execute";
import type { StringFlagDef } from "../../cli/types";
import { createColorize } from "../../term/color";
import type { Colorize } from "../../term/types";
import { resourceTypes } from "../types";
import type { SyncNote, SyncResult } from "../types";
import {
  commitSyncConfig,
  createSyncAccountCommand,
  describeUntouchedZone,
  isRunFailing,
  parseResources,
  filterPendingRows,
  printResults,
  reconcileSyncAccount,
  styleAction,
  summarizeCommit,
} from "./commands";
import type { SyncPass } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const isGridLine = (line: string) => /^[┌│├└]/.test(line.trimStart());

const CREDENTIALS = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok" } as const;

const noteUnder = (lines: readonly string[], title: string) => lines[lines.indexOf(title) + 1]?.trim();

describe("createSyncAccountCommand()", () => {
  it("returns a command named account — the Cloudflare scope it reconciles", () => {
    const cmd = createSyncAccountCommand();
    expect(cmd.name).toBe("account");
  });

  it("takes no credential flag: credentials come from the environment", () => {
    const cmd = createSyncAccountCommand();
    const flags: Record<string, unknown> = cmd.flags;
    expect([flags["account-id"], flags["api-token"]]).toEqual([undefined, undefined]);
  });

  it("has a config flag with no default, so the config is found as wrangler finds it", () => {
    const cmd = createSyncAccountCommand();
    expect(cmd.flags.config).toBeDefined();
    expect((cmd.flags.config as StringFlagDef).default).toBeUndefined();
  });

  it("says in its description that it is read-only without --commit", () => {
    expect(createSyncAccountCommand().description).toMatch(/Read-only unless --commit/);
  });
});

describe("the command surface is exactly two modes", () => {
  it("offers --commit as the only switch between them", () => {
    const flags = createSyncAccountCommand().flags as Record<string, unknown>;
    expect(flags["dry-run"]).toBeUndefined();
    expect(flags.commit).toBeDefined();
  });

  it("exposes no second command to keep in step with the first", async () => {
    const mod = (await import("./commands")) as Record<string, unknown>;
    expect(mod.createStatusCommand).toBeUndefined();
    expect(Object.keys(mod).filter((k) => k.startsWith("create"))).toEqual(["createSyncAccountCommand"]);
  });
});

describe("parseResources()", () => {
  it("returns undefined when the flag is absent", () => {
    expect(parseResources(undefined)).toBeUndefined();
  });

  it("accepts known types and trims whitespace", () => {
    expect(parseResources(" vars , secrets ")).toEqual(["vars", "secrets"]);
  });

  it("expands a category to the types its section covers", () => {
    expect(parseResources("secrets")).toEqual(["secrets"]);
    expect(parseResources("provision")).toEqual(["kv_namespaces", "d1_databases", "r2_buckets", "queues"]);
  });

  it("resolves the catch-all category to whatever no other section claimed", () => {
    const deploy = parseResources("deploy") ?? [];
    expect(deploy).toContain("vars");
    expect(deploy).toContain("ratelimits");
    expect(deploy).not.toContain("secrets");
  });

  it("expands build to the Workers Builds variables alone, which the catch-all deploy category does not claim", () => {
    expect(parseResources("build")).toEqual(["build_vars"]);
    expect(parseResources("deploy")).not.toContain("build_vars");
  });

  it("expands ci to the Workers Builds deploy commands alone, which build does not claim", () => {
    expect(parseResources("ci")).toEqual(["build_commands"]);
    expect(parseResources("build")).not.toContain("build_commands");
  });

  it("dedupes a category overlapping a type named alongside it", () => {
    expect(parseResources("provision,d1_databases")).toEqual(["kv_namespaces", "d1_databases", "r2_buckets", "queues"]);
  });

  it("refuses `commit`, which names no section", () => {
    expect(() => parseResources("commit")).toThrow("Unknown resource: commit. Valid categories: deploy, secrets, provision, build, ci; types: ");
  });

  it("names every category in the flag's help", () => {
    expect(createSyncAccountCommand().flags.resources?.description).toBe(
      "Categories (deploy, secrets, provision, build, ci) or exact resource types to sync. Repeatable, and comma-separated lists are accepted",
    );
  });

  it("accepts every declared resource type", () => {
    expect(parseResources(resourceTypes.join(","))).toEqual([...resourceTypes]);
  });

  it("rejects a near-miss rather than silently filtering it away", () => {
    expect(() => parseResources("ratelimit")).toThrow(/Unknown resource: ratelimit/);
  });

  it("names every unknown type and lists the valid ones", () => {
    expect(() => parseResources("vars,nope,alsonope")).toThrow(/Unknown resources: nope, alsonope/);
    expect(() => parseResources("nope")).toThrow(/Valid categories: deploy, secrets, provision, build, ci; types: kv_namespaces, /);
  });

  it("rejects an empty list", () => {
    expect(() => parseResources("")).toThrow(/--resources was empty/);
    expect(() => parseResources(" , ")).toThrow(/--resources was empty/);
  });
});

describe("printResults()", () => {
  function capture(results: SyncResult[], scriptName = "commands-fixture", prefix = "COMMANDS", notes: SyncNote[] = []): string[] {
    const written: string[] = [];
    const original = console.log;
    console.log = (line?: unknown) => void written.push(String(line ?? ""));
    try {
      printResults(results, scriptName, prefix, notes);
    } finally {
      console.log = original;
    }
    return written.join("\n").split("\n");
  }

  const VAR: SyncResult = {
    resourceType: "vars",
    binding: "BASE_URL",
    remoteName: "BASE_URL",
    action: "deploy-pushes",
    local: true,
    remote: false,
    detail: "worker script · .dev.vars overrides locally",
  };
  const DECLARED: SyncResult = { resourceType: "ratelimits", binding: "MAIN_LIMITER", action: "deploy-pushes", local: true, remote: false };
  const SECRET: SyncResult = {
    resourceType: "secrets",
    binding: "EMAIL_API_KEY",
    remoteName: "EMAIL_API_KEY",
    action: "would-create",
    local: true,
    remote: false,
  };
  const PROVISIONED: SyncResult = {
    resourceType: "kv_namespaces",
    binding: "SESSIONS",
    remoteName: "COMMANDS_SESSIONS",
    action: "would-create",
    local: true,
    remote: false,
  };
  const ALL = [VAR, DECLARED, SECRET, PROVISIONED];

  const headings = (lines: string[]) => lines.filter((l) => l.length > 0 && !l.startsWith(" "));

  it("says nothing was found when there is nothing to report", () => {
    expect(capture([])).toEqual(["No bindings found."]);
  });

  it("names the surface once, in a banner above the sections", () => {
    const lines = capture(ALL);
    expect(lines[0]).toBe("worker script · commands-fixture");
    expect(lines.filter((l) => l.includes("worker script"))).toEqual(["worker script · commands-fixture"]);
  });

  it("groups the rows by actor, into three sections", () => {
    expect(headings(capture([...ALL].reverse()))).toEqual([
      "worker script · commands-fixture",
      "Pushed by the Next Deploy",
      "Created by --commit",
      "Provisioned by --commit",
    ]);
  });

  it("puts a var and a declared binding under the same actor", () => {
    const lines = capture([VAR, DECLARED]);
    expect(headings(lines)).toHaveLength(2);
    expect(lines.some((l) => l.includes("BASE_URL") && isGridLine(l))).toBe(true);
    expect(lines.some((l) => l.includes("MAIN_LIMITER"))).toBe(true);
  });

  it("separates a secret from a provisioned binding, which --commit treats differently", () => {
    const lines = capture([SECRET, PROVISIONED]);
    expect(headings(lines).slice(1)).toEqual(["Created by --commit", "Provisioned by --commit"]);
    expect(lines.some((l) => l.includes("EMAIL_API_KEY"))).toBe(true);
    expect(lines.some((l) => l.includes("COMMANDS_SESSIONS"))).toBe(true);
  });

  it("shows no Remote Name or Remote ID column for secrets, which have neither", () => {
    const header = capture([SECRET]).find((l) => l.includes("Binding")) ?? "";
    expect(header).toBe("  │ Binding       │ Local │ Remote │ Action             │");
  });

  it("states each section's rule once, on the line under its heading", () => {
    const lines = capture(ALL);
    const notes = headings(lines)
      .slice(1)
      .map((title) => noteUnder(lines, title));
    expect(notes).toEqual([
      "wrangler.jsonc declared keys; `deploy` writes them, sync only reports",
      "Root slots generated remotely if missing; a stale name deleted only when --prune or --prune-key names it; nothing overwritten, nothing provided pushed",
      "Bindings created as COMMANDS_<BINDING> with the id written back into wrangler.jsonc",
    ]);
  });

  it("names the convention without a prefix when there is none", () => {
    const lines = capture([PROVISIONED], "commands-fixture", "");
    expect(noteUnder(lines, "Provisioned by --commit")).toBe("Bindings created as <BINDING> with the id written back into wrangler.jsonc");
  });

  it("spells each action for a reader rather than printing the enum", () => {
    const body = capture(ALL).filter(isGridLine);
    expect(body.some((l) => l.includes("deploy pushes"))).toBe(true);
    expect(body.some((l) => l.includes("create on --commit"))).toBe(true);
    expect(body.some((l) => l.includes("would-create"))).toBe(false);
  });

  it("shows which side each name was found on", () => {
    const orphan: SyncResult = { ...SECRET, binding: "OLD_KEY", remoteName: "OLD_KEY", action: "remote-only", local: false, remote: true };
    const lines = capture([SECRET, orphan]);
    expect(lines.find((l) => l.includes("EMAIL_API_KEY"))).toBe("  │ EMAIL_API_KEY │ yes   │ no     │ create on --commit │");
    expect(lines.find((l) => l.includes("OLD_KEY"))).toBe("  │ OLD_KEY       │ no    │ yes    │ remote only        │");
  });

  it("leaves a presence cell blank for a side that was never queried", () => {
    expect(capture([{ ...DECLARED, remote: undefined }]).slice(-5)).toEqual([
      "  ┌────────────┬──────────────┬───────┬───────────────┐",
      "  │ Type       │ Binding      │ Local │ Action        │",
      "  ├────────────┼──────────────┼───────┼───────────────┤",
      "  │ ratelimits │ MAIN_LIMITER │ yes   │ deploy pushes │",
      "  └────────────┴──────────────┴───────┴───────────────┘",
    ]);
  });

  it("strips the surface prefix from a detail, leaving the rest intact", () => {
    expect(capture([VAR]).at(-2)).toBe("  │ vars │ BASE_URL │ yes   │ no     │ deploy pushes │ .dev.vars overrides locally │");
  });

  it("leaves a detail that does not carry the prefix alone", () => {
    const lines = capture([{ ...DECLARED, detail: "not verified — no read API" }]);
    expect(lines.at(-2)).toBe("  │ ratelimits │ MAIN_LIMITER │ yes   │ no     │ deploy pushes │ not verified — no read API │");
  });

  it("carries a Type column on the two mixed sections only", () => {
    const typed = capture(ALL).filter((l) => l.trimStart().startsWith("│ Type"));
    expect(typed).toHaveLength(2);
  });

  it("drops Remote Name from a section where it never differs from Binding", () => {
    expect(capture([VAR]).some((l) => l.includes("Remote Name"))).toBe(false);
  });

  it("keeps Remote Name in the section that actually has one", () => {
    const lines = capture([VAR, PROVISIONED]);
    expect(lines.some((l) => l.includes("COMMANDS_SESSIONS"))).toBe(true);
    expect(lines.filter((l) => l.includes("Remote Name"))).toHaveLength(1);
  });

  it("renders a note under the section it belongs to, not as a row", () => {
    const lines = capture([SECRET], "commands-fixture", "COMMANDS", [{ resourceType: "secrets", message: "No .dev.vars at /tmp/.dev.vars." }]);
    expect(lines.at(-1)).toBe("  No .dev.vars at /tmp/.dev.vars.");
    expect(lines.some((l) => l.includes("(none)"))).toBe(false);
  });

  it("prints a section carrying only a note", () => {
    const lines = capture([], "commands-fixture", "", [{ resourceType: "secrets", message: "No .dev.vars at /tmp/.dev.vars." }]);
    expect(
      lines
        .filter((l) => l.length > 0 && !l.startsWith(" "))
        .at(-1)
        ?.startsWith("Created by --commit"),
    ).toBe(true);
    expect(lines.at(-1)).toBe("  No .dev.vars at /tmp/.dev.vars.");
  });

  it("renders a build variable under its own section, with the rule --commit applies to it", () => {
    const build: SyncResult = {
      resourceType: "build_vars",
      binding: "BUN_VERSION",
      action: "drift",
      local: true,
      remote: true,
      detail: 'production · "1.2.15" → "1.3.1"',
    };
    const lines = capture([VAR, build]);
    expect(headings(lines)).toEqual(["worker script · commands-fixture", "Pushed by the Next Deploy", "Set by --commit"]);
    expect(noteUnder(lines, "Set by --commit")).toBe(
      "Workers Builds variables derived from package.json; --commit creates or overwrites them in each build settings scope",
    );
    expect(lines.slice(lines.indexOf("Set by --commit")).some((l) => isGridLine(l) && l.includes("BUN_VERSION"))).toBe(true);
  });

  it("omits a section that has no rows", () => {
    expect(headings(capture([DECLARED]))).toEqual(["worker script · commands-fixture", "Pushed by the Next Deploy"]);
  });

  it("prints a note two provisioned types raised once under their section", () => {
    const message = "--no-prefix: no name proves a resource is this project's, so no orphan is reported";
    const notes: SyncNote[] = [
      { resourceType: "kv_namespaces", message },
      { resourceType: "d1_databases", message },
    ];
    const lines = capture([], "commands-fixture", "", notes);
    expect(lines.filter((line) => line.includes(message))).toHaveLength(1);
    expect(lines.indexOf("Provisioned by --commit")).toBeGreaterThan(-1);
  });
});

describe("summarizeCommit()", () => {
  const row = (action: SyncResult["action"]): SyncResult => ({ resourceType: "secrets", binding: "S", action });

  it("names what --commit would do, so the next step is not a guess", () => {
    expect(summarizeCommit([row("would-create"), row("would-create")])).toBe(
      "(status only — nothing was written. --commit would create 2. Re-run with --commit to apply.)",
    );
  });

  it("counts a pruned name as a delete and leaves a stale name kept out of the count", () => {
    expect(summarizeCommit([row("would-delete"), row("would-delete"), row("stale"), row("would-create")])).toBe(
      "(status only — nothing was written. --commit would create 1 and delete 2. Re-run with --commit to apply.)",
    );
  });

  it("says nothing would change when only stale names remain", () => {
    expect(summarizeCommit([row("stale"), row("in-sync")])).toBe("(status only — nothing was written, and --commit would change nothing here.)");
  });

  it("counts only the pending work, not what a deploy owns", () => {
    expect(summarizeCommit([row("would-create"), row("deploy-pushes"), row("drift"), row("remote-only")])).toBe(
      "(status only — nothing was written. --commit would create 1. Re-run with --commit to apply.)",
    );
  });

  const build = (action: SyncResult["action"]): SyncResult => ({ resourceType: "build_vars", binding: "BUN_VERSION", action });

  it("counts a build variable's drift as an update, since --commit overwrites it", () => {
    expect(summarizeCommit([build("drift")])).toBe("(status only — nothing was written. --commit would update 1. Re-run with --commit to apply.)");
  });

  it("still leaves a var's drift to the deploy", () => {
    expect(summarizeCommit([{ resourceType: "vars", binding: "V", action: "drift" }])).toBe(
      "(status only — nothing was written, and --commit would change nothing here.)",
    );
  });

  it("lists creates and updates together in that order", () => {
    expect(summarizeCommit([build("drift"), build("would-create")])).toBe(
      "(status only — nothing was written. --commit would create 1 and update 1. Re-run with --commit to apply.)",
    );
  });

  it("says so plainly when there is nothing to apply", () => {
    expect(summarizeCommit([row("in-sync"), row("deploy-pushes")])).toBe(
      "(status only — nothing was written, and --commit would change nothing here.)",
    );
  });

  it("names what --commit --adopt would bind on its own", () => {
    expect(summarizeCommit([row("would-adopt")])).toBe(
      "(status only — nothing was written. --commit --adopt would adopt 1. Re-run with --commit to apply.)",
    );
  });

  it("names the adoptions after what --commit alone would do", () => {
    expect(summarizeCommit([row("would-create"), row("would-adopt"), row("would-adopt")])).toBe(
      "(status only — nothing was written. --commit would create 1. --commit --adopt would adopt 2. Re-run with --commit to apply.)",
    );
  });
});

describe("filterPendingRows()", () => {
  const row = (action: SyncResult["action"], remote?: Partial<Pick<SyncResult, "remote">>): SyncResult => ({
    resourceType: "secrets",
    binding: "S",
    action,
    remote: false,
    ...remote,
  });
  const unqueried = (action: SyncResult["action"]): SyncResult => ({ resourceType: "secrets", binding: "S", action });

  it("counts the rows a reader would act on", () => {
    const pending = filterPendingRows([row("would-create"), row("drift", { remote: true }), row("remote-only", { remote: true })]);
    expect(pending).toHaveLength(3);
  });

  it("settles a row verified equal or already written", () => {
    const settled = [row("in-sync", { remote: true }), row("created", { remote: true }), row("updated", { remote: true })];
    expect(filterPendingRows(settled)).toEqual([]);
  });

  it("settles a stale name nobody pruned, and counts one a prune named", () => {
    expect(filterPendingRows([row("stale", { remote: true }), row("would-delete", { remote: true })]).map((r) => r.action)).toEqual([
      "would-delete",
    ]);
  });

  it("settles a row whose remote was never queried", () => {
    expect(filterPendingRows([unqueried("deploy-pushes")])).toEqual([]);
    expect(filterPendingRows([row("deploy-pushes")])).toHaveLength(1);
  });

  it("settles an adopted row and counts one still waiting for --adopt", () => {
    expect(filterPendingRows([row("adopted", { remote: true }), row("would-adopt", { remote: true })]).map((r) => r.action)).toEqual([
      "would-adopt",
    ]);
  });
});

describe("--check and --json", () => {
  const cmd = createSyncAccountCommand();

  it("declares both flags", () => {
    expect(cmd.flags.check).toBeDefined();
    expect(cmd.flags.json).toBeDefined();
  });

  it("rejects --check alongside --commit rather than picking one", () => {
    type Flags = Parameters<NonNullable<typeof cmd.run>>[1];
    expect(cmd.run?.([], { check: true, commit: true } as Flags)).rejects.toThrow(/--check asks whether anything is pending; --commit applies it/);
  });

  it("says --check is for CI in its own help", () => {
    expect(cmd.flags.check?.description).toMatch(/Exit non-zero/);
  });

  it("promises --json is the only thing on stdout", () => {
    expect(cmd.flags.json?.description).toMatch(/only thing written to stdout/);
  });

  it("writes the report document alone to stdout under --json, though stdout's styler colors", async () => {
    const run = await runAgainstAccount({ name: "proj", vars: { BASE_URL: "https://x.test" } }, {}, {}, undefined, createColorize(3));
    expect(run.error).toBeUndefined();
    expect(run.stdout).toBe(createColorize(3).strip(run.stdout));
    expect(Object.keys(JSON.parse(run.stdout) as object)).toEqual(["scriptName", "prefix", "committed", "results", "notes", "pending"]);
  });
});

describe("printResults() — color and width", () => {
  function capture(results: SyncResult[], options: Parameters<typeof printResults>[4]): string {
    const written: string[] = [];
    const original = console.log;
    console.log = (line?: unknown) => void written.push(String(line ?? ""));
    try {
      printResults(results, "proj", "PROJ", [], options);
    } finally {
      console.log = original;
    }
    return written.join("\n");
  }

  const row = (action: SyncResult["action"]): SyncResult => ({ resourceType: "vars", binding: "B", action, local: true, remote: false });
  const style = createColorize(1);

  it("greens an outcome that is settled", () => {
    expect(capture([row("in-sync")], { style })).toContain(style.green("in sync"));
  });

  it("cyans work that is waiting on --commit", () => {
    expect(capture([row("would-create")], { style })).toContain(style.cyan("create on --commit"));
  });

  it("cyans a delete waiting on --commit", () => {
    expect(capture([row("would-delete")], { style })).toContain(style.cyan("delete on --commit"));
  });

  it("yellows an outcome that wants a look", () => {
    expect(capture([row("drift")], { style })).toContain(style.yellow("drift"));
  });

  it("reds a failure", () => {
    expect(capture([row("error")], { style })).toContain(style.red("error"));
  });

  it("dims the rows that ask nothing of the reader", () => {
    expect(capture([row("deploy-pushes")], { style })).toContain(style.dim("deploy pushes"));
  });

  it("emits no escape sequence at all by default", () => {
    const out = capture([row("error")], {});
    expect(out).toBe(style.strip(out));
  });

  it("pads a colored cell by its visible width, so the closing verticals still line up", () => {
    const lines = capture([row("in-sync"), row("would-create")], { style })
      .split("\n")
      .filter(isGridLine);
    expect(new Set(lines.map((l) => style.strip(l).length)).size).toBe(1);
  });

  it("puts the note grey on the line under the bold heading, at different weights on purpose", () => {
    const lines = capture([row("in-sync")], { style }).split("\n");
    const heading = lines.indexOf(style.bold("Pushed by the Next Deploy"));
    expect(heading).toBeGreaterThan(-1);
    const note = lines[heading + 1] ?? "";
    expect(note).toBe(`  ${style.gray(style.strip(note).trim())}`);
  });

  it("wraps the section note to the width instead of running off the window", () => {
    const first = capture([row("in-sync")], { width: 60 })
      .split("\n")
      .filter((l) => l !== "" && !isGridLine(l));
    expect(first.every((line) => line.length <= 60)).toBe(true);
  });
});

describe("describeUntouchedZone", () => {
  const SITE_BASE = `origin: "https://x.test", pages: ["/"], robots: { rules: [{ userAgent: "*" }] }`;
  const ZONE = `{ allow: { action: "managed_challenge", paths: ["/"] } }`;
  const withSite = (body: string | null): string => {
    const dir = mkdtempSync(join(tmpdir(), "forge-untouched-"));
    roots.push(dir);
    if (body !== null) writeFileSync(join(dir, "site.ts"), body);
    return dir;
  };

  it("names the zone scope a defaulted run left alone", async () => {
    const dir = withSite(`export const siteConfig = { ${SITE_BASE}, zone: ${ZONE} };`);
    expect(await describeUntouchedZone(dir, "site.ts")).toContain("forge cf sync zone");
  });

  it("names a zone declared in shorthand, which carries no literal `zone:`, as apply's zone step reads it", async () => {
    const dir = withSite(`const zone = ${ZONE};\nexport const siteConfig = { ${SITE_BASE}, zone };`);
    expect(await describeUntouchedZone(dir, "site.ts")).toContain("forge cf sync zone");
  });

  it("is silent when the site config declares no zone — there is nothing to have missed", async () => {
    const dir = withSite(`// zone: none\nexport const siteConfig = { ${SITE_BASE} };`);
    expect(await describeUntouchedZone(dir, "site.ts")).toBeNull();
  });

  it.each([
    { case: "does not parse", body: "export const siteConfig = {" },
    { case: "fails the site schema", body: `export const siteConfig = { origin: "https://x.test", zone: ${ZONE} };` },
  ])("says the zone scope is unknown when the site config $case, rather than calling it absent", async ({ body }) => {
    expect(await describeUntouchedZone(withSite(body), "site.ts")).toBe(
      "site.ts does not load as a site config, so whether it declares zone rules is unknown — `forge cf sync zone` says why.",
    );
  });

  it("reads `config/site.config.ts` when no path is named", async () => {
    const dir = withSite(null);
    mkdirSync(join(dir, "config"));
    writeFileSync(join(dir, "config", "site.config.ts"), `export const siteConfig = { ${SITE_BASE}, zone: ${ZONE} };`);
    expect(await describeUntouchedZone(dir)).toContain("forge cf sync zone");
  });

  it("is silent when there is no site config at all", async () => {
    expect(await describeUntouchedZone(withSite(null), "site.ts")).toBeNull();
  });
});

describe("isRunFailing()", () => {
  const row = (action: SyncResult["action"]): SyncResult => ({ resourceType: "secrets", binding: "B", action });

  it("fails on a row the tool could not resolve", () => {
    expect(isRunFailing([row("in-sync"), row("error")])).toBe(true);
  });

  it("fails on a row the tool declined to write", () => {
    expect(isRunFailing([row("in-sync"), row("refused")])).toBe(true);
  });

  it("passes when every row merely reports", () => {
    expect(isRunFailing([row("in-sync"), row("remote-only"), row("would-create"), row("drift")])).toBe(false);
  });

  it("passes on no rows at all", () => {
    expect(isRunFailing([])).toBe(false);
  });

  it("fails a committed run that leaves a name to adopt, and passes a status run with one", () => {
    expect([isRunFailing([row("would-adopt")], true), isRunFailing([row("would-adopt")]), isRunFailing([row("would-adopt")], false)]).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe("credentials, from the environment alone", () => {
  type Flags = Parameters<NonNullable<ReturnType<typeof createSyncAccountCommand>["run"]>>[1];
  const NAMES = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"] as const;

  function makeProject(config: object): string {
    const dir = mkdtempSync(join(tmpdir(), "forge-cli-"));
    roots.push(dir);
    writeFileSync(join(dir, "wrangler.jsonc"), JSON.stringify(config), "utf-8");
    return join(dir, "wrangler.jsonc");
  }

  async function firstRequest(
    env: Partial<Record<(typeof NAMES)[number], string>>,
    flags: Record<string, unknown>,
    config: object = { name: "proj", kv_namespaces: [{ binding: "KV" }] },
  ): Promise<{ error: unknown; requests: { url: string; authorization: string | null }[] }> {
    const saved = { log: console.log, exitCode: process.exitCode };
    const requests: { url: string; authorization: string | null }[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(input), authorization: new Headers(init?.headers).get("Authorization") });
      return Response.json(
        { success: false, errors: [{ code: 1, message: "no request leaves this test" }], messages: [], result: null },
        { status: 409 },
      );
    }) as unknown as typeof globalThis.fetch;
    const cmd = createSyncAccountCommand({ fetch, env });
    console.log = () => {};
    try {
      await cmd.run?.([], { config: makeProject(config), resources: ["kv_namespaces"], json: true, ...flags } as Flags);
      return { error: undefined, requests };
    } catch (error) {
      return { error, requests };
    } finally {
      console.log = saved.log;
      process.exitCode = saved.exitCode ?? 0;
    }
  }

  it("authenticates from CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN", async () => {
    const { requests } = await firstRequest({ CLOUDFLARE_ACCOUNT_ID: "env-acct", CLOUDFLARE_API_TOKEN: "env-tok" }, {});
    expect(requests[0]?.url).toContain("/accounts/env-acct/");
    expect(requests[0]?.authorization).toBe("Bearer env-tok");
  });

  it("refuses before any request when CLOUDFLARE_API_TOKEN is unset, naming the Workers Scripts Edit scope", async () => {
    const { error, requests } = await firstRequest({ CLOUDFLARE_ACCOUNT_ID: "env-acct" }, {});
    expect(requests).toEqual([]);
    expect(String(error)).toBe(
      "CliError: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Account → Workers Scripts → Edit. Make it at https://dash.cloudflare.com/profile/api-tokens",
    );
  });
  const KV = [{ binding: "KV" }];
  const BOTH = { CLOUDFLARE_ACCOUNT_ID: "env-acct", CLOUDFLARE_API_TOKEN: "env-tok" };
  const ACCOUNTS = "https://api.cloudflare.com/client/v4/accounts";

  it("addresses the config's account_id over CLOUDFLARE_ACCOUNT_ID", async () => {
    const { requests } = await firstRequest(BOTH, {}, { name: "proj", account_id: "cfg-acct", kv_namespaces: KV });
    expect(requests[0]?.url).toStartWith(`${ACCOUNTS}/cfg-acct/`);
    expect(requests[0]?.authorization).toBe("Bearer env-tok");
  });

  it("addresses the top level's account_id for every environment that inherits it", async () => {
    const { error, requests } = await firstRequest(BOTH, {}, { name: "proj", account_id: "acct-top", kv_namespaces: KV, env: { staging: {} } });
    expect(error instanceof CliError).toBe(false);
    expect(requests[0]?.url).toStartWith(`${ACCOUNTS}/acct-top/`);
  });

  it.each([
    { case: "a run over every environment", flags: {} },
    { case: "a run over env.staging alone, which still reconciles the top level's bindings", flags: { env: "staging" } },
  ])("refuses an env.staging account_id differing from the top level's before any request — $case", async ({ flags }) => {
    const config = { name: "proj", account_id: "acct-top", kv_namespaces: KV, env: { staging: { account_id: "acct-staging" } } };
    const { error, requests } = await firstRequest(BOTH, flags, config);
    expect(requests).toEqual([]);
    expect(error instanceof CliError && error.kind).toBe("invalid-args");
    expect(String(error)).toContain("env.staging");
  });

  it("refuses --env dev before any request, naming forge cf dev", async () => {
    const { error, requests } = await firstRequest(BOTH, { env: "dev" }, { name: "proj", kv_namespaces: KV, env: { dev: {} } });
    expect(requests).toEqual([]);
    expect(error instanceof CliError && error.kind).toBe("invalid-args");
    expect(String(error)).toContain("`forge cf dev`");
  });

  it("still reconciles on a bare run when the config declares env.dev", async () => {
    const { error, requests } = await firstRequest(BOTH, {}, { name: "proj", kv_namespaces: KV, env: { dev: {} } });
    expect(error instanceof CliError).toBe(false);
    expect(requests.length).toBeGreaterThan(0);
  });

  it.each([
    { env: "dev", message: "`dev` is local and never provisioned remotely; run `forge cf dev` for it, or drop --env to reconcile production" },
    {
      env: "test",
      message: "`test` is local and never provisioned remotely; run `forge cf dev --tests` for it, or drop --env to reconcile production",
    },
  ])("refuses --env $env before any request, naming the forge cf dev run that serves it", async ({ env, message }) => {
    const config = { name: "proj", kv_namespaces: KV, env: { dev: {}, test: {} } };
    const { error, requests } = await firstRequest(BOTH, { env }, config);
    expect([error instanceof CliError && error.kind, (error as Error).message, requests]).toEqual(["invalid-args", message, []]);
  });

  it("skips env.dev and env.test on a bare run, reconciling neither's differing account_id", async () => {
    const config = {
      name: "proj",
      account_id: "acct-top",
      kv_namespaces: KV,
      env: { dev: { account_id: "acct-dev" }, test: { account_id: "acct-test" } },
    };
    const { error, requests } = await firstRequest(BOTH, {}, config);
    expect(error instanceof CliError).toBe(false);
    expect(requests[0]?.url).toStartWith(`${ACCOUNTS}/acct-top/`);
  });

  it.each([
    { flag: "adopt", message: "--adopt only means something alongside --commit, which is what permits a write." },
    { flag: "force", message: "--force only means something alongside --commit, which is what permits a write." },
  ])("refuses --$flag without --commit before any request", async ({ flag, message }) => {
    const { error, requests } = await firstRequest(BOTH, { [flag]: true });
    expect(requests).toEqual([]);
    expect(error instanceof CliError && error.kind).toBe("invalid-args");
    expect((error as Error).message).toBe(message);
  });

  it.each([
    {
      case: "--prune-data without --prune-resource",
      flags: { "prune-data": true },
      message: "--prune-data only means something alongside --prune-resource, which names what is deleted.",
    },
    {
      case: "--prune-resource under --no-prefix",
      flags: { "no-prefix": true, "prune-resource": ["X"] },
      message: "--prune-resource deletes a resource the project prefix proves is this project's, and under --no-prefix no name proves that",
    },
    {
      case: "--prune-resource with --resources leaving the provision section out",
      flags: { resources: ["secrets"], "prune-resource": ["X"] },
      message: "--prune-resource deletes provisioned resources, and --resources leaves the provision section out",
    },
  ])("refuses $case before any request", async ({ flags, message }) => {
    const { error, requests } = await firstRequest(BOTH, flags);
    expect(requests).toEqual([]);
    expect(error instanceof CliError && error.kind).toBe("invalid-args");
    expect((error as Error).message).toBe(message);
  });
});

describe("a secrets declaration defineSecrets refuses", () => {
  it("refuses --commit before any create request, leaving wrangler.jsonc byte-identical", async () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-cli-"));
    roots.push(dir);
    const config = join(dir, "wrangler.jsonc");
    const before = `{\n  // a comment the write-back would keep\n  "name": "proj",\n  "kv_namespaces": [{ "binding": "KV" }]\n}\n`;
    writeFileSync(config, before, "utf-8");
    const secrets = join(dir, "secrets.ts");
    writeFileSync(secrets, `export const secrets = { definitions: { APP_KEY: { kind: "root", domain: "app" } } };\n`, "utf-8");

    const requests: { method: string; url: string }[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ method: init?.method ?? "GET", url: String(input) });
      const result = (init?.method ?? "GET") === "GET" ? [] : { id: "created-id", title: "PROJ_KV" };
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }));
    }) as unknown as typeof globalThis.fetch;
    const cmd = createSyncAccountCommand({ fetch, env: CREDENTIALS });
    const saved = console.log;
    console.log = () => {};
    let error: unknown;
    try {
      await cmd.run?.([], { config, secrets, commit: true, json: true } as Parameters<NonNullable<typeof cmd.run>>[1]);
    } catch (caught) {
      error = caught;
    } finally {
      console.log = saved;
    }

    expect(String(error)).toContain("defineSecrets: APP_KEY declares no rotation guard");
    expect(requests.filter((r) => r.method === "POST")).toEqual([]);
    expect(readFileSync(config, "utf-8")).toBe(before);
  });
});

describe("Workers Builds deploy commands under --check", () => {
  type Flags = Parameters<NonNullable<ReturnType<typeof createSyncAccountCommand>["run"]>>[1];
  const REFUSED = { status: 403, body: { success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null } };

  function makeProject(scripts: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "forge-cli-"));
    roots.push(dir);
    writeFileSync(join(dir, "wrangler.jsonc"), `{ "name": "worker" }`, "utf-8");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", scripts }), "utf-8");
    return join(dir, "wrangler.jsonc");
  }

  function answer(input: string | URL | Request, settings: unknown, previewCommand: string): unknown {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/workers/scripts")) return [{ id: "worker", tag: "t1" }];
    if (path.endsWith("/previews")) return [{ preview_id: "p", branch: "feature/x", auto_build: true }];
    if (path.endsWith("/previews/p")) return { settings: { deploy_command: previewCommand } };
    return settings;
  }

  async function exitCodeOf(
    deployCommand: string,
    scripts: Record<string, string>,
    flags: Record<string, unknown>,
    previewCommand?: string,
    refuse?: "settings" | "previews",
    branch = "production",
  ): Promise<number> {
    const saved = { log: console.log, exitCode: process.exitCode };
    process.exitCode = 0;
    const settings =
      previewCommand === undefined
        ? { git_repository: { branch }, production_settings: { deploy_command: deployCommand }, previews_enabled: false }
        : {
            git_repository: { branch },
            production_settings: { deploy_command: deployCommand },
            previews_base_config: { deploy_command: "forge cf preview" },
            previews_enabled: true,
          };
    const fetch = (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      const refused = refuse === "previews" ? path.endsWith("/previews") : refuse === "settings" && path.endsWith("/builds/workers/t1");
      if (refused) return Response.json(REFUSED.body, { status: REFUSED.status });
      const result = answer(input, settings, previewCommand ?? "");
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }));
    }) as unknown as typeof globalThis.fetch;
    const cmd = createSyncAccountCommand({ fetch, env: CREDENTIALS });
    console.log = () => {};
    try {
      const config = makeProject(scripts);
      await cmd.run?.([], { config, resources: ["build_commands"], json: true, ...flags } as Flags);
      return Number(process.exitCode ?? 0);
    } finally {
      console.log = saved.log;
      process.exitCode = saved.exitCode ?? 0;
    }
  }

  it("exits 1 under --check while the deploy command runs wrangler directly", async () => {
    expect(await exitCodeOf("npx wrangler deploy", {}, { check: true })).toBe(1);
  });

  it("exits 1 under --check, and 0 on a status run, while a push to main deploys", async () => {
    expect([
      await exitCodeOf("forge cf deploy", {}, { check: true }, undefined, undefined, "main"),
      await exitCodeOf("forge cf deploy", {}, {}, undefined, undefined, "main"),
    ]).toEqual([1, 0]);
  });

  it("exits 0 on a status run with the same command", async () => {
    expect(await exitCodeOf("npx wrangler deploy", {}, {})).toBe(0);
  });

  it("exits 0 under --check when the deploy command runs forge through a script", async () => {
    expect(await exitCodeOf("bun run deploy", { deploy: "forge cf deploy" }, { check: true })).toBe(0);
  });

  it("exits 1 under --check while a Preview's own command runs wrangler directly", async () => {
    expect(await exitCodeOf("forge cf deploy", {}, { check: true }, "npx wrangler preview")).toBe(1);
  });

  it("exits 0 on a status run with the same Preview command", async () => {
    expect(await exitCodeOf("forge cf deploy", {}, {}, "npx wrangler preview")).toBe(0);
  });

  it.each(["settings", "previews"] as const)(
    "fails closed under --check when the token cannot read the %s, and passes a status run",
    async (refuse) => {
      const preview = refuse === "previews" ? "forge cf preview" : undefined;
      expect([
        await exitCodeOf("forge cf deploy", {}, { check: true }, preview, refuse),
        await exitCodeOf("forge cf deploy", {}, {}, preview, refuse),
      ]).toEqual([1, 0]);
    },
  );
});

describe("forge cf sync account — through the parser", () => {
  const SECRETS_SOURCE = join(import.meta.dir, "../../../config/secrets.ts");
  const VALIDATION_SOURCE = join(import.meta.dir, "../../../validation/validation.ts");
  // A value only provided.json holds: if it reaches any request, sync pushed a local secret.
  const LOCAL_PROVIDED = "local-provided-value-k3v9";
  const DECLARATION = `import { defineSecrets } from ${JSON.stringify(SECRETS_SOURCE)};
import { v } from ${JSON.stringify(VALIDATION_SOURCE)};

export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});
`;

  function makeApp(declared = true): string {
    const sub = join(mkdtempSync(join(tmpdir(), "forge-cli-")), "sub");
    roots.push(join(sub, ".."));
    mkdirSync(join(sub, "src", "app"), { recursive: true });
    mkdirSync(join(sub, ".forge", "secrets"), { recursive: true, mode: 0o700 });
    writeFileSync(join(sub, "wrangler.jsonc"), JSON.stringify({ name: "app", env: { dev: {}, staging: {} } }), "utf-8");
    if (declared) writeFileSync(join(sub, "src", "app", "secrets.ts"), DECLARATION, "utf-8");
    writeFileSync(join(sub, ".forge", "secrets", "provided.json"), JSON.stringify({ API_KEY: LOCAL_PROVIDED }), { encoding: "utf-8", mode: 0o600 });
    return join(sub, "wrangler.jsonc");
  }

  interface Sent {
    method: string;
    path: string;
    body: string;
  }

  class ExitSignal extends Error {}

  async function runSync(
    argv: readonly string[],
    options: { deployed?: Record<string, readonly string[]>; resources?: string } = {},
  ): Promise<{ exits: number[]; err: string[]; sent: Sent[]; exitCode: number; printed: string[] }> {
    const saved = { log: console.log, exitCode: process.exitCode };
    process.exitCode = 0;
    const sent: Sent[] = [];
    const printed: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = new URL(String(input)).pathname;
      sent.push({ method, path, body: typeof init?.body === "string" ? init.body : "" });
      const script = /\/workers\/scripts\/([^/]+)\/secrets$/.exec(path)?.[1] ?? "";
      const names = (options.deployed?.[script] ?? []).map((name) => ({ name, type: "secret_text" }));
      return Response.json({ success: true, errors: [], messages: [], result: method === "GET" ? names : null });
    }) as unknown as typeof globalThis.fetch;
    console.log = (message: string) => void printed.push(message);
    const exits: number[] = [];
    const err: string[] = [];
    let exitCode = 0;
    let exited = false;
    const io = {
      stdout: () => {},
      stderr: (message: string) => {
        if (!exited) err.push(message);
      },
      exit: (code: number): never => {
        if (!exited) exits.push(code);
        exited = true;
        throw new ExitSignal();
      },
    };
    try {
      await execute(createSyncAccountCommand({ fetch, env: CREDENTIALS }), ["--resources", options.resources ?? "secrets", "--json", ...argv], io);
    } catch (thrown) {
      if (!(thrown instanceof ExitSignal)) throw thrown;
    } finally {
      exitCode = Number(process.exitCode ?? 0);
      console.log = saved.log;
      process.exitCode = saved.exitCode ?? 0;
    }
    return { exits, err, sent, exitCode, printed };
  }

  const SCRIPTS = "/client/v4/accounts/acc/workers/scripts";

  for (const flag of ["--account-id", "--api-token"]) {
    it(`refuses ${flag} as an unknown flag before any request, quoting no value`, async () => {
      const { exits, err, sent } = await runSync(["-c", makeApp(), flag, "flag-value"]);
      expect([exits, err, sent]).toEqual([[1], [`Error: Unknown flag: ${flag}.`], []]);
    });
  }

  it("reads the declaration beside `-c sub/wrangler.jsonc`, not the working directory, and skips `dev` when no --env is named", async () => {
    const { exits, sent } = await runSync(["-c", makeApp()]);
    expect([exits, sent.map((request) => `${request.method} ${request.path}`)]).toEqual([
      [],
      [`GET ${SCRIPTS}/app/secrets`, `GET ${SCRIPTS}/app-staging/secrets`],
    ]);
  });

  it("narrows the reconcile to the Worker --env names", async () => {
    const { exits, sent } = await runSync(["-c", makeApp(), "--env", "staging"]);
    expect([exits, sent.map((request) => `${request.method} ${request.path}`)]).toEqual([[], [`GET ${SCRIPTS}/app-staging/secrets`]]);
  });

  it("refuses an --env the config does not declare before any request", async () => {
    const { exits, err, sent } = await runSync(["-c", makeApp(), "--env", "nope"]);
    expect([exits, err, sent]).toEqual([[1], ["Error: `nope` is not an environment the wrangler config declares"], []]);
  });

  it("under --commit writes only the generated root slots, never the provided value in provided.json beside the config", async () => {
    const { exits, sent } = await runSync(["-c", makeApp(), "--env", "staging", "--commit"]);
    const patches = sent.filter((request) => request.method === "PATCH");
    const written = patches.map(
      (request) => (JSON.parse(request.body) as { secrets: Record<string, { name: string; text: string; type: string }> }).secrets,
    );
    expect([
      exits,
      patches.map((request) => request.path),
      written.map((secrets) => Object.keys(secrets)),
      written.flatMap((secrets) => Object.values(secrets)).every((entry) => /^[0-9a-f]{64}$/.test(entry.text) && entry.type === "secret_text"),
      sent.filter((request) => `${request.path}${request.body}`.includes(LOCAL_PROVIDED)),
    ]).toEqual([[], [`${SCRIPTS}/app-staging/secrets-bulk`], [["APP_KEY_A", "APP_KEY_B"]], true, []]);
  });

  it("under --commit writes an optional declared name into env.dev's secrets.required alone, after the required names", async () => {
    const config = makeApp();
    writeFileSync(
      join(config, "..", "src", "app", "secrets.ts"),
      DECLARATION.replace(
        "});\n",
        '  ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.string() },\n});\n',
      ),
      "utf-8",
    );
    const { exits } = await runSync(["-c", config, "--commit"]);
    const written = JSON.parse(readFileSync(config, "utf-8")) as {
      secrets?: { required?: string[] };
      env: Record<string, { secrets?: { required?: string[] } }>;
    };
    expect([exits, written.secrets?.required, written.env.staging?.secrets?.required, written.env.dev?.secrets?.required]).toEqual([
      [],
      ["APP_KEY_A", "APP_KEY_B", "API_KEY"],
      ["APP_KEY_A", "APP_KEY_B", "API_KEY"],
      ["APP_KEY_A", "APP_KEY_B", "API_KEY", "ADMIN_APPROVAL_CODE"],
    ]);
  });

  const SETTLED = ["APP_KEY_A", "APP_KEY_B", "API_KEY"];
  const patchBodies = (sent: readonly Sent[]) =>
    sent.filter((request) => request.method === "PATCH").map((request) => [request.path, JSON.parse(request.body)]);
  const reportOf = (printed: readonly string[]) =>
    JSON.parse(printed.at(-1) ?? "null") as { pending: number; results: { binding: string; action: string }[] };

  it.each([
    {
      case: "a slot-shaped name under --prune, naming --prune-key",
      argv: ["--prune", "OLD_ROOT_A"],
      message:
        "Error: OLD_ROOT_A is key material (a key root's slot or a key ring): deleting it leaves every value sealed or signed under it unreadable. Name it with --prune-key OLD_ROOT_A once nothing sealed under it remains",
    },
    {
      case: "a key ring under --prune, naming --prune-key",
      argv: ["--prune", "APP_KEY_RING"],
      message:
        "Error: APP_KEY_RING is key material (a key root's slot or a key ring): deleting it leaves every value sealed or signed under it unreadable. Name it with --prune-key APP_KEY_RING once nothing sealed under it remains",
    },
    {
      case: "a plain name under --prune-key",
      argv: ["--prune-key", "OLD_TOKEN"],
      message: "Error: OLD_TOKEN is not a key slot or key ring; name it with --prune",
    },
    {
      case: "a declared name",
      argv: ["--prune", "API_KEY"],
      message: "Error: API_KEY is declared, and --prune deletes only a name no declaration holds",
    },
  ])("refuses $case under --commit before any request", async ({ argv, message }) => {
    const { exits, err, sent } = await runSync(["-c", makeApp(), "--env", "staging", "--commit", ...argv], {
      deployed: { "app-staging": [...SETTLED, "OLD_ROOT_A", "APP_KEY_RING", "OLD_TOKEN"] },
    });
    expect([exits, err, sent]).toEqual([[1], [message], []]);
  });

  it("refuses --prune without a declaration beside the config, before any request", async () => {
    const { exits, err, sent } = await runSync(["-c", makeApp(false), "--prune", "OLD_KEY", "--commit"]);
    expect([exits, err, sent]).toEqual([
      [1],
      ["Error: no secrets declaration beside the config, so --prune has no declaration to judge a name against"],
      [],
    ]);
  });

  it("refuses --prune when --resources leaves the secrets section out, before any request", async () => {
    const { exits, err, sent } = await runSync(["-c", makeApp(), "--prune", "OLD_KEY", "--commit"], { resources: "provision" });
    expect([exits, err, sent]).toEqual([[1], ["Error: --prune deletes deployed secrets, and --resources leaves the secrets section out"], []]);
  });

  it("under --commit without --prune deletes no stale name, sending no write", async () => {
    const { exits, sent, printed } = await runSync(["-c", makeApp(), "--env", "staging", "--commit"], {
      deployed: { "app-staging": [...SETTLED, "OLD_KEY", "APP_KEY_RING"] },
    });
    expect([exits, patchBodies(sent), reportOf(printed).results.map((row) => [row.binding, row.action])]).toEqual([
      [],
      [],
      [
        ["APP_KEY", "in-sync"],
        ["API_KEY", "unverified"],
        ["OLD_KEY", "stale"],
        ["APP_KEY_RING", "stale"],
      ],
    ]);
  });

  it.each([
    { case: "a comma list", argv: ["--prune", "OLD_KEY,OTHER"] },
    { case: "a repeated flag", argv: ["--prune", "OLD_KEY", "--prune", "OTHER"] },
  ])("under --commit deletes each name --prune gives as $case, and only those", async ({ argv }) => {
    const { exits, sent } = await runSync(["-c", makeApp(), "--env", "staging", "--commit", ...argv], {
      deployed: { "app-staging": [...SETTLED, "OLD_KEY", "OTHER", "KEPT"] },
    });
    expect([exits, patchBodies(sent)]).toEqual([[], [[`${SCRIPTS}/app-staging/secrets-bulk`, { secrets: { OLD_KEY: null, OTHER: null } }]]]);
  });

  it("under --commit deletes a stale key ring --prune-key names", async () => {
    const { exits, sent, printed } = await runSync(["-c", makeApp(), "--env", "staging", "--commit", "--prune-key", "APP_KEY_RING"], {
      deployed: { "app-staging": [...SETTLED, "APP_KEY_RING"] },
    });
    expect([exits, patchBodies(sent), reportOf(printed).results.find((row) => row.binding === "APP_KEY_RING")?.action]).toEqual([
      [],
      [[`${SCRIPTS}/app-staging/secrets-bulk`, { secrets: { APP_KEY_RING: null } }]],
      "deleted",
    ]);
  });

  it("under --check passes with only an unnamed stale name pending nothing", async () => {
    const { exits, exitCode, printed } = await runSync(["-c", makeApp(), "--env", "staging", "--check"], {
      deployed: { "app-staging": [...SETTLED, "OLD_KEY"] },
    });
    expect([exits, exitCode, reportOf(printed).pending]).toEqual([[], 0, 0]);
  });

  it("under --check fails on a stale name --prune names, shown as would-delete and counted pending", async () => {
    const { exits, exitCode, sent, printed } = await runSync(["-c", makeApp(), "--env", "staging", "--check", "--prune", "OLD_KEY"], {
      deployed: { "app-staging": [...SETTLED, "OLD_KEY"] },
    });
    const report = reportOf(printed);
    expect([exits, exitCode, patchBodies(sent), report.pending, report.results.find((row) => row.binding === "OLD_KEY")?.action]).toEqual([
      [],
      1,
      [],
      1,
      "would-delete",
    ]);
  });
});

describe("styleAction() — adoption", () => {
  const style = {
    green: (label: string) => `green:${label}`,
    yellow: (label: string) => `yellow:${label}`,
    cyan: (label: string) => `cyan:${label}`,
    red: (label: string) => `red:${label}`,
    dim: (label: string) => `dim:${label}`,
  } as unknown as Colorize;

  it("shows an adoption in green and one waiting for --adopt in yellow", () => {
    expect([styleAction("adopted", style), styleAction("would-adopt", style)]).toEqual(["green:adopted", "yellow:adopt on --commit --adopt"]);
  });
});

interface AccountHoldings {
  kv?: unknown[];
  d1?: unknown[];
  r2?: string[];
  objects?: unknown[];
  queues?: unknown[];
  scripts?: unknown[];
}

interface SyncRun {
  error: unknown;
  report: { results: SyncResult[]; notes: SyncNote[] } | undefined;
  stdout: string;
  requests: { method: string; path: string }[];
  exitCode: number;
  file: string;
  before: string;
}

async function runAgainstAccount(
  config: object,
  flags: Record<string, unknown>,
  holdings: AccountHoldings,
  sandbox?: string,
  out?: Colorize,
): Promise<SyncRun> {
  const dir = mkdtempSync(join(tmpdir(), "forge-cli-"));
  roots.push(dir);
  const path = join(dir, "wrangler.jsonc");
  const before = `${JSON.stringify(config, null, 2)}\n`;
  writeFileSync(path, before, "utf-8");

  const requests: { method: string; path: string }[] = [];
  const answer = (pathname: string): unknown => {
    if (pathname.endsWith("/workers/scripts")) return holdings.scripts ?? [];
    if (pathname.endsWith("/storage/kv/namespaces")) return holdings.kv ?? [];
    if (pathname.endsWith("/d1/database")) return holdings.d1 ?? [];
    if (pathname.endsWith("/objects")) return holdings.objects ?? [];
    if (pathname.endsWith("/r2/buckets")) return { buckets: (holdings.r2 ?? []).map((name) => ({ name })) };
    if (pathname.endsWith("/queues")) return holdings.queues ?? [];
    return [];
  };
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = new URL(String(input));
    requests.push({ method, path: `${url.pathname}${url.search}` });
    const result = method === "GET" ? answer(url.pathname) : null;
    return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }));
  }) as unknown as typeof globalThis.fetch;
  const cmd = createSyncAccountCommand({ fetch, env: { ...CREDENTIALS, ...(sandbox === undefined ? {} : { IS_SANDBOX: sandbox }) } });
  type Flags = Parameters<NonNullable<typeof cmd.run>>[1];
  const saved = { log: console.log, exitCode: process.exitCode };
  const logged: string[] = [];
  console.log = (line?: unknown) => void logged.push(String(line ?? ""));
  process.exitCode = 0;
  try {
    const ctx =
      out === undefined ? undefined : { io: { stdout: () => {}, stderr: () => {}, exit: () => undefined as never }, out, err: out, width: 100 };
    await cmd.run?.([], { config: path, json: true, ...flags } as Flags, ctx);
    const exitCode = Number(process.exitCode ?? 0);
    const stdout = logged.join("\n");
    return { error: undefined, report: JSON.parse(stdout), stdout, requests, exitCode, file: readFileSync(path, "utf-8"), before };
  } catch (error) {
    const stdout = logged.join("\n");
    return { error, report: undefined, stdout, requests, exitCode: Number(process.exitCode ?? 0), file: readFileSync(path, "utf-8"), before };
  } finally {
    console.log = saved.log;
    process.exitCode = saved.exitCode ?? 0;
  }
}

const deletesOf = (run: SyncRun) => run.requests.filter((request) => request.method === "DELETE");
const orphanRowsOf = (run: SyncRun) => (run.report?.results ?? []).filter((row) => row.local === false).map((row) => [row.binding, row.action]);

describe("cf sync — a name the project does not derive", () => {
  const config = { name: "proj", d1_databases: [{ binding: "DB", database_name: "legacy-db" }] };
  const holdings = { d1: [{ uuid: "db-l", name: "legacy-db" }] };

  it("exits 1 under --commit while one is left to adopt, writing nothing", async () => {
    const run = await runAgainstAccount(config, { commit: true, resources: ["d1_databases"] }, holdings);
    expect([run.error, run.exitCode, run.requests.filter((r) => r.method === "POST"), run.file === run.before]).toEqual([undefined, 1, [], true]);
  });

  it("binds it under --commit --adopt, writing its id back", async () => {
    const run = await runAgainstAccount(config, { commit: true, adopt: true, resources: ["d1_databases"] }, holdings);
    expect([run.error, run.exitCode]).toEqual([undefined, 0]);
    expect(run.file).toContain(`"database_id": "db-l"`);
  });
});

describe("cf sync — orphans", () => {
  const SCRIPTS = [{ id: "proj", tag: "t" }];
  const kvOrphan = { kv: [{ id: "ns-old", title: "PROJ_OLD" }], scripts: SCRIPTS };
  const KV = { resources: ["kv_namespaces"] };

  it("reports an undeclared prefixed namespace as remote-only and deletes nothing", async () => {
    const run = await runAgainstAccount({ name: "proj" }, KV, kvOrphan);
    expect([orphanRowsOf(run), deletesOf(run)]).toEqual([[["PROJ_OLD", "remote-only"]], []]);
  });

  it("deletes a namespace --prune-resource names under --commit --prune-data", async () => {
    const run = await runAgainstAccount({ name: "proj" }, { ...KV, commit: true, "prune-resource": ["PROJ_OLD"], "prune-data": true }, kvOrphan);
    expect([orphanRowsOf(run), deletesOf(run), run.exitCode]).toEqual([
      [["PROJ_OLD", "deleted"]],
      [{ method: "DELETE", path: "/client/v4/accounts/acc/storage/kv/namespaces/ns-old" }],
      0,
    ]);
  });

  it("refuses a KV orphan without --prune-data and exits 1", async () => {
    const run = await runAgainstAccount({ name: "proj" }, { ...KV, commit: true, "prune-resource": ["PROJ_OLD"] }, kvOrphan);
    expect([orphanRowsOf(run), deletesOf(run), run.exitCode]).toEqual([[["PROJ_OLD", "refused"]], [], 1]);
  });

  it("refuses a D1 orphan without --prune-data and exits 1", async () => {
    const holdings = { d1: [{ uuid: "db-old", name: "PROJ_OLD" }], scripts: SCRIPTS };
    const run = await runAgainstAccount({ name: "proj" }, { resources: ["d1_databases"], commit: true, "prune-resource": ["PROJ_OLD"] }, holdings);
    expect([orphanRowsOf(run), deletesOf(run), run.exitCode]).toEqual([[["PROJ_OLD", "refused"]], [], 1]);
  });

  it("refuses an R2 orphan without --prune-data and exits 1", async () => {
    const holdings = { r2: ["proj-old"], scripts: SCRIPTS };
    const run = await runAgainstAccount({ name: "proj" }, { resources: ["r2_buckets"], commit: true, "prune-resource": ["proj-old"] }, holdings);
    expect([orphanRowsOf(run), deletesOf(run), run.exitCode]).toEqual([[["proj-old", "refused"]], [], 1]);
  });

  it("refuses an R2 orphan that still holds objects and exits 1", async () => {
    const holdings = { r2: ["proj-old"], objects: [{ key: "a", size: 1 }], scripts: SCRIPTS };
    const flags = { resources: ["r2_buckets"], commit: true, "prune-resource": ["proj-old"], "prune-data": true };
    const run = await runAgainstAccount({ name: "proj" }, flags, holdings);
    const row = run.report?.results.find((r) => r.binding === "proj-old");
    expect([row?.action, row?.detail, deletesOf(run), run.exitCode]).toEqual([
      "refused",
      "it still holds objects, and Cloudflare deletes only an empty bucket; empty it, then prune it — nothing was sent",
      [],
      1,
    ]);
  });

  it("refuses a D1 delete in a workspace and exits 1", async () => {
    const holdings = { d1: [{ uuid: "db-old", name: "PROJ_OLD" }], scripts: SCRIPTS };
    const flags = { resources: ["d1_databases"], commit: true, "prune-resource": ["PROJ_OLD"], "prune-data": true };
    const run = await runAgainstAccount({ name: "proj" }, flags, holdings, "1");
    const row = run.report?.results.find((r) => r.binding === "PROJ_OLD");
    expect([row?.action, row?.detail, deletesOf(run), run.exitCode]).toEqual([
      "refused",
      "deleting it destroys the data in it, which is done on the host, never in a workspace (IS_SANDBOX=1); nothing was sent",
      [],
      1,
    ]);
  });

  it.each([
    { resource: "kv_namespaces", name: "SHOP_ADMIN_DB", holdings: { kv: [{ id: "ns-1", title: "SHOP_ADMIN_DB" }] } },
    { resource: "d1_databases", name: "SHOP_ADMIN_DB", holdings: { d1: [{ uuid: "db-1", name: "SHOP_ADMIN_DB" }] } },
    { resource: "r2_buckets", name: "shop-admin-db", holdings: { r2: ["shop-admin-db"] } },
    { resource: "queues", name: "shop-admin-db", holdings: { queues: [{ queue_id: "q-1", queue_name: "shop-admin-db" }] } },
  ] as { resource: string; name: string; holdings: AccountHoldings }[])(
    "sends no delete for a $resource name Worker shop may own, though the run names it, and exits 1",
    async ({ resource, name, holdings }) => {
      const flags = { resources: [resource], commit: true, "prune-resource": [name], "prune-data": true };
      const scripts = [
        { id: "shop", tag: "a" },
        { id: "shop-admin", tag: "b" },
      ];
      const run = await runAgainstAccount({ name: "shop-admin" }, flags, { ...holdings, scripts });
      expect([run.error, orphanRowsOf(run), deletesOf(run), run.exitCode]).toEqual([undefined, [[name, "refused"]], [], 1]);
    },
  );

  it("notes a --prune-resource name that matched no orphan", async () => {
    const run = await runAgainstAccount({ name: "proj" }, { ...KV, "prune-resource": ["PROJ_NOPE"] }, { scripts: SCRIPTS });
    expect(run.report?.notes).toContainEqual({
      resourceType: "kv_namespaces",
      message: "--prune-resource named PROJ_NOPE, which is no orphan this run listed; nothing was deleted",
    });
  });

  it("reports no orphan under --no-prefix, says why, and lists no Worker script", async () => {
    const run = await runAgainstAccount({ name: "proj" }, { ...KV, "no-prefix": true }, kvOrphan);
    expect(run.report?.notes).toContainEqual({
      resourceType: "kv_namespaces",
      message: "--no-prefix: no name proves a resource is this project's, so no orphan is reported",
    });
    expect(run.requests.filter((request) => request.path.includes("/workers/scripts"))).toEqual([]);
    expect(orphanRowsOf(run)).toEqual([]);
  });

  it("reports no namespace an env block declares", async () => {
    const config = { name: "proj", env: { staging: { kv_namespaces: [{ binding: "KV", id: "ns-st" }] } } };
    const run = await runAgainstAccount(config, KV, { kv: [{ id: "ns-st", title: "PROJ_STAGING_KV" }], scripts: SCRIPTS });
    expect(orphanRowsOf(run)).toEqual([]);
  });

  it("exits 1 under --check while an orphan stands", async () => {
    const run = await runAgainstAccount({ name: "proj" }, { ...KV, check: true }, kvOrphan);
    expect(run.exitCode).toBe(1);
  });
});

describe("reconcileSyncAccount — the wrangler config it reads", () => {
  it("reads wrangler.json over wrangler.jsonc when no --config names one, as wrangler does", async () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-cli-"));
    roots.push(dir);
    writeFileSync(join(dir, "wrangler.json"), JSON.stringify({ name: "from-json" }));
    writeFileSync(join(dir, "wrangler.jsonc"), JSON.stringify({ name: "from-jsonc" }));
    const fetch = (async () => Response.json({ success: true, errors: [], messages: [], result: [] })) as unknown as typeof globalThis.fetch;
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      const pass = await reconcileSyncAccount({ resources: ["kv_namespaces"] }, { fetch, env: CREDENTIALS });
      expect(pass.report.scriptName).toBe("from-json");
    } finally {
      process.chdir(cwd);
    }
  });
});

describe("reconcileSyncAccount and commitSyncConfig — the write held apart", () => {
  async function reconcileKv(commit: boolean): Promise<{ pass: SyncPass; path: string; before: string }> {
    const dir = mkdtempSync(join(tmpdir(), "forge-cli-"));
    roots.push(dir);
    const path = join(dir, "wrangler.jsonc");
    const before = `${JSON.stringify({ name: "proj", kv_namespaces: [{ binding: "KV" }] }, null, 2)}\n`;
    writeFileSync(path, before, "utf-8");
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const result = (init?.method ?? "GET") === "POST" ? { id: "ns-new", title: "PROJ_KV" } : [];
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }));
    }) as unknown as typeof globalThis.fetch;
    const pass = await reconcileSyncAccount({ config: path, commit, resources: ["kv_namespaces"] }, { fetch, env: CREDENTIALS });
    return { pass, path, before };
  }

  it("writes nothing under --commit until commitSyncConfig is called, which then writes the id back", async () => {
    const { pass, path, before } = await reconcileKv(true);
    const untouched = readFileSync(path, "utf-8") === before;
    const write = commitSyncConfig(pass, false);
    expect([untouched, pass.changed, write?.written, readFileSync(path, "utf-8").includes('"id": "ns-new"')]).toEqual([true, true, true, true]);
  });

  it("writes nothing for a run without --commit", async () => {
    const { pass, path, before } = await reconcileKv(false);
    expect([commitSyncConfig(pass, false), readFileSync(path, "utf-8") === before]).toEqual([undefined, true]);
  });

  it("writes nothing for an uncommitted pass that carries a changed config", async () => {
    const { pass, path, before } = await reconcileKv(true);
    const write = commitSyncConfig({ ...pass, report: { ...pass.report, committed: false } }, false);
    expect([pass.changed, write, readFileSync(path, "utf-8") === before]).toEqual([true, undefined, true]);
  });
});

describe("reconcileSyncAccount — what it reads before any request", () => {
  function writeConfig(config: object): string {
    const dir = mkdtempSync(join(tmpdir(), "forge-cli-"));
    roots.push(dir);
    const path = join(dir, "wrangler.jsonc");
    writeFileSync(path, JSON.stringify(config), "utf-8");
    return path;
  }

  function recordingFetch(sent: string[], answer: (path: string) => unknown = () => []): typeof globalThis.fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      sent.push(`${init?.method ?? "GET"} ${path}`);
      return Response.json({ success: true, errors: [], messages: [], result: (init?.method ?? "GET") === "GET" ? answer(path) : null });
    }) as unknown as typeof globalThis.fetch;
  }

  it("refuses a Cloudflare Pages config before any request on a run without --commit", async () => {
    const sent: string[] = [];
    const config = writeConfig({ name: "site", pages_build_output_dir: "dist" });
    const env = { CLOUDFLARE_API_TOKEN: "tok" };
    const refusal = await reconcileSyncAccount({ config, resources: ["kv_namespaces"] }, { fetch: recordingFetch(sent), env }).catch(
      (error: unknown) => error,
    );
    expect([String(refusal), sent]).toEqual([
      "CliError: site declares `pages_build_output_dir`, a Cloudflare Pages project — forge supports Workers only. Remove it and deploy site as a Worker.",
      [],
    ]);
  });

  it("reads IS_SANDBOX from the environment it was given, refusing a data-destroying delete", async () => {
    const saved = process.env.IS_SANDBOX;
    delete process.env.IS_SANDBOX;
    const sent: string[] = [];
    const answer = (path: string): unknown =>
      path.endsWith("/d1/database") ? [{ uuid: "db-old", name: "PROJ_OLD" }] : path.endsWith("/workers/scripts") ? [{ id: "proj", tag: "t" }] : [];
    try {
      const pass = await reconcileSyncAccount(
        { config: writeConfig({ name: "proj" }), resources: ["d1_databases"], commit: true, "prune-resource": ["PROJ_OLD"], "prune-data": true },
        { fetch: recordingFetch(sent, answer), env: { ...CREDENTIALS, IS_SANDBOX: "1" } },
      );
      const row = pass.report.results.find((r) => r.binding === "PROJ_OLD");
      expect([row?.action, sent.filter((request) => request.startsWith("DELETE"))]).toEqual(["refused", []]);
    } finally {
      if (saved !== undefined) process.env.IS_SANDBOX = saved;
    }
  });
});

describe("forge cf sync over an id --commit would write back", () => {
  const holdings = { scripts: [{ id: "shop", tag: "t" }], d1: [{ uuid: "live", name: "SHOP_DB" }], kv: [{ id: "kv-1", title: "SHOP_KV" }] };

  it.each([
    ["a stale D1 id", { d1_databases: [{ binding: "DB", database_name: "SHOP_DB", database_id: "dead" }] }],
    ["a KV namespace with no id", { kv_namespaces: [{ binding: "KV" }] }],
  ])("exits 1 under --check and counts one update for %s", async (_what, bindings) => {
    const run = await runAgainstAccount({ name: "shop", ...bindings }, { check: true, resources: ["provision"] }, holdings);
    expect(run.exitCode).toBe(1);
    expect(summarizeCommit(run.report?.results ?? [])).toContain("--commit would update 1.");
  });
});

describe("forge cf sync --check over an environment's D1 binding", () => {
  const config = {
    name: "proj",
    d1_databases: [{ binding: "DB", database_name: "proj-db", database_id: "db-prod" }],
    env: { staging: { d1_databases: [{ binding: "DB", database_name: "gone", database_id: "deleted-id" }] } },
  };
  const holdings = { scripts: [{ id: "proj", tag: "t" }], d1: [{ uuid: "db-prod", name: "proj-db" }] };

  it("exits 1 while env.staging names a database the account does not hold, and a status run exits 0", async () => {
    const checked = await runAgainstAccount(config, { check: true, resources: ["d1_databases"] }, holdings);
    const status = await runAgainstAccount(config, { resources: ["d1_databases"] }, holdings);
    expect([checked.exitCode, status.exitCode]).toEqual([1, 0]);
  });
});
