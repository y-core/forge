import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { StringFlagDef } from "../../cli/types";
import { resolveColorLevel } from "../../term/capability";
import { createColorize, PLAIN } from "../../term/color";
import { RESOURCE_TYPES } from "../types";
import type { SyncNote, SyncResult } from "../types";
import {
  createSyncAccountCommand,
  describeUntouchedZone,
  failsRun,
  parseResources,
  pendingRows,
  printResults,
  resolveRotation,
  summariseCommit,
} from "./commands";
import { GENERATE_MARKER } from "./handlers/devvars";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// A grid line, by the characters the `single` border draws: a rule corner, a junction, or a
// vertical. Named once so switching border presets is one edit rather than nine.
const isGridLine = (line: string) => /^[┌│├└]/.test(line.trimStart());

/** The note a section prints on the line under its title. */
const noteUnder = (lines: readonly string[], title: string) => lines[lines.indexOf(title) + 1]?.trim();

describe("createSyncAccountCommand()", () => {
  it("returns a command named account — the Cloudflare scope it reconciles", () => {
    const cmd = createSyncAccountCommand();
    expect(cmd.name).toBe("account");
  });

  it("has account-id and api-token flags", () => {
    const cmd = createSyncAccountCommand();
    expect(cmd.flags["account-id"]).toBeDefined();
    expect(cmd.flags["api-token"]).toBeDefined();
  });

  it("has config flag with default", () => {
    const cmd = createSyncAccountCommand();
    expect(cmd.flags.config).toBeDefined();
    expect((cmd.flags.config as StringFlagDef).default).toBe("wrangler.jsonc");
  });

  it("gates every mutation behind --commit", () => {
    const cmd = createSyncAccountCommand();
    expect(cmd.flags.commit).toBeDefined();
    expect(cmd.flags.commit?.description).toMatch(/nothing is written anywhere/);
  });

  it("offers --force only as a modifier on the committing path", () => {
    const cmd = createSyncAccountCommand();
    expect(cmd.flags.force?.description).toMatch(/With --commit/);
  });

  it("says in its description that it is read-only without --commit", () => {
    expect(createSyncAccountCommand().description).toMatch(/Read-only unless --commit/);
  });
});

describe("the command surface is exactly two modes", () => {
  it("offers --commit as the only switch between them", () => {
    // `--dry-run` and a separate `status` command were both spellings of the
    // default. A second way to say "do nothing" is a second thing to keep honest.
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
    expect(parseResources("local")).toEqual(["local_vars"]);
    expect(parseResources("rotate")).toEqual(["rotatable_secrets"]);
    // `commit` spans both halves of `--commit`, which the report shows as two sections. The token
    // predates the split and is in scripts, so it keeps meaning every type it used to.
    expect(parseResources("commit")).toEqual(["secrets", "kv_namespaces", "d1_databases", "r2_buckets", "queues"]);
    expect(parseResources("secrets")).toEqual(["secrets"]);
    expect(parseResources("provision")).toEqual(["kv_namespaces", "d1_databases", "r2_buckets", "queues"]);
  });

  it("resolves the catch-all category to whatever no other section claimed", () => {
    // Derived, not listed: `-r deploy` and the section it names must not be able to
    // disagree about which types they cover.
    const deploy = parseResources("deploy") ?? [];
    expect(deploy).toContain("vars");
    expect(deploy).toContain("ratelimits");
    expect(deploy).not.toContain("secrets");
    expect(deploy).not.toContain("local_vars");
  });

  it("expands build to the Workers Builds variables alone, which the catch-all deploy category does not claim", () => {
    expect(parseResources("build")).toEqual(["build_vars"]);
    expect(parseResources("deploy")).not.toContain("build_vars");
    expect(parseResources("commit")).not.toContain("build_vars");
  });

  it("expands ci to the Workers Builds deploy commands alone, which build does not claim", () => {
    expect(parseResources("ci")).toEqual(["build_commands"]);
    expect(parseResources("build")).not.toContain("build_commands");
  });

  it("dedupes a category overlapping a type named alongside it", () => {
    // `-r commit,secrets` would otherwise run the secrets handler twice.
    expect(parseResources("commit,secrets")).toEqual(["secrets", "kv_namespaces", "d1_databases", "r2_buckets", "queues"]);
  });

  it("accepts every declared resource type", () => {
    expect(parseResources(RESOURCE_TYPES.join(","))).toEqual([...RESOURCE_TYPES]);
  });

  it("rejects a near-miss rather than silently filtering it away", () => {
    // `ratelimit` (singular) previously produced "No bindings found." — a typo
    // rendered as a fact about the account.
    expect(() => parseResources("ratelimit")).toThrow(/Unknown resource: ratelimit/);
  });

  it("names every unknown type and lists the valid ones", () => {
    expect(() => parseResources("vars,nope,alsonope")).toThrow(/Unknown resources: nope, alsonope/);
    expect(() => parseResources("nope")).toThrow(
      /Valid categories: local, deploy, secrets, provision, rotate, build, ci, commit; types: kv_namespaces, /,
    );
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

  const LOCAL: SyncResult = { resourceType: "local_vars", binding: "LOG_LEVEL", action: "local-only", local: true };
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
  const ROTATABLE: SyncResult = {
    resourceType: "rotatable_secrets",
    binding: "INTERNAL_API_TOKEN",
    remoteName: "INTERNAL_API_TOKEN",
    action: "would-rotate",
    local: true,
    remote: false,
  };
  const ALL = [LOCAL, VAR, DECLARED, SECRET, PROVISIONED, ROTATABLE];

  const headings = (lines: string[]) => lines.filter((l) => l.length > 0 && !l.startsWith(" "));

  it("says nothing was found when there is nothing to report", () => {
    expect(capture([])).toEqual(["No bindings found."]);
  });

  it("names the surface once, in a banner above the sections", () => {
    const lines = capture(ALL);
    expect(lines[0]).toBe("worker script · commands-fixture");
    // Not once per row, which is what the `Detail` column used to do.
    expect(lines.filter((l) => l.includes("worker script"))).toEqual(["worker script · commands-fixture"]);
  });

  it("groups the rows by actor, into five sections", () => {
    // Reversed on the way in: the order is the report's, not the handlers'.
    expect(headings(capture([...ALL].reverse()))).toEqual([
      "worker script · commands-fixture",
      "Local Only",
      "Pushed by the Next Deploy",
      "Created by --commit",
      "Provisioned by --commit",
      "Rotated by --commit",
    ]);
  });

  it("puts a var and a declared binding under the same actor", () => {
    const lines = capture([VAR, DECLARED]);
    expect(headings(lines)).toHaveLength(2);
    expect(lines.some((l) => l.includes("BASE_URL") && isGridLine(l))).toBe(true);
    expect(lines.some((l) => l.includes("MAIN_LIMITER"))).toBe(true);
  });

  it("separates a secret from a provisioned binding, which --commit treats differently", () => {
    // A secret is created under its own name and gets no id; a KV namespace is created as
    // `PREFIX_BINDING` and its id is written back. One heading could not state both rules.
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
      ".dev.vars declared keys with no marker and no matching vars in wrangler.jsonc",
      "wrangler.jsonc declared keys; `deploy` writes them, sync only reports",
      ".dev.vars secrets marked '# forge:push' or '# forge:ring', created remotely under their own name; an existing one is never overwritten",
      "Bindings created as COMMANDS_<BINDING> with the id written back into wrangler.jsonc",
      ".dev.vars keys marked '# forge:generate'; --commit generates remote secret; --rotate rotates secrets",
    ]);
  });

  it("names the convention without a prefix when there is none", () => {
    const lines = capture([PROVISIONED], "commands-fixture", "");
    expect(noteUnder(lines, "Provisioned by --commit")).toBe("Bindings created as <BINDING> with the id written back into wrangler.jsonc");
  });

  it("spells each action for a reader rather than printing the enum", () => {
    const body = capture(ALL).filter(isGridLine);
    expect(body.some((l) => l.includes("local only"))).toBe(true);
    expect(body.some((l) => l.includes("deploy pushes"))).toBe(true);
    expect(body.some((l) => l.includes("create on --commit"))).toBe(true);
    expect(body.some((l) => l.includes("rotate on --commit"))).toBe(true);
    expect(body.some((l) => l.includes("would-create"))).toBe(false);
  });

  it("borders the cells and rules off each section's headings", () => {
    expect(capture([LOCAL]).slice(-5)).toEqual([
      "  ┌───────────┬────────────┐",
      "  │ Binding   │ Action     │",
      "  ├───────────┼────────────┤",
      "  │ LOG_LEVEL │ local only │",
      "  └───────────┴────────────┘",
    ]);
  });

  it("shows which side each name was found on", () => {
    const orphan: SyncResult = { ...SECRET, binding: "OLD_KEY", remoteName: "OLD_KEY", action: "remote-only", local: false, remote: true };
    const lines = capture([SECRET, orphan]);
    expect(lines.find((l) => l.includes("EMAIL_API_KEY"))).toBe("  │ EMAIL_API_KEY │ yes   │ no     │ create on --commit │");
    expect(lines.find((l) => l.includes("OLD_KEY"))).toBe("  │ OLD_KEY       │ no    │ yes    │ remote only        │");
  });

  it("leaves a presence cell blank for a side that was never queried", () => {
    // A declarative binding knows nothing about the remote; "no" would be a claim,
    // and here the whole Remote column is empty, so it is dropped.
    expect(capture([{ ...DECLARED, remote: undefined }]).slice(-5)).toEqual([
      "  ┌────────────┬──────────────┬───────┬───────────────┐",
      "  │ Type       │ Binding      │ Local │ Action        │",
      "  ├────────────┼──────────────┼───────┼───────────────┤",
      "  │ ratelimits │ MAIN_LIMITER │ yes   │ deploy pushes │",
      "  └────────────┴──────────────┴───────┴───────────────┘",
    ]);
  });

  it("omits the presence columns from Local Only, where they would be constant", () => {
    expect(capture([LOCAL]).at(-4)).toBe("  │ Binding   │ Action     │");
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
    expect(capture([ROTATABLE]).some((l) => l.includes("rotatable_secrets"))).toBe(false);
  });

  it("drops Remote Name from a section where it never differs from Binding", () => {
    expect(capture([VAR, ROTATABLE]).some((l) => l.includes("Remote Name"))).toBe(false);
  });

  it("keeps Remote Name in the section that actually has one", () => {
    const lines = capture([VAR, PROVISIONED]);
    expect(lines.some((l) => l.includes("COMMANDS_SESSIONS"))).toBe(true);
    // Still absent from the deploy section, whose columns are computed on its own.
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
});

describe("summariseCommit()", () => {
  const row = (action: SyncResult["action"]): SyncResult => ({ resourceType: "secrets", binding: "S", action });

  it("names what --commit would do, so the next step is not a guess", () => {
    expect(summariseCommit([row("would-create"), row("would-create"), row("would-rotate")])).toBe(
      "(status only — nothing was written. --commit would create 2 and rotate 1. Re-run with --commit to apply.)",
    );
  });

  it("counts only the pending work, not what a deploy owns", () => {
    expect(summariseCommit([row("would-create"), row("deploy-pushes"), row("drift"), row("remote-only")])).toBe(
      "(status only — nothing was written. --commit would create 1. Re-run with --commit to apply.)",
    );
  });

  const build = (action: SyncResult["action"]): SyncResult => ({ resourceType: "build_vars", binding: "BUN_VERSION", action });

  it("counts a build variable's drift as an update, since --commit overwrites it", () => {
    expect(summariseCommit([build("drift")])).toBe("(status only — nothing was written. --commit would update 1. Re-run with --commit to apply.)");
  });

  it("still leaves a var's drift to the deploy", () => {
    expect(summariseCommit([{ resourceType: "vars", binding: "V", action: "drift" }])).toBe(
      "(status only — nothing was written, and --commit would change nothing here.)",
    );
  });

  it("lists creates, rotates and updates together in that order", () => {
    expect(summariseCommit([build("drift"), row("would-rotate"), build("would-create")])).toBe(
      "(status only — nothing was written. --commit would create 1 and rotate 1 and update 1. Re-run with --commit to apply.)",
    );
  });

  it("says so plainly when there is nothing to apply", () => {
    // Previously identical to the footer above — a run with six secrets waiting read
    // exactly like one with nothing to do.
    expect(summariseCommit([row("in-sync"), row("deploy-pushes")])).toBe(
      "(status only — nothing was written, and --commit would change nothing here.)",
    );
  });
});

describe("pendingRows()", () => {
  // Spread rather than a defaulted parameter: passing `undefined` explicitly would
  // trigger the default and silently test the opposite of the "never queried" case.
  const row = (action: SyncResult["action"], remote?: Partial<Pick<SyncResult, "remote">>): SyncResult => ({
    resourceType: "secrets",
    binding: "S",
    action,
    remote: false,
    ...remote,
  });
  const unqueried = (action: SyncResult["action"]): SyncResult => ({ resourceType: "secrets", binding: "S", action });

  it("counts the rows a reader would act on", () => {
    const pending = pendingRows([row("would-create"), row("would-rotate"), row("drift", { remote: true }), row("remote-only", { remote: true })]);
    expect(pending).toHaveLength(4);
  });

  it("settles a row verified equal, deliberately local, or already written", () => {
    const settled = [
      row("in-sync", { remote: true }),
      row("local-only"),
      row("created", { remote: true }),
      row("updated", { remote: true }),
      row("rotated", { remote: true }),
    ];
    expect(pendingRows(settled)).toEqual([]);
  });

  it("settles a row whose remote was never queried", () => {
    // A declarative binding is reported `deploy-pushes` on every run because nothing
    // reads it. "We did not look" is not evidence of drift, and must not fail a check.
    expect(pendingRows([unqueried("deploy-pushes")])).toEqual([]);
    expect(pendingRows([row("deploy-pushes")])).toHaveLength(1);
  });
});

describe("--check and --json", () => {
  const cmd = createSyncAccountCommand();

  it("declares both flags", () => {
    expect(cmd.flags.check).toBeDefined();
    expect(cmd.flags.json).toBeDefined();
    expect(cmd.flags.yes).toBeDefined();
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

  // FORCE_COLOR=3 defeats isTTY, NO_COLOR and CI detection alike, so asserting under it is the
  // only way these guarantees are not passing by accident.
  describe("under FORCE_COLOR=3", () => {
    const results: SyncResult[] = [
      { resourceType: "vars", binding: "BASE_URL", remoteName: "BASE_URL", action: "deploy-pushes", local: true, remote: false },
    ];

    it("resolves a real color level, so the guard below is doing the work", () => {
      expect(resolveColorLevel({ env: { FORCE_COLOR: "3", NO_COLOR: "1", CI: "1" }, isTTY: false })).toBe(3);
    });

    it("writes the document and nothing else, byte for byte", () => {
      const report = { scriptName: "proj", results, pending: pendingRows(results).length };
      expect(JSON.stringify(report, null, 2)).toBe(createColorize(3).strip(JSON.stringify(report, null, 2)));
    });

    it("emits no escape sequence from the table renderer PLAIN selects", () => {
      const written: string[] = [];
      const original = console.log;
      console.log = (line?: unknown) => void written.push(String(line ?? ""));
      try {
        printResults(results, "proj", "PROJ", [], { style: PLAIN });
      } finally {
        console.log = original;
      }
      expect(written.join("\n")).toBe(createColorize(3).strip(written.join("\n")));
    });

    it("would have emitted one had a styler been passed instead", () => {
      const written: string[] = [];
      const original = console.log;
      console.log = (line?: unknown) => void written.push(String(line ?? ""));
      try {
        printResults(results, "proj", "PROJ", [], { style: createColorize(3) });
      } finally {
        console.log = original;
      }
      expect(written.join("\n")).not.toBe(createColorize(3).strip(written.join("\n")));
    });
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
    // Asserts the shape, not the prose: what a note *says* is settled once, in the wording tests
    // above, and repeating it here only means rewording one note breaks two tests.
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

describe("--rotate and --local", () => {
  const cmd = createSyncAccountCommand();
  type Flags = Parameters<NonNullable<typeof cmd.run>>[1];

  function makeProject(devVars: string): string {
    const dir = mkdtempSync(join(tmpdir(), "forge-cli-"));
    roots.push(dir);
    writeFileSync(join(dir, "wrangler.jsonc"), `{ "name": "proj" }`, "utf-8");
    writeFileSync(join(dir, ".dev.vars"), devVars, "utf-8");
    return join(dir, "wrangler.jsonc");
  }

  function run(flags: Record<string, unknown>): void | Promise<void> {
    return cmd.run?.([], flags as Flags);
  }

  it("declares both flags", () => {
    expect(cmd.flags.rotate).toBeDefined();
    expect(cmd.flags.local).toBeDefined();
  });

  it("points at the marker in the flag's own help", () => {
    expect(cmd.flags.rotate?.description).toContain(GENERATE_MARKER);
  });

  it("rejects --local without --rotate rather than inventing a mode", () => {
    expect(() => run({ local: true })).toThrow(/--local only means something alongside --rotate/);
  });

  it("refuses to rotate a key that is not marked, naming the file", () => {
    const config = makeProject("STRIPE_KEY=sk_live_x\n");
    expect(() => run({ local: true, config, rotate: "STRIPE_KEY" })).toThrow(/Not marked rotatable/);
  });

  it("refuses a name absent from .dev.vars", () => {
    const config = makeProject(`${GENERATE_MARKER}\nINTERNAL_API_TOKEN=v\n`);
    expect(() => run({ local: true, config, rotate: "TYPO" })).toThrow(/Not defined in/);
  });

  it("rejects an empty --rotate", () => {
    const config = makeProject(`${GENERATE_MARKER}\nINTERNAL_API_TOKEN=v\n`);
    expect(() => run({ local: true, config, rotate: " , " })).toThrow(/--rotate was empty/);
  });

  it("writes nothing to .dev.vars without --commit", async () => {
    const config = makeProject(`${GENERATE_MARKER}\nINTERNAL_API_TOKEN=keep-me\n`);
    const devVars = join(dirname(config), ".dev.vars");
    await run({ local: true, config, rotate: "INTERNAL_API_TOKEN" });
    expect(readFileSync(devVars, "utf-8")).toContain("INTERNAL_API_TOKEN=keep-me");
  });

  it("expands --local --rotate all to every rotate- or ring-marked key, and only those", () => {
    const config = makeProject(`${GENERATE_MARKER}\nA=1\n# forge:push\nB=2\nC=3\n${GENERATE_MARKER}\nD=4\n# forge:ring\nE=5\n`);
    expect(resolveRotation("all", config, { local: true })).toEqual(["A", "D", "E"]);
  });

  it("leaves every ring out of --rotate all bound for Cloudflare", () => {
    const config = makeProject(`${GENERATE_MARKER}\nA=1\n# forge:ring\nE=5\n`);
    expect(resolveRotation("all", config)).toEqual(["A"]);
  });

  describe("a ring bound for Cloudflare", () => {
    const auth = { "account-id": "acct", "api-token": "token" };

    async function runCountingRequests(flags: Record<string, unknown>): Promise<{ error: unknown; requests: number }> {
      const original = globalThis.fetch;
      let requests = 0;
      globalThis.fetch = (async () => {
        requests += 1;
        throw new Error("no request may be made");
      }) as unknown as typeof globalThis.fetch;
      try {
        await run({ ...auth, ...flags });
        return { error: undefined, requests };
      } catch (error) {
        return { error, requests };
      } finally {
        globalThis.fetch = original;
      }
    }

    it("refuses --commit --rotate RING before any request, and says production rings are rotated by hand", async () => {
      const config = makeProject("# forge:ring\nAPP_SEAL_KEY_RING=new-key,old-key\n");
      const { error, requests } = await runCountingRequests({ commit: true, yes: true, config, rotate: "APP_SEAL_KEY_RING" });

      expect(requests).toBe(0);
      expect(String(error)).toContain("Refusing to rotate a key ring on Cloudflare from .dev.vars: APP_SEAL_KEY_RING");
      expect(String(error)).toContain("prepend a fresh key to the current production ring, then run `wrangler secret put <NAME>`");
      expect(String(error)).toContain('"Rotating a key ring" in the forge cf README');
    });

    it("refuses --rotate RING without --commit too, since the preview is of a refused write", async () => {
      const config = makeProject("# forge:ring\nAPP_SEAL_KEY_RING=new-key,old-key\n");
      const { error, requests } = await runCountingRequests({ config, rotate: "APP_SEAL_KEY_RING" });
      expect(requests).toBe(0);
      expect(String(error)).toContain("Refusing to rotate a key ring");
    });

    it("finds nothing for --commit --rotate all when only rings are marked, rather than writing one", async () => {
      const config = makeProject("# forge:ring\nAPP_SEAL_KEY_RING=new-key,old-key\n");
      const { error, requests } = await runCountingRequests({ commit: true, yes: true, config, rotate: "all" });
      expect(requests).toBe(0);
      expect(String(error)).toContain('--rotate all found no keys marked "# forge:generate" in');
    });
  });

  it("prepends to a ring under --local --commit without asking, since no key is destroyed", async () => {
    const config = makeProject("# forge:ring\nAPP_SEAL_KEY_RING=old-key\n");
    const devVars = join(dirname(config), ".dev.vars");

    await run({ local: true, commit: true, config, rotate: "APP_SEAL_KEY_RING" });

    expect(readFileSync(devVars, "utf-8")).toMatch(/^# forge:ring\nAPP_SEAL_KEY_RING=[0-9a-f]{64},old-key\n$/);
  });

  describe("what --local --commit --rotate says about Cloudflare afterwards", () => {
    async function captureLocalRotate(devVars: string, rotate: string): Promise<string[]> {
      const config = makeProject(devVars);
      const written: string[] = [];
      const original = console.log;
      console.log = (line?: unknown) => void written.push(String(line ?? ""));
      try {
        await run({ local: true, commit: true, yes: true, config, rotate });
      } finally {
        console.log = original;
      }
      return written;
    }

    it("names only the by-hand route after a ring-only rotation, since --commit --rotate refuses a ring", async () => {
      const lines = await captureLocalRotate("# forge:ring\nAPP_SEAL_KEY_RING=old-key\n", "APP_SEAL_KEY_RING");
      expect(lines.filter((line) => line.includes("--commit --rotate"))).toEqual([]);
      expect(lines.at(-1)).toContain("A deployed key ring is rotated by hand");
    });

    it("names only a mixed rotation's generated secrets for --commit --rotate, leaving the ring to the by-hand route", async () => {
      const devVars = `${GENERATE_MARKER}\nINTERNAL_API_TOKEN=old\n# forge:ring\nAPP_SEAL_KEY_RING=old-key\n${GENERATE_MARKER}\nPARTNER_API_TOKEN=old\n`;
      const lines = await captureLocalRotate(devVars, "all");
      const hints = lines.filter((line) => line.includes("--commit --rotate"));
      expect(hints).toEqual([
        "Cloudflare is unchanged — rotate there with --commit --rotate INTERNAL_API_TOKEN,PARTNER_API_TOKEN, without --local.",
      ]);
      expect(hints[0]).not.toContain("APP_SEAL_KEY_RING");
      expect(lines.at(-1)).toContain("A deployed key ring is rotated by hand");
    });
  });

  it("refuses --rotate all when nothing is marked, rather than silently doing nothing", () => {
    const config = makeProject("# forge:push\nSTRIPE_KEY=v\n");
    expect(() => resolveRotation("all", config)).toThrow(/found no keys marked "# forge:generate"/);
  });

  it("rotates every marked key when --local --rotate all is given", async () => {
    const config = makeProject(`${GENERATE_MARKER}\nA=old-a\n${GENERATE_MARKER}\nB=old-b\nKEEP=keep-me\n`);
    const devVars = join(dirname(config), ".dev.vars");

    await run({ local: true, commit: true, yes: true, config, rotate: "all" });

    const after = readFileSync(devVars, "utf-8");
    expect(after).not.toContain("old-a");
    expect(after).not.toContain("old-b");
    expect(after).toContain("KEEP=keep-me");
  });

  it("refuses to rotate without a terminal unless --yes says so deliberately", async () => {
    // The marker says a key *may* be regenerated; it does not say this run should.
    // Silence from a pipe is not consent, and the old values cannot be recovered.
    const config = makeProject(`${GENERATE_MARKER}\nINTERNAL_API_TOKEN=keep-me\n`);
    expect(run({ local: true, commit: true, config, rotate: "INTERNAL_API_TOKEN" })).rejects.toThrow(
      /Refusing to rotate 1 secret .* without a terminal to confirm at: INTERNAL_API_TOKEN/s,
    );
  });

  it("leaves the file untouched when it refuses", async () => {
    const config = makeProject(`${GENERATE_MARKER}\nINTERNAL_API_TOKEN=keep-me\n`);
    const devVars = join(dirname(config), ".dev.vars");
    await Promise.resolve(run({ local: true, commit: true, config, rotate: "INTERNAL_API_TOKEN" })).catch(() => {});
    expect(readFileSync(devVars, "utf-8")).toContain("INTERNAL_API_TOKEN=keep-me");
  });

  it("asks nothing when there is nothing to rotate", async () => {
    // A read-only run never reaches the prompt, --yes or not.
    const config = makeProject(`${GENERATE_MARKER}\nINTERNAL_API_TOKEN=keep-me\n`);
    await run({ local: true, config, rotate: "INTERNAL_API_TOKEN" });
    expect(readFileSync(join(dirname(config), ".dev.vars"), "utf-8")).toContain("INTERNAL_API_TOKEN=keep-me");
  });

  it("rotates the local value under --commit, and needs no credentials to do it", async () => {
    // --local touches no API, so it must not go looking for an account id or token.
    const config = makeProject(`${GENERATE_MARKER}\nINTERNAL_API_TOKEN=old\nSTRIPE_KEY=sk_live_x\n`);
    const devVars = join(dirname(config), ".dev.vars");

    await run({ local: true, commit: true, yes: true, config, rotate: "INTERNAL_API_TOKEN" });

    const after = readFileSync(devVars, "utf-8");
    expect(after).not.toContain("INTERNAL_API_TOKEN=old");
    expect(after).toMatch(/INTERNAL_API_TOKEN=[0-9a-f]{64}\n/);
    expect(after).toContain("STRIPE_KEY=sk_live_x");
  });
});

describe("describeUntouchedZone", () => {
  const withSite = (body: string | null): string => {
    const dir = mkdtempSync(join(tmpdir(), "forge-untouched-"));
    if (body !== null) writeFileSync(join(dir, "site.ts"), body);
    return dir;
  };

  it("names the zone scope a defaulted run left alone", () => {
    const dir = withSite('export default { origin: "https://x.test", zone: { apex: "x.test" } };');
    expect(describeUntouchedZone(dir, "site.ts")).toContain("forge cf sync zone");
    rmSync(dir, { recursive: true, force: true });
  });

  it("is silent when the site config declares no zone — there is nothing to have missed", () => {
    const dir = withSite('export default { origin: "https://x.test" };');
    expect(describeUntouchedZone(dir, "site.ts")).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads `config/site.config.ts` when no path is named", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-untouched-"));
    mkdirSync(join(dir, "config"));
    writeFileSync(join(dir, "config", "site.config.ts"), 'export default { origin: "https://x.test", zone: { apex: "x.test" } };');
    expect(describeUntouchedZone(dir)).toContain("forge cf sync zone");
    rmSync(dir, { recursive: true, force: true });
  });

  it("is silent when there is no site config at all", () => {
    const dir = withSite(null);
    expect(describeUntouchedZone(dir, "site.ts")).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("failsRun()", () => {
  const row = (action: SyncResult["action"]): SyncResult => ({ resourceType: "secrets", binding: "B", action });

  it("fails on a row the tool could not resolve", () => {
    expect(failsRun([row("in-sync"), row("error")])).toBe(true);
  });

  // A refusal is the tool declining to write, which is a decision the run must carry out to its
  // exit code — otherwise `--check` reports the conflict and still exits 0.
  it("fails on a row the tool declined to write", () => {
    expect(failsRun([row("in-sync"), row("refused")])).toBe(true);
  });

  it("passes when every row merely reports", () => {
    expect(failsRun([row("in-sync"), row("remote-only"), row("would-create"), row("drift")])).toBe(false);
  });

  it("passes on no rows at all", () => {
    expect(failsRun([])).toBe(false);
  });
});

describe("credentials, from flags alone", () => {
  const cmd = createSyncAccountCommand();
  type Flags = Parameters<NonNullable<typeof cmd.run>>[1];
  const NAMES = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"] as const;

  function makeProject(): string {
    const dir = mkdtempSync(join(tmpdir(), "forge-cli-"));
    roots.push(dir);
    writeFileSync(join(dir, "wrangler.jsonc"), `{ "name": "proj", "kv_namespaces": [{ "binding": "KV" }] }`, "utf-8");
    return join(dir, "wrangler.jsonc");
  }

  async function firstRequest(
    env: Partial<Record<(typeof NAMES)[number], string>>,
    flags: Record<string, unknown>,
  ): Promise<{ error: unknown; requests: { url: string; authorization: string | null }[] }> {
    const saved = { fetch: globalThis.fetch, log: console.log, exitCode: process.exitCode, env: NAMES.map((name) => process.env[name]) };
    const requests: { url: string; authorization: string | null }[] = [];
    for (const name of NAMES) delete process.env[name];
    Object.assign(process.env, env);
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(input), authorization: new Headers(init?.headers).get("Authorization") });
      throw new Error("no request leaves this test");
    }) as unknown as typeof globalThis.fetch;
    console.log = () => {};
    try {
      await cmd.run?.([], { config: makeProject(), resources: ["kv_namespaces"], json: true, ...flags } as Flags);
      return { error: undefined, requests };
    } catch (error) {
      return { error, requests };
    } finally {
      globalThis.fetch = saved.fetch;
      console.log = saved.log;
      process.exitCode = saved.exitCode ?? 0;
      for (const [index, name] of NAMES.entries()) {
        const value = saved.env[index];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }

  it("authenticates from --account-id and --api-token, whatever the environment holds", async () => {
    const { requests } = await firstRequest(
      { CLOUDFLARE_ACCOUNT_ID: "env-acct", CLOUDFLARE_API_TOKEN: "env-tok" },
      { "account-id": "flag-acct", "api-token": "flag-tok" },
    );
    expect(requests[0]?.url).toContain("/accounts/flag-acct/");
    expect(requests[0]?.authorization).toBe("Bearer flag-tok");
  });

  it("refuses before any request when no flag is given, even with both variables exported", async () => {
    const { error, requests } = await firstRequest({ CLOUDFLARE_ACCOUNT_ID: "env-acct", CLOUDFLARE_API_TOKEN: "env-tok" }, {});
    expect(requests).toEqual([]);
    expect(String(error)).toContain("--account-id and --api-token are not given. Pass both to a remote command");
  });
});

describe("Workers Builds deploy commands under --check", () => {
  const cmd = createSyncAccountCommand();
  type Flags = Parameters<NonNullable<typeof cmd.run>>[1];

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
  ): Promise<number> {
    const saved = { fetch: globalThis.fetch, log: console.log, exitCode: process.exitCode };
    process.exitCode = 0;
    const settings =
      previewCommand === undefined
        ? { production_settings: { deploy_command: deployCommand }, previews_enabled: false }
        : {
            production_settings: { deploy_command: deployCommand },
            previews_base_config: { deploy_command: "forge cf preview" },
            previews_enabled: true,
          };
    globalThis.fetch = (async (input: string | URL | Request) => {
      const result = answer(input, settings, previewCommand ?? "");
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }));
    }) as unknown as typeof globalThis.fetch;
    console.log = () => {};
    try {
      const config = makeProject(scripts);
      await cmd.run?.([], { config, resources: ["build_commands"], json: true, "account-id": "acc", "api-token": "tok", ...flags } as Flags);
      return Number(process.exitCode ?? 0);
    } finally {
      globalThis.fetch = saved.fetch;
      console.log = saved.log;
      process.exitCode = saved.exitCode ?? 0;
    }
  }

  it("exits 1 under --check while the deploy command runs wrangler directly", async () => {
    expect(await exitCodeOf("npx wrangler deploy", {}, { check: true })).toBe(1);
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
});
