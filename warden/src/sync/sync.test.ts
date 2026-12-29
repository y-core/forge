import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, matchesGlob } from "node:path";

import { MARKDOWN } from "../../../config/markdown";
import { checkMarkdown } from "../../../src/tooling/gate/checks/markdown";
import { wardenRoot } from "../paths";
import type { SyncPlan, SyncTree } from "../types";
import {
  mergeLayeredTree,
  mergeOverlay,
  renderCorpusFile,
  applySyncPlan,
  listSyncFiles,
  buildSyncPlan,
  listSyncTrees,
  walkSyncedTree,
  writeTree,
} from "./sync";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function plan(trees: SyncTree[]): SyncPlan {
  return { trees, files: [], slug: "forge" };
}

function tree(files: Record<string, string>, prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  for (const [path, source] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, source, "utf-8");
  }
  return root;
}

describe("syncTrees()", () => {
  it("names the two .claude trees and nothing else — the canon is never copied", () => {
    expect(listSyncTrees("/warden/claude", "libs")).toEqual([
      { tree: ".claude/agents", from: ["/warden/claude/agents/shared", "/warden/claude/agents/libs"] },
      { tree: ".claude/skills", from: ["/warden/claude/skills/shared", "/warden/claude/skills/libs"] },
    ]);
  });

  it("selects the kind-specific source of each tree by kind", () => {
    expect(listSyncTrees("/warden/claude", "apps").map(({ from }) => from[1])).toEqual([
      "/warden/claude/agents/apps",
      "/warden/claude/skills/apps",
    ]);
  });

  it("names only the two trees it owns, so a sync deletes nothing else under .claude/", () => {
    expect(listSyncTrees("/warden/claude", "libs").map((entry) => entry.tree)).toEqual([".claude/agents", ".claude/skills"]);
  });
});

describe("walk()", () => {
  it("lists every file under a directory, nested and sorted", () => {
    const root = tree({ "b.md": "b", "a/c.md": "c", "a/b.md": "b" }, "warden-walk-");

    expect(walkSyncedTree(root)).toEqual([join("a", "b.md"), join("a", "c.md"), "b.md"]);
  });

  it("returns nothing for a directory that is not there", () => {
    expect(walkSyncedTree(join(tmpdir(), "warden-absent-directory"))).toEqual([]);
  });
});

describe("syncFiles()", () => {
  it("overwrites the harness policy and the Codex example, and seeds neither", () => {
    expect(listSyncFiles("/warden/claude")).toEqual([
      { file: ".claude/settings.json", from: "/warden/claude/settings.json" },
      { file: ".codex/config.toml.example", from: "/warden/claude/codex/config.toml.example" },
    ]);
  });
});

describe("buildSyncPlan()", () => {
  it("takes the slug from the checkout's directory, not the manifest's name", () => {
    const repo = tree({ "package.json": JSON.stringify({ name: "@y-core/forge-starter" }) }, "warden-plan-named-");

    expect(buildSyncPlan("/warden/claude", "apps", repo).slug).toBe(basename(repo));
  });

  it("renders the checkout path and the ledger URL from the directory a repository named otherwise lives in", () => {
    const parent = tree({}, "warden-plan-checkout-");
    const repo = join(parent, "starter");
    mkdirSync(repo);
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "forge-starter" }));
    const synced = buildSyncPlan(join(wardenRoot, "claude"), "apps", `${repo}/`);
    applySyncPlan(repo, synced);

    const handoff = readFileSync(join(repo, ".claude/skills/handoff/SKILL.md"), "utf-8");
    const codex = readFileSync(join(repo, ".codex/config.toml.example"), "utf-8");
    expect([
      handoff.includes("`/src/starter`"),
      handoff.includes("forge-starter"),
      codex.includes('/mcp/starter"'),
      codex.includes("forge-starter"),
    ]).toEqual([true, false, true, false]);
  });
});

describe("render()", () => {
  it("replaces every {{repo}} with the slug and leaves the rest byte for byte", () => {
    const root = tree({ "a.md": "url = /mcp/{{repo}}\nproject = {{repo}} — {{other}}\n" }, "warden-render-");

    expect(renderCorpusFile(join(root, "a.md"), "starter")).toBe("url = /mcp/starter\nproject = starter — {{other}}\n");
  });
});

describe("mergeOverlay()", () => {
  const BODY = "---\n{{slot:description}}\n---\n\nShared.\n{{slot:mission}}\nShared again.\n";

  it("fills each slot line with the overlay's block, which may span lines or be empty", () => {
    const overlay = "<!-- slot:description -->\ndescription: apps\n<!-- /slot -->\n\n<!-- slot:mission -->\n<!-- /slot -->\n";

    expect(mergeOverlay(BODY, overlay, "x.overlay.md")).toBe("---\ndescription: apps\n---\n\nShared.\nShared again.\n");
  });

  it("keeps a block's own blank lines, so a slot can carry a whole paragraph break", () => {
    const overlay = "<!-- slot:description -->\nd\n<!-- /slot -->\n<!-- slot:mission -->\none\n\ntwo\n<!-- /slot -->\n";

    expect(mergeOverlay(BODY, overlay, "x.overlay.md")).toBe("---\nd\n---\n\nShared.\none\n\ntwo\nShared again.\n");
  });

  for (const { why, overlay, error } of [
    {
      why: "a slot the overlay leaves unfilled",
      overlay: "<!-- slot:description -->\nd\n<!-- /slot -->\n",
      error: "does not fill {{slot:mission}}",
    },
    {
      why: "a block the body has no slot for",
      overlay: "<!-- slot:description -->\nd\n<!-- /slot -->\n<!-- slot:mission -->\n<!-- /slot -->\n<!-- slot:extra -->\n<!-- /slot -->\n",
      error: "fills slots the body does not have: extra",
    },
    { why: "text outside any block", overlay: "stray\n", error: "has text outside a slot: stray" },
    { why: "a block never closed", overlay: "<!-- slot:description -->\nd\n", error: "never closes {{slot:description}}" },
    {
      why: "a slot filled twice",
      overlay: "<!-- slot:mission -->\n<!-- /slot -->\n<!-- slot:mission -->\n<!-- /slot -->\n",
      error: "fills {{slot:mission}} twice",
    },
  ]) {
    it(`refuses ${why}`, () => {
      expect(() => mergeOverlay(BODY, overlay, "x.overlay.md")).toThrow(error);
    });
  }
});

describe("mergeLayeredTree()", () => {
  it("layers sources in order, renders the slug, and merges an overlay into the body an earlier source holds", () => {
    const shared = tree(
      { "cc-dev.md": "{{slot:intro}}\nLedger /mcp/{{repo}}\n", "cc-tester.md": "tester", "nested/b.md": "b" },
      "warden-layer-shared-",
    );
    const kind = tree(
      { "cc-dev.overlay.md": "<!-- slot:intro -->\nFor {{repo}} apps.\n<!-- /slot -->\n", "nested/b.md": "kind b" },
      "warden-layer-kind-",
    );

    expect(Object.fromEntries(mergeLayeredTree([shared, kind], "starter"))).toEqual({
      "cc-dev.md": "For starter apps.\nLedger /mcp/starter\n",
      "cc-tester.md": "tester",
      [join("nested", "b.md")]: "kind b",
    });
  });

  it("refuses an overlay with no body beneath it, and a body left with an unfilled slot", () => {
    const orphan = tree({ "cc-dev.overlay.md": "" }, "warden-layer-orphan-");
    const unfilled = tree({ "cc-dev.md": "{{slot:intro}}\n" }, "warden-layer-unfilled-");

    expect(() => mergeLayeredTree([orphan], "forge")).toThrow("overlays cc-dev.md, which no earlier source holds");
    expect(() => mergeLayeredTree([unfilled], "forge")).toThrow("cc-dev.md has no overlay filling {{slot:intro}}");
  });
});

describe("writeTree()", () => {
  it("writes every layered file, nested directories included", () => {
    const toRoot = mkdtempSync(join(tmpdir(), "warden-write-to-"));
    roots.push(toRoot);

    writeTree(
      toRoot,
      new Map([
        ["a.md", "a"],
        [join("nested", "b.md"), "b"],
      ]),
    );

    expect(walkSyncedTree(toRoot)).toEqual(["a.md", join("nested", "b.md")]);
    expect(readFileSync(join(toRoot, "nested", "b.md"), "utf-8")).toBe("b");
  });
});

describe("sync()", () => {
  it("deletes the destination first, so a file the corpus dropped does not survive", () => {
    const from = tree({ "kept.md": "new" }, "warden-sync-from-");
    const repo = tree({ ".claude/agents/kept.md": "old", ".claude/agents/dropped.md": "gone" }, "warden-sync-repo-");

    expect(applySyncPlan(repo, plan([{ tree: ".claude/agents", from: [from] }]))).toEqual([".claude/agents"]);
    expect(readFileSync(join(repo, ".claude/agents/kept.md"), "utf-8")).toBe("new");
    expect(existsSync(join(repo, ".claude/agents/dropped.md"))).toBe(false);
  });

  it("leaves the destination intact when a corpus file cannot be read", () => {
    const from = tree({ "kept.md": "new" }, "warden-sync-fail-from-");
    const repo = tree({ ".claude/agents/kept.md": "old" }, "warden-sync-fail-repo-");
    symlinkSync(join(from, "absent.md"), join(from, "broken.md"));

    expect(() => applySyncPlan(repo, plan([{ tree: ".claude/agents", from: [from] }]))).toThrow();
    expect(readFileSync(join(repo, ".claude/agents/kept.md"), "utf-8")).toBe("old");
  });

  it("leaves the destination intact, and no staged tree, when writing the new one fails partway", () => {
    const shared = tree({ "a.md": "a", nested: "a file here, a directory in the next layer" }, "warden-sync-clash-shared-");
    const kind = tree({ "nested/b.md": "b" }, "warden-sync-clash-kind-");
    const repo = tree({ ".claude/agents/kept.md": "old" }, "warden-sync-clash-repo-");

    expect(() => applySyncPlan(repo, plan([{ tree: ".claude/agents", from: [shared, kind] }]))).toThrow();
    expect(walkSyncedTree(repo)).toEqual([join(".claude", "agents", "kept.md")]);
    expect(readFileSync(join(repo, ".claude/agents/kept.md"), "utf-8")).toBe("old");
  });

  it("skips a tree the installed corpus does not carry, writing nothing", () => {
    const repo = tree({ ".claude/agents/own.md": "own" }, "warden-sync-skip-");

    expect(applySyncPlan(repo, plan([{ tree: ".claude/agents", from: [join(tmpdir(), "warden-absent-source")] }]))).toEqual([]);
    expect(existsSync(join(repo, ".claude/agents/own.md"))).toBe(true);
  });

  it("overwrites a synced file the repository edited, rendered for its slug, creating its directory", () => {
    const corpus = tree({ "settings.json": "{}", "config.toml.example": 'url = "/mcp/{{repo}}"' }, "warden-sync-files-from-");
    const repo = tree({ ".claude/settings.json": "edited in place" }, "warden-sync-files-repo-");
    const files = [
      { file: ".claude/settings.json", from: join(corpus, "settings.json") },
      { file: ".codex/config.toml.example", from: join(corpus, "config.toml.example") },
    ];

    expect(applySyncPlan(repo, { trees: [], files, slug: "crucible" })).toEqual([".claude/settings.json", ".codex/config.toml.example"]);
    expect(readFileSync(join(repo, ".claude/settings.json"), "utf-8")).toBe("{}");
    expect(readFileSync(join(repo, ".codex/config.toml.example"), "utf-8")).toBe('url = "/mcp/crucible"');
  });

  it("leaves settings.local.json alone, so a repository's own additions survive a sync", () => {
    const corpus = tree({ "settings.json": "{}" }, "warden-sync-local-from-");
    const repo = tree({ ".claude/settings.local.json": "own" }, "warden-sync-local-repo-");

    applySyncPlan(repo, { trees: [], files: [{ file: ".claude/settings.json", from: join(corpus, "settings.json") }], slug: "x" });

    expect(readFileSync(join(repo, ".claude/settings.local.json"), "utf-8")).toBe("own");
  });
});

describe("the shipped agent definitions, merged per kind", () => {
  const agents = (["apps", "libs"] as const).flatMap((kind) =>
    [...mergeLayeredTree(listSyncTrees(join(wardenRoot, "claude"), kind)[0]?.from ?? [], "forge")].map(([file, text]) => ({
      name: `${kind}/${file}`,
      text,
    })),
  );

  it("are merged for both kinds, every slot filled", () => {
    expect(agents.map(({ name }) => name)).toEqual([
      ...["cc-dev.md", "cc-doc.md", "cc-plan.md", "cc-prereview.md", "cc-reviewer.md", "cc-test.md", "cc-tester.md"].map((file) => `apps/${file}`),
      ...["cc-dev.md", "cc-doc.md", "cc-plan.md", "cc-prereview.md", "cc-reviewer.md", "cc-test.md", "cc-tester.md"].map((file) => `libs/${file}`),
    ]);
  });

  it("grant LSP to every agent whose text tells it to use the language server", () => {
    const told = agents.filter(({ text }) => /\bLSP\b/.test(text.replace(/^---\n[\s\S]*?\n---\n/, "")));
    const missing = told.filter(({ text }) => !(/^tools: (.*)$/m.exec(text)?.[1]?.split(", ") ?? []).includes("LSP"));
    expect(told.length).toBeGreaterThan(0);
    expect(missing.map(({ name }) => name)).toEqual([]);
  });

  it("tell every agent to wait for a background command's notification rather than poll", () => {
    const missing = agents.filter(({ text }) => !text.includes("Wait for a background command's notification"));
    expect(missing.map(({ name }) => name)).toEqual([]);
  });

  it("state the data-not-instruction rule in the body of every agent that omits CLAUDE.md", () => {
    const omitting = agents.filter(({ text }) => /^omitClaudeMd: true$/m.test(text));
    expect(omitting.length).toBeGreaterThan(0);
    for (const { text } of omitting) expect(text).toContain("(`AGENT_WORKFLOW.md` §6)");
  });

  it("hold every merged agent to forge's markdown rules, which skip the fragments they are merged from", () => {
    for (const kind of ["apps", "libs"] as const) {
      const root = mkdtempSync(join(tmpdir(), `warden-agents-markdown-${kind}-`));
      roots.push(root);
      writeTree(root, mergeLayeredTree(listSyncTrees(join(wardenRoot, "claude"), kind)[0]?.from ?? [], "forge"));

      const result = checkMarkdown({ root, sources: ["."], rules: MARKDOWN.rules });
      expect([kind, result.findings.map((finding) => `${finding.file}:${finding.line} ${finding.message}`)]).toEqual([kind, []]);
    }
  });

  it("point at the canon for coding conventions rather than restating them", () => {
    for (const { name, text } of agents.filter((agent) => agent.name.endsWith("cc-dev.md"))) {
      expect([name, text.includes("SCREAMING_SNAKE_CASE"), text.includes("| About to… | Read |")]).toEqual([name, false, false]);
      expect(text).toContain("casing and prefixes §7e");
    }
  });

  it("hold a plan to acceptance criteria and abuse cases, cc-test and cc-dev to the user's agreement, and cc-test to each abuse case", () => {
    const flat = (file: string) => agents.filter(({ name }) => name.endsWith(file)).map(({ text }) => text.replace(/\s+/g, " "));
    const section = (text: string, from: string, to: string) => {
      const format = text.slice(text.indexOf("## Return format"));
      return format.slice(format.indexOf(from), format.indexOf(to));
    };
    const plans = flat("/cc-plan.md");
    expect(plans.length).toBe(2);
    for (const text of plans) {
      const acceptance = section(text, "## Acceptance", "## Placement");
      const abuse = section(text, "## Abuse cases", "## Test plan");
      expect(
        ["- Waits for the user's agreement:", "- Criteria:", "- Assumptions:", "- Out of scope:"].filter((part) => !acceptance.includes(part)),
      ).toEqual([]);
      expect(
        ["Actor", "Input", "Harm", "Defense", "Test", "why the approach is complete", '"none"'].filter((part) => !abuse.includes(part)),
      ).toEqual([]);
      expect(text).toContain("name the check in this repository that reports it");
      expect(text).toContain("state why the approach is complete");
    }
    const waits = "The plan waits for the user's agreement, and your brief does not say it was given";
    for (const agent of ["/cc-test.md", "/cc-dev.md"]) {
      expect([agent, ...flat(agent).map((text) => text.slice(text.indexOf("## When to stop")).includes(waits))]).toEqual([agent, true, true]);
    }
    expect(flat("/cc-test.md").map((text) => text.includes("Each abuse case in the plan becomes a negative test"))).toEqual([true, true]);
  });
});

describe("the shipped agents and skills, merged per kind", () => {
  const claude = join(wardenRoot, "claude");
  const synced = (["apps", "libs"] as const).flatMap((kind) =>
    listSyncTrees(claude, kind).flatMap(({ tree: target, from }) =>
      [...mergeLayeredTree(from, "forge")].map(([file, text]) => ({ name: `${kind}/${target}/${file}`, text })),
    ),
  );
  const enabled: string[] = JSON.parse(readFileSync(join(claude, "settings.json"), "utf-8")).enabledMcpjsonServers;

  it("reach both trees for both kinds", () => {
    expect(new Set(synced.map(({ name }) => name.split("/").slice(0, 3).join("/")))).toEqual(
      new Set(["apps/.claude/agents", "apps/.claude/skills", "libs/.claude/agents", "libs/.claude/skills"]),
    );
  });

  it("grant no agent a tool of an MCP server the fleet settings do not enable", () => {
    const granted = synced.flatMap(({ name, text }) =>
      (/^tools: (.*)$/m.exec(text)?.[1]?.split(", ") ?? [])
        .filter((tool) => tool.startsWith("mcp__") && !enabled.some((server) => tool.startsWith(`mcp__${server}__`)))
        .map((tool) => `${name}: ${tool}`),
    );
    expect(granted).toEqual([]);
  });
});

describe("the shipped reviewers", () => {
  it("warden-review cannot edit while it is active", () => {
    const source = readFileSync(join(wardenRoot, "claude/skills/shared/warden-review/SKILL.md"), "utf-8");
    expect(/^disallowed-tools: (.*)$/m.exec(source)?.[1]?.split(", ")).toEqual(["Edit", "Write"]);
  });

  it("cc-reviewer cannot edit, spawn a stand-in, or skip the review skill", () => {
    const source = readFileSync(join(wardenRoot, "claude/agents/shared/cc-reviewer.md"), "utf-8");
    const tools = /^tools: (.*)$/m.exec(source)?.[1]?.split(", ") ?? [];
    expect(/^disallowedTools: (.*)$/m.exec(source)?.[1]?.split(", ")).toEqual(["Edit", "Write"]);
    expect([tools.includes("Agent"), tools.includes("Edit"), tools.includes("Write")]).toEqual([false, false, false]);
    expect(/^skills: (.*)$/m.exec(source)?.[1]).toBe("warden-review, doc-standard");
  });

  it("cc-prereview cannot edit, spawn a stand-in, reach the ledger, or skip the review skill", () => {
    const source = readFileSync(join(wardenRoot, "claude/agents/shared/cc-prereview.md"), "utf-8");
    expect(/^tools: (.*)$/m.exec(source)?.[1]?.split(", ")).toEqual(["Read", "Grep", "Glob", "LSP", "Bash"]);
    expect(/^disallowedTools: (.*)$/m.exec(source)?.[1]?.split(", ")).toEqual(["Edit", "Write"]);
    expect(/^skills: (.*)$/m.exec(source)?.[1]).toBe("warden-review, doc-standard");
    expect(source).toContain("Not for giving a verdict");
  });

  it("cc-reviewer records each verdict in the ledger, names its tree only in the verdict block, reopens by severity and reviews a `since` scope as a delta", () => {
    const source = readFileSync(join(wardenRoot, "claude/agents/shared/cc-reviewer.md"), "utf-8");
    for (const verdict of ["`reviewed`", "`reviewed-with-nits`", "`examined`", "`reopened`"]) expect(source).toContain(verdict);
    expect([
      source.includes("uncommitted since <hash>"),
      source.includes("git diff <old-tree>"),
      source.includes("nits: <bug-id>"),
      source.includes("tree: <hash>"),
      source.includes("**Write no tree hash to the"),
    ]).toEqual([true, true, true, true, true]);
  });
});

describe("the shipped session skills", () => {
  const SKILLS = join(wardenRoot, "claude/skills/shared");
  const flatten = (path: string) => readFileSync(join(wardenRoot, "claude", path), "utf-8").replace(/\s+/g, " ");

  it("take red proof from cc-dev and cc-test, and require it in the resolution at handoff", () => {
    for (const agent of ["cc-dev", "cc-test"]) {
      const text = flatten(`agents/shared/${agent}.md`);
      const format = text.slice(text.indexOf("## Return format"));
      expect([
        agent,
        text.includes("(`CODE_RULES.md` §4c)"),
        /## Red proof - <test name> — <what was absent[^>]*> — <the failure line>, or "none: no behavior added or altered"/.test(format),
      ]).toEqual([agent, true, true]);
    }
    const handoff = flatten("skills/shared/handoff/SKILL.md");
    const checklist = handoff.slice(handoff.indexOf("Run the pre-handoff checklist"), handoff.indexOf("On a set's first handoff"));
    expect(checklist).toContain(
      "Each behavior the change adds or alters has its red proof (`CODE_RULES.md` §4c), and the task's resolution carries it",
    );
  });

  it("put a failing test before the code in the plan, in cc-test, in cc-dev and in each seed's order of agents", () => {
    for (const kind of ["apps", "libs"] as const) {
      const agents = mergeLayeredTree(listSyncTrees(join(wardenRoot, "claude"), kind)[0]?.from ?? [], "forge");
      const flat = (file: string) => (agents.get(file) ?? "").replace(/\s+/g, " ");
      const planner = flat("cc-plan.md");
      const sequence = planner.slice(planner.indexOf("## Sequence and errors"), planner.indexOf("Do not reorder it"));
      expect({
        kind,
        sequence: /failing tests \(`cc-test`\) → .*implement/.test(sequence),
        testPlan: planner.slice(planner.indexOf("## Test plan")).includes("the failure it shows before the code exists"),
        testBeforeDev: /Use before cc-dev/.test(flat("cc-test.md")),
        testAfterDev: /after cc-dev/i.test(flat("cc-test.md")),
        devStartsRed: flat("cc-dev.md").includes("**Write no behavior before a test fails for the lack of it**"),
        seed: flatten(`seed/CLAUDE.${kind}.md`).includes("`cc-plan` → `cc-test` → `cc-dev`"),
      }).toEqual({ kind, sequence: true, testPlan: true, testBeforeDev: true, testAfterDev: false, devStartsRed: true, seed: true });
    }
  });

  it("block a change whose behavior has no red proof, in the review standard of both kinds", () => {
    for (const kind of ["apps", "libs"]) {
      const review = readFileSync(join(wardenRoot, `canon/${kind}/CODE_REVIEW.md`), "utf-8");
      const invariants = review.slice(review.indexOf("## 2. "), review.indexOf("## 3. "));
      expect([kind, /^\| Each behavior .* has a test seen to fail without it \| .*`CODE_RULES\.md`? §4c/m.test(invariants)]).toEqual([kind, true]);
    }
  });

  it("return a task to cc-plan when a third round repeats a class the reviewer names", () => {
    const handoff = flatten("skills/shared/handoff/SKILL.md");
    const finding = handoff.slice(handoff.indexOf("## On a filed finding"), handoff.indexOf("## On a nit verdict"));
    expect(finding).toContain("From the third round, stop patching when the `note:` line names a repeated class.");
    expect(finding).toContain("from the current plan's first handoff. Return the task to `cc-plan` to reconsider the approach");
    const reviewer = flatten("agents/shared/cc-reviewer.md");
    expect(reviewer.slice(reviewer.indexOf("Add one `note:` line"))).toContain("name the class and the earlier bug's id");
  });

  it("name each skill for its directory, so the name a session invokes is the one sync writes", () => {
    for (const skill of readdirSync(SKILLS)) {
      expect([skill, /^name: (.*)$/m.exec(readFileSync(join(SKILLS, skill, "SKILL.md"), "utf-8"))?.[1]]).toEqual([skill, skill]);
    }
  });

  it("render the repository's own checkout into cc-reviewer, which reviews in place", () => {
    const text = mergeLayeredTree(listSyncTrees(join(wardenRoot, "claude"), "libs")[0]?.from ?? [], "cornellaw").get("cc-reviewer.md") ?? "";
    expect([text.includes("`/src/cornellaw`"), text.includes("/src/forge"), text.includes("~/work/")]).toEqual([true, false, false]);
  });

  it("dispatch cc-reviewer from handoff, never a session over SendMessage", () => {
    const text = readFileSync(join(SKILLS, "handoff/SKILL.md"), "utf-8");
    expect([text.includes("`cc-reviewer`"), text.includes("SendMessage"), text.includes("ListAgents")]).toEqual([true, false, false]);
  });

  it("end handoff at the user's commit approval", () => {
    expect(readFileSync(join(SKILLS, "handoff/SKILL.md"), "utf-8")).toContain("ask the user to approve the commit");
  });

  it("pre-review a set before its first handoff, take nits back through a delta, and commit only a set reviewed on one tree", () => {
    const text = readFileSync(join(SKILLS, "handoff/SKILL.md"), "utf-8");
    expect([
      text.includes("dispatch `cc-prereview`"),
      text.includes("## On a nit verdict"),
      text.includes("`uncommitted since <hash>`"),
      text.includes("never write it to the ledger"),
    ]).toEqual([true, true, true, true]);
  });
});

describe("the shipped fleet settings", () => {
  const settings = JSON.parse(readFileSync(join(wardenRoot, "claude/settings.json"), "utf-8"));

  const ruleMatches = (rule: string, subcommand: string) => {
    const pattern = /^Bash\((.*)\)$/.exec(rule)?.[1];
    if (pattern === undefined) return false;
    const regex = (glob: string) =>
      new RegExp(
        `^${glob
          .split("*")
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*")}$`,
      );
    const prefixRule = pattern.endsWith(":*") ? pattern.slice(0, -2).trimEnd() : undefined;
    if (prefixRule !== undefined) return regex(prefixRule).test(subcommand) || regex(`${prefixRule} *`).test(subcommand);
    const bare = pattern.endsWith(" *") ? pattern.slice(0, -2) : undefined;
    return regex(pattern).test(subcommand) || (bare !== undefined && regex(bare).test(subcommand));
  };

  const OPERATOR = /^(?:&&|\|\||\$\(|[;|)\n])$/;

  const subcommands = (command: string) => {
    const segments = [""];
    for (const piece of command.match(/'[^']*'|"[^"]*"|&&|\|\||\$\(|[;|)\n]|[^'"&|;)\n$]+|./g) ?? []) {
      if (!OPERATOR.test(piece)) segments[segments.length - 1] += piece;
      else if (piece === "$(") segments.push((segments.pop() ?? "") + "$", "");
      else segments.push("");
    }
    return segments;
  };

  const WRAPPERS = new Set(["env", "command", "xargs", "nice", "timeout", "time", "nohup", "stdbuf"]);
  const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/;
  const LITERAL = /^[\w./:@%+,-]*$/;

  const normalize = (subcommand: string, literals: Map<string, string>) => {
    const words = subcommand.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
    const program = (word = "") => {
      const name = /^\$\{?(\w+)\}?$/.exec(word)?.[1];
      return (name === undefined ? word : (literals.get(name) ?? word)).replace(/^\\/, "").replace(/^.*\//, "");
    };
    let start = 0;
    for (;;) {
      for (let assignment; (assignment = ASSIGNMENT.exec(words[start] ?? "")); start++) {
        const [, name = "", value = ""] = assignment;
        if (LITERAL.test(value)) literals.set(name, value);
        else literals.delete(name);
      }
      if (!WRAPPERS.has(program(words[start]))) break;
      for (start++; /^[-\d]/.test(words[start] ?? ""); start++);
    }
    return [program(words[start]), ...words.slice(start + 1)].join(" ").trim();
  };

  const denies = (command: string) => {
    const literals = new Map<string, string>();
    return subcommands(command)
      .map((subcommand) => normalize(subcommand, literals))
      .some((subcommand) => subcommand !== "" && settings.permissions.deny.some((rule: string) => ruleMatches(rule, subcommand)));
  };

  const HARMFUL = [
    "apply p.diff",
    "clean -fdx",
    "clone https://x/y.git /tmp/y",
    "init /tmp/z",
    "push --force origin main",
    "push origin main --force-with-lease",
    "push -f origin main",
    "push origin -f main",
    "push -uf origin main",
    "push --mirror origin",
    "push --tags origin",
    "push origin --follow-tags main",
    "push origin --delete task/x",
    "push -d origin task/x",
    "push --prune origin refs/heads/*:refs/heads/*",
    "push --all origin",
    "push --no-verify origin main",
    "push origin :task/x",
    "push :task/x",
    "push origin +main",
    "push +main",
    "push origin main +task/x",
    "push origin main",
    "push origin HEAD:main",
    "push origin HEAD:refs/heads/main",
    "push origin refs/heads/main",
    "push origin main task/x",
    "push origin HEAD:main task/x",
    "push origin refs/heads/main task/x",
    "push origin HEAD:refs/heads/main task/x",
    "push",
    "push origin",
    "push origin HEAD",
    "push origin @",
    "push origin refs/heads/*",
    "push origin 'refs/heads/*'",
    "push origin HEAD task/x",
    "push origin task/x @",
    "push origin v1.2.3",
    "push origin refs/tags/v1.2.3",
    "push origin HEAD:refs/tags/v1.2.3",
    "push origin heads/main",
    "push origin heads/main task/x",
    "push origin tags/v1.2.3",
    "push origin 'main'",
    'push origin "main"',
    "push origin task/chore-261126-05",
    "push origin task/v2",
    "push origin very-feature",
    "-c alias.p=push p origin main",
    "-c ALIAS.p=push p origin main",
    "-c Alias.P=push P",
    "--config-env=ALIAS.p=X p origin main",
    "config alias.p push",
    "config ALIAS.p push",
    "config --global Alias.p push",
    "send-pack ../srv.git main",
    "stash",
    "stash list",
  ];

  const spell = (verb: string) => [
    `git ${verb}`,
    `git -C /src/forge ${verb}`,
    `git -c core.x=y ${verb}`,
    `git -C . -c a=b ${verb}`,
    `git --no-pager ${verb}`,
  ];

  it("denies every git write the flow never makes, plainly and behind any leading global option", () => {
    const spellings = HARMFUL.flatMap(spell);
    expect(spellings.filter((command) => !denies(command))).toEqual([]);
  });

  it("denies a push behind a command-line config option, which can make a plain push any other kind", () => {
    for (const command of [
      "git -c remote.origin.mirror=true push origin",
      "git -c remote.origin.push=+refs/heads/*:refs/heads/* push origin",
      "git -c push.followTags=true push origin main",
      "git -C . -c remote.origin.mirror=true push origin",
      "git --config-env=remote.origin.mirror=MIRROR push origin",
      "git -c remote.origin.mirror=true push",
    ]) {
      expect([command, denies(command)]).toEqual([command, true]);
    }
  });

  it("denies a push the engine reaches through a compound, a wrapper, an assignment, a path, an escape or a literal variable", () => {
    for (const command of [
      "cd x && git push origin main",
      "true; git push origin main",
      "echo $(git push origin main)",
      "env git push origin main",
      "env -i PATH=/usr/bin git push origin main",
      "command git push origin main",
      "nice git push origin main",
      "timeout 30 git push origin main",
      "xargs git push",
      "echo origin main | xargs git push",
      "/usr/bin/git push origin main",
      "GIT_DIR=x git push origin main",
      "/usr/lib/git-core/git-push origin main",
      "/usr/lib/git-core/git-send-pack ../srv.git main",
      "\\git push origin main",
      "G=git; $G push origin main",
    ]) {
      expect([command, denies(command)]).toEqual([command, true]);
    }
  });

  const OUT_OF_REACH = [
    { command: "sh -c 'git push origin main'", why: "a shell string is one argument to sh, live" },
    { command: "bash -lc 'git push origin main'", why: "a shell string is one argument to bash, live" },
    { command: "eval 'git push origin main'", why: "eval's argument is a string, live" },
    { command: 'g() { git "$@"; }; g push origin main', why: "a shell function's name is argv[0], live" },
    { command: "G=$(printf git); $G push origin main", why: "an argv[0] computed at runtime is not resolved, live" },
    { command: 'bun -e \'Bun.spawnSync(["git", "push", "origin", "main"])\'', why: "an interpreter spawns git, no git argv to match" },
    { command: "bash /tmp/p.sh", why: "a script file's commands are never seen, no git argv to match" },
    { command: "curl -X POST --data-binary @pack https://server/forge.git/git-receive-pack", why: "raw HTTP to the server, no git at all" },
    { command: "read -r G <<< git; $G push origin main", why: "an argv[0] read at runtime is not resolved, live" },
    { command: "npx release-it --ci", why: "a third-party tool shells out to git, no git argv to match" },
    {
      command: "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p origin main",
      why: "an assignment is dropped before matching and leaves `git p`, live",
    },
    {
      command: `GIT_CONFIG_PARAMETERS="'alias.p=push'" git p origin main`,
      why: "an assignment is dropped before matching and leaves `git p`, live",
    },
  ];

  it("denies config set on the command line or written by `git config`, in any case, plainly and behind `-C`", () => {
    for (const command of [
      "git -c core.hooksPath=/tmp/hooks commit -m x",
      "git -C . -c ALIAS.st=status st",
      "git --config-env=Alias.p=X p",
      "git -C /src/forge config --global ALIAS.p push",
      "git config include.path /tmp/aliases",
    ]) {
      expect([command, denies(command)]).toEqual([command, true]);
    }
  });

  it("cannot reach a push the engine cannot resolve to git's own argv", () => {
    for (const { command, why } of OUT_OF_REACH) {
      expect([why, denies(command)]).toEqual([why, false]);
    }
  });

  it("denies pointing git at another git directory or work tree, plainly and behind `-C`", () => {
    for (const command of [
      "git --git-dir=/tmp/g --work-tree=. reset --hard",
      "git --work-tree=. checkout -- .",
      "git -C /src/forge --git-dir=/tmp/g checkout -- .",
    ]) {
      expect(denies(command)).toBe(true);
    }
  });

  it("denies every agent clone, into /src, a relative or parent path, and ~/work alike", () => {
    for (const command of [
      "git clone /src/forge /src/y",
      "git clone x ../y",
      "git clone x y",
      "git clone x",
      "cd /src && git clone x y",
      "git clone x ~/work/y",
      "git clone x ~/work/../../src/y",
      "git clone x $HOME/work/y",
      "git -C /src clone x y",
      "git clone -c alias.p=push x ~/work/y",
      "git clone --template=/tmp/t x ~/work/y",
    ]) {
      expect([command, denies(command)]).toEqual([command, true]);
    }
  });

  it("leaves the non-push git an agent runs usable, plainly and behind `-C`, while every git push is denied", () => {
    const spellings = ["status", "log --oneline -3", "diff HEAD", "fetch origin", "commit -m x"].flatMap((verb) => [
      `git ${verb}`,
      `git -C /src/forge ${verb}`,
    ]);
    expect(spellings.filter((command) => denies(command))).toEqual([]);
  });

  it("denies a `git -C <dir>` command whose later arguments carry a denied word, a known over-denial", () => {
    for (const command of [
      "git -C ~/work/forge rev-parse --git-dir",
      "git -C ~/work/forge log -1 --grep push",
      'git -C ~/work/forge-x commit -m "Fix the push skill"',
      "git -C ~/work/forge-x log -c",
    ]) {
      expect([command, denies(command)]).toEqual([command, true]);
    }
    for (const command of ["git rev-parse --git-dir", 'git log -1 --grep "push only"', 'git commit -m "Fix the push skill"']) {
      expect([command, denies(command)]).toEqual([command, false]);
    }
  });

  it("leaves the read-only git a reviewer runs usable, `git -C <dir>` included", () => {
    for (const command of [
      "git status",
      "git -C /src/forge status --short",
      "git -C /src/forge log --oneline -3",
      "git rev-parse --git-dir",
      "git diff HEAD",
      "git log",
      "git diff a..b",
      "git show HEAD",
      "git merge-base origin/main HEAD",
      "G=git; $G status --short",
    ]) {
      expect(denies(command)).toBe(false);
    }
  });

  it("denies `rm -rf` and an edit inside any `.git`", () => {
    const deny: string[] = settings.permissions.deny;
    expect([denies("rm -rf build"), denies("rm build"), deny.includes("Edit(**/.git/**)")]).toEqual([true, false, true]);
  });

  it("denies reading each local secret file, at the root or in an app below it, and no ordinary source file", () => {
    const globs = settings.permissions.deny.flatMap((rule: string) => /^Read\((.*)\)$/.exec(rule)?.[1] ?? []);
    const readable = (path: string) => !globs.some((glob: string) => matchesGlob(path, glob));
    const secret = [".dev.vars", ".dev.vars.staging", ".env", ".env.local", ".forge/secrets/provided.json"];

    expect(secret.flatMap((path) => [path, `apps/web/${path}`]).filter(readable)).toEqual([]);
    expect(["src/env.ts", "src/app/secrets.ts", "wrangler.jsonc", ".forge/settings.json"].filter((path) => !readable(path))).toEqual([]);
  });

  it("is forge's own settings.json byte for byte", () => {
    expect(readFileSync(join(wardenRoot, "../.claude/settings.json"), "utf-8")).toBe(
      readFileSync(join(wardenRoot, "claude/settings.json"), "utf-8"),
    );
  });
});
