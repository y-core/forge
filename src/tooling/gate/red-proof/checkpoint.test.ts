import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import process from "node:process";

import { worktreeChangeTimes, worktreeGitPath } from "../../cli/worktree";
import { failingGit, gitIn, worktreeFixture } from "../../cli/worktree.fixture";
import { gateFixtureRoot } from "../checks/gate.fixture";
import { openCheckpoint } from "./checkpoint";
import { alterationOf, GUARD } from "./red-proof.fixture";
import type { Checkpoint } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const first = { alteration: alterationOf("a.ts", GUARD, "n < 0", "true"), tests: ["a.test.ts", "b.test.ts"] };
const second = { ...first, alteration: { ...first.alteration, text: "false" } };

function repo(): string {
  const root = worktreeFixture({ "a.ts": GUARD });
  roots.push(root);
  return root;
}

const recordOf = (root: string): string => worktreeGitPath(root, "forge-red-proof.json") ?? "";

async function save(checkpoint: Checkpoint, caught: typeof first): Promise<void> {
  checkpoint.add(caught);
  await checkpoint.save();
}

async function saved(): Promise<string> {
  const root = repo();
  await save(await openCheckpoint(root), first);
  return root;
}

const holds = async (root: string): Promise<boolean[]> => {
  const checkpoint = await openCheckpoint(root);
  return [checkpoint.has(first), checkpoint.has(second)];
};

describe("openCheckpoint()", () => {
  it("holds what an earlier run of the same tree saved, a commit of it included, and nothing else", async () => {
    const root = repo();
    writeFileSync(join(root, "b.ts"), "new\n");
    await save(await openCheckpoint(root), first);
    const before = await holds(root);
    gitIn(root, ["add", "-A"]);
    gitIn(root, ["commit", "-qm", "b"]);
    expect([before, await holds(root)]).toEqual([
      [true, false],
      [true, false],
    ]);
  });

  it("tells apart the file, each offset, the replacement and the tests", async () => {
    const checkpoint = await openCheckpoint(await saved());
    const { alteration, tests } = first;
    const others = [
      { alteration: { ...alteration, file: "b.ts" }, tests },
      { alteration: { ...alteration, start: alteration.start + 1 }, tests },
      { alteration: { ...alteration, end: alteration.end + 1 }, tests },
      { alteration: { ...alteration, text: "" }, tests },
      { alteration, tests: tests.slice(1) },
    ];
    expect([checkpoint.has(first), ...others.map((other) => checkpoint.has(other))]).toEqual([true, false, false, false, false, false]);
  });

  it("holds nothing once a byte of the tree changes, and replaces the record", async () => {
    const root = await saved();
    writeFileSync(join(root, "a.ts"), `${GUARD} `);
    const changed = await openCheckpoint(root);
    const held = changed.has(first);
    await save(changed, second);
    expect([held, await holds(root)]).toEqual([false, [false, true]]);
  });

  it.each(["root", "forge", "bun", "tree"])("holds nothing from a record with another `%s`", async (field) => {
    const root = await saved();
    const record = JSON.parse(readFileSync(recordOf(root), "utf-8")) as Record<string, unknown>;
    expect(typeof record[field]).toBe("string");
    writeFileSync(recordOf(root), JSON.stringify({ ...record, [field]: "other" }));
    expect(await holds(root)).toEqual([false, false]);
  });

  it.each(["", "{", "null", "[]", "caught"])("holds nothing from the corrupt record `%s`, and saves over it", async (text) => {
    const root = await saved();
    const record = JSON.parse(readFileSync(recordOf(root), "utf-8")) as object;
    writeFileSync(recordOf(root), text === "caught" ? JSON.stringify({ ...record, caught: 1 }) : text);
    const held = await holds(root);
    await save(await openCheckpoint(root), first);
    expect([held, await holds(root)]).toEqual([
      [false, false],
      [true, false],
    ]);
  });

  it("saves nothing more once the tree changed under it, even when the tree is put back", async () => {
    const root = repo();
    const checkpoint = await openCheckpoint(root);
    writeFileSync(join(root, "a.ts"), "edited\n");
    await save(checkpoint, first);
    writeFileSync(join(root, "a.ts"), GUARD);
    await save(checkpoint, second);
    expect([existsSync(recordOf(root)), await holds(root)]).toEqual([false, [false, false]]);
  });

  it.each<[string, (root: string) => void]>([
    ["an edit", (root) => [`${GUARD} `, GUARD].forEach((text) => writeFileSync(join(root, "a.ts"), text))],
    ["a new file", (root) => [writeFileSync(join(root, "new.ts"), ""), rmSync(join(root, "new.ts"))]],
    ["an edit above the root it was opened at", (root) => ["x", "top"].forEach((text) => writeFileSync(join(root, "../top.ts"), text))],
  ])("saves nothing once %s was made and undone before the save", async (_name, change) => {
    const top = worktreeFixture({ "top.ts": "top", "app/a.ts": GUARD });
    roots.push(top);
    const root = join(top, "app");
    const checkpoint = await openCheckpoint(root);
    change(root);
    await save(checkpoint, first);
    expect([existsSync(recordOf(root)), await holds(root)]).toEqual([false, [false, false]]);
  });

  it("says once that it stopped saving, also where only an ignored file came and went", async () => {
    const root = worktreeFixture({ "a.ts": GUARD, ".gitignore": "out.log\n" });
    roots.push(root);
    const lines: string[] = [];
    const checkpoint = await openCheckpoint(root, (line) => void lines.push(line));
    await save(checkpoint, first);
    const kept = [...lines];
    writeFileSync(join(root, "out.log"), "");
    rmSync(join(root, "out.log"));
    await save(checkpoint, second);
    await save(checkpoint, second);
    expect([kept, lines, await holds(root)]).toEqual([
      [],
      ["saving stopped, because a file was changed, added or removed during the run"],
      [true, false],
    ]);
  });

  async function whereGitFails<T>(command: string, run: () => Promise<T>): Promise<T> {
    const bin = failingGit(command);
    roots.push(bin);
    const path = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${path}`;
    try {
      return await run();
    } finally {
      process.env.PATH = path;
    }
  }

  it.each(["write-tree", "--others", "--show-toplevel"])(
    "keeps what a save could not write because `git %s` failed, blames no edit, and writes it at the next save",
    async (command) => {
      const root = repo();
      const lines: string[] = [];
      const checkpoint = await openCheckpoint(root, (line) => void lines.push(line));
      await whereGitFails(command, () => save(checkpoint, first));
      const early = existsSync(recordOf(root));
      await save(checkpoint, second);
      expect([early, lines, await holds(root)]).toEqual([false, [], [true, true]]);
    },
  );

  it("keeps what it could not write to the record for the next save", async () => {
    const root = repo();
    const checkpoint = await openCheckpoint(root);
    mkdirSync(recordOf(root));
    await save(checkpoint, first);
    rmSync(recordOf(root), { recursive: true });
    await save(checkpoint, second);
    expect(await holds(root)).toEqual([true, true]);
  });

  it("keeps nothing, blames no edit and touches no file where git cannot place the record", async () => {
    const root = repo();
    const lines: string[] = [];
    const before = worktreeChangeTimes(root);
    const home = process.cwd();
    process.chdir(root);
    try {
      const checkpoint = await whereGitFails("--git-path", () => openCheckpoint(root, (line) => void lines.push(line)));
      await save(checkpoint, first);
      await save(checkpoint, second);
    } finally {
      process.chdir(home);
    }
    expect([lines, worktreeChangeTimes(root) === before, await holds(root)]).toEqual([[], true, [false, false]]);
  });

  it("does without a record where the hash process cannot start, at the open and at a save", async () => {
    const root = repo();
    const checkpoint = await openCheckpoint(root);
    rmSync(root, { recursive: true, force: true });
    await save(checkpoint, first);
    expect(await holds(root)).toEqual([false, false]);
  });

  it("writes only when something was added since it last wrote", async () => {
    const root = repo();
    const checkpoint = await openCheckpoint(root);
    await checkpoint.save();
    const untouched = existsSync(recordOf(root));
    await save(checkpoint, first);
    const written = existsSync(recordOf(root));
    rmSync(recordOf(root));
    await checkpoint.save();
    expect([untouched, written, existsSync(recordOf(root))]).toEqual([false, true, false]);
  });

  it("keeps nothing for a tree it cannot hash", async () => {
    const root = repo();
    writeFileSync(join(root, "locked"), "");
    chmodSync(join(root, "locked"), 0o000);
    await save(await openCheckpoint(root), first);
    expect([existsSync(recordOf(root)), await holds(root)]).toEqual([false, [false, false]]);
  });

  it("keeps what another run of the same tree saved meanwhile", async () => {
    const root = repo();
    const [one, other] = [await openCheckpoint(root), await openCheckpoint(root)];
    await save(one, first);
    await save(other, second);
    expect(await holds(root)).toEqual([true, true]);
  });

  it("leaves the process free to work while it hashes the tree", async () => {
    let ticks = 0;
    const timer = setInterval(() => void ticks++, 1);
    await openCheckpoint(repo());
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(2);
  });

  it("does without a record outside a work tree and where it cannot write one", async () => {
    const plain = gateFixtureRoot({ "a.ts": GUARD });
    const blocked = repo();
    roots.push(plain);
    mkdirSync(recordOf(blocked));
    for (const root of [plain, blocked]) await save(await openCheckpoint(root), first);
    expect([await holds(plain), await holds(blocked)]).toEqual([
      [false, false],
      [false, false],
    ]);
  });
});
