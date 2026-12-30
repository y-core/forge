import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import process from "node:process";

import { version } from "bun";

import { worktreeChangeTimes, worktreeGitPath } from "../../cli/worktree";
import { failingGit, gitIn, worktreeFixture } from "../../cli/worktree.fixture";
import { gateFixtureRoot } from "../checks/gate.fixture";
import { digestJudging, openCheckpoint } from "./checkpoint";
import { alterationOf, GUARD, guardTest } from "./red-proof.fixture";
import type { Alteration, Checkpoint, NoticingTest } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const FILES = { "a.ts": GUARD, "b.ts": GUARD, "a.test.ts": guardTest(-1, "refused", "./a"), "b.test.ts": guardTest(1, "ok", "./a") };

const first = { alteration: alterationOf("a.ts", GUARD, "n < 0", "true"), by: { test: "b.test.ts", name: "answers" } };
const second = { alteration: { ...first.alteration, text: "false" }, by: { test: "a.test.ts" } };
const ASKED = [first.alteration, second.alteration];

function repo(): string {
  const root = worktreeFixture(FILES);
  roots.push(root);
  return root;
}

const recordOf = (root: string): string => worktreeGitPath(root, "forge-red-proof.json") ?? "";

async function open(root: string, onProgress?: (line: string) => void): Promise<Checkpoint> {
  const checkpoint = await openCheckpoint(root, onProgress);
  checkpoint.recall(ASKED);
  return checkpoint;
}

async function save(checkpoint: Checkpoint, caught: { alteration: Alteration; by: NoticingTest }): Promise<void> {
  checkpoint.add(caught.alteration, caught.by);
  await checkpoint.save();
}

async function saved(root = repo()): Promise<string> {
  await save(await open(root), first);
  return root;
}

const recall = async (root: string, asked: readonly Alteration[] = ASKED): Promise<string[]> => {
  const known = (await openCheckpoint(root)).recall(asked);
  return asked.map((alteration) => {
    const found = known.get(alteration);
    return found === undefined ? "none" : found.kept ? "kept" : "hint";
  });
};

describe("digestJudging()", () => {
  it.each(["judge.ts", "run.ts", "preload.ts"])("changes with `%s`", (name) => {
    const edited = digestJudging((module) => (module === name ? "edited" : "text"));
    expect(edited).not.toBe(digestJudging(() => "text"));
  });

  it("reads the modules themselves, and is what an entry names as its judge", async () => {
    const root = await saved();
    const { caught } = JSON.parse(readFileSync(recordOf(root), "utf-8")) as { caught: { judge: string }[] };
    const read = digestJudging((name) => readFileSync(join(import.meta.dir, name), "utf-8"));
    expect([digestJudging(), ...caught.map(({ judge }) => judge)]).toEqual([read, read]);
  });
});

describe("openCheckpoint()", () => {
  it("keeps what an earlier run saved, with the test that noticed, through a commit and an edit to any other file", async () => {
    const root = await saved();
    writeFileSync(join(root, "c.ts"), "new\n");
    writeFileSync(join(root, "a.test.ts"), "edited\n");
    gitIn(root, ["add", "-A"]);
    gitIn(root, ["commit", "-qm", "c"]);
    const known = (await openCheckpoint(root)).recall(ASKED);
    expect([...known]).toEqual([[first.alteration, { kept: true, by: first.by }]]);
  });

  it.each(["a.ts", "b.test.ts"])(
    "gives only the test to try first once `%s` is edited, and keeps the alteration when it is put back",
    async (path) => {
      const root = await saved();
      const text = readFileSync(join(root, path), "utf-8");
      writeFileSync(join(root, path), `${text}// edited\n`);
      const edited = [...(await openCheckpoint(root)).recall(ASKED)];
      writeFileSync(join(root, path), text);
      expect([edited, await recall(root)]).toEqual([[[first.alteration, { kept: false, by: first.by }]], ["kept", "none"]]);
    },
  );

  it("gives no test once its file is gone", async () => {
    const root = await saved();
    rmSync(join(root, "b.test.ts"));
    expect(await recall(root)).toEqual(["none", "none"]);
  });

  it("tells apart the file, the replacement, the code and what was done, and takes a moved one for a test to try", async () => {
    const root = await saved();
    const { alteration } = first;
    const { start, end } = alteration;
    const asked = [
      alteration,
      { ...alteration, start: start + 1, end: end + 1 },
      { ...alteration, end: end + 1 },
      { ...alteration, file: "b.ts" },
      { ...alteration, text: "" },
      { ...alteration, start: start + 1, code: "n < 1" },
      { ...alteration, start: start + 1, change: "forced to true" },
    ];
    expect(await recall(root, asked)).toEqual(["kept", "hint", "hint", "none", "none", "none", "none"]);
  });

  const entriesOf = (root: string): Record<string, unknown>[] => JSON.parse(readFileSync(recordOf(root), "utf-8")).caught;

  it.each(["root", "judge"])("holds nothing from a record with another `%s`", async (field) => {
    const root = await saved();
    const [entry] = entriesOf(root);
    expect(typeof entry?.[field]).toBe("string");
    writeFileSync(recordOf(root), JSON.stringify({ proved: [], caught: [{ ...entry, [field]: "other" }] }));
    expect(await recall(root)).toEqual(["none", "none"]);
  });

  it("keeps nothing that another Bun judged", async () => {
    const root = await saved();
    const [entry] = entriesOf(root);
    expect(entry?.bun).toBe(version);
    writeFileSync(recordOf(root), JSON.stringify({ proved: [], caught: [{ ...entry, bun: "0.0.1" }] }));
    expect(await recall(root)).not.toContain("kept");
  });

  it.each([
    "",
    "{",
    "null",
    "[]",
    '{ "proved": [], "caught": 1 }',
    JSON.stringify({ tree: "a".repeat(40), root: "/app", forge: "b".repeat(64), bun: version, caught: ["c".repeat(64)] }),
  ])("holds nothing from the corrupt or old record `%s`, and saves over it", async (text) => {
    const root = await saved();
    writeFileSync(recordOf(root), text);
    const held = await recall(root);
    await saved(root);
    expect([held, await recall(root)]).toEqual([
      ["none", "none"],
      ["kept", "none"],
    ]);
  });

  it("reads past each malformed entry, and trusts none that lacks a field other than the test's name", async () => {
    const root = await saved();
    const [entry = {}] = entriesOf(root);
    const broken = Object.keys(entry)
      .filter((field) => field !== "name")
      .map((field) => ({ ...entry, [field]: null }));
    const read = async (caught: readonly unknown[]): Promise<string[]> => {
      writeFileSync(recordOf(root), JSON.stringify({ proved: [], caught }));
      return recall(root);
    };
    expect(broken.length).toBeGreaterThan(9);
    expect([await read([null, 1, "x", [], ...broken]), await read([null, 1, "x", [], ...broken, entry])]).toEqual([
      ["none", "none"],
      ["kept", "none"],
    ]);
  });

  it("counts no tree of a malformed entry as proved", async () => {
    const root = await saved();
    const entry = { tree: "a".repeat(40), root, scope: "s" };
    const { tree: _tree, ...lacking } = entry;
    writeFileSync(recordOf(root), JSON.stringify({ proved: [null, 1, { ...entry, tree: 1 }, lacking, entry], caught: [] }));
    expect([...(await openCheckpoint(root)).proved("s")]).toEqual([entry.tree]);
  });

  it("keeps on a save what this run asked for and did not reach, and drops what it no longer asks for", async () => {
    const root = await saved();
    await save(await open(root), second);
    writeFileSync(join(root, "a.ts"), `${GUARD}// edited\n`);
    await save(await open(root), second);
    const cut = await recall(root);
    const last = await openCheckpoint(root);
    last.recall([second.alteration]);
    await save(last, second);
    expect([cut, await recall(root)]).toEqual([
      ["hint", "kept"],
      ["none", "kept"],
    ]);
  });

  it("ignores an entry whose test name is no string", async () => {
    const root = await saved();
    const [entry] = entriesOf(root);
    const said: string[][] = [];
    for (const name of [1, null, ["answers"], "answers"]) {
      writeFileSync(recordOf(root), JSON.stringify({ proved: [], caught: [{ ...entry, name }] }));
      said.push(await recall(root));
    }
    expect(said).toEqual([
      ["none", "none"],
      ["none", "none"],
      ["none", "none"],
      ["kept", "none"],
    ]);
  });

  it("keeps on a save the test for an alteration that an edit above it moved and the cut run did not reach", async () => {
    const root = await saved();
    await save(await open(root), second);
    const above = "// above\n";
    writeFileSync(join(root, "a.ts"), above + GUARD);
    const moved = ASKED.map((alteration) => ({ ...alteration, start: alteration.start + above.length, end: alteration.end + above.length }));
    const cut = await openCheckpoint(root);
    cut.recall(moved);
    for (const alteration of moved.slice(1)) cut.add(alteration, second.by);
    await cut.save();
    expect(await recall(root, moved)).toEqual(["hint", "kept"]);
  });

  it("tells apart two places that hold the same code, also once an edit moved both", async () => {
    const root = repo();
    const twice = GUARD + GUARD.replace("guard", "again");
    writeFileSync(join(root, "a.ts"), twice);
    const start = twice.lastIndexOf("n < 0");
    const places = [first.alteration, { ...first.alteration, start, end: start + "n < 0".length }];
    const tests = [first.by, second.by];
    const checkpoint = await openCheckpoint(root);
    checkpoint.recall(places);
    for (const [index, by] of tests.entries()) checkpoint.add(places[index] ?? first.alteration, by);
    await checkpoint.save();
    const unmoved = [...(await openCheckpoint(root)).recall(places).values()];

    const above = "// above\n";
    writeFileSync(join(root, "a.ts"), above + twice);
    const moved = places.map((place) => ({ ...place, start: place.start + above.length, end: place.end + above.length }));
    expect([unmoved, [...(await openCheckpoint(root)).recall(moved).values()]]).toEqual([
      tests.map((by) => ({ kept: true, by })),
      tests.map((by) => ({ kept: false, by })),
    ]);
  });

  it("keeps on a save what another gate root of the repository saved", async () => {
    const top = worktreeFixture(
      Object.fromEntries(["one", "two"].flatMap((app) => Object.entries(FILES).map(([path, text]) => [`${app}/${path}`, text]))),
    );
    roots.push(top);
    const [one, two] = [join(top, "one"), join(top, "two")];
    await saved(one);
    const other = await recall(two);
    await saved(two);
    expect([other, await recall(one), await recall(two)]).toEqual([
      ["none", "none"],
      ["kept", "none"],
      ["kept", "none"],
    ]);
  });

  it("saves nothing more once the tree changed under it, even when the tree is put back", async () => {
    const root = repo();
    const checkpoint = await open(root);
    writeFileSync(join(root, "a.ts"), "edited\n");
    await save(checkpoint, first);
    writeFileSync(join(root, "a.ts"), GUARD);
    await save(checkpoint, second);
    expect([existsSync(recordOf(root)), await recall(root)]).toEqual([false, ["none", "none"]]);
  });

  it.each<[string, (root: string) => void]>([
    ["an edit", (root) => [`${GUARD} `, GUARD].forEach((text) => writeFileSync(join(root, "a.ts"), text))],
    ["a new file", (root) => [writeFileSync(join(root, "new.ts"), ""), rmSync(join(root, "new.ts"))]],
    ["an edit above the root it was opened at", (root) => ["x", "top"].forEach((text) => writeFileSync(join(root, "../top.ts"), text))],
  ])("saves nothing once %s was made and undone before the save", async (_name, change) => {
    const top = worktreeFixture({ "top.ts": "top", "app/a.ts": GUARD, "app/a.test.ts": "", "app/b.test.ts": "" });
    roots.push(top);
    const root = join(top, "app");
    const checkpoint = await open(root);
    change(root);
    await save(checkpoint, first);
    expect([existsSync(recordOf(root)), await recall(root)]).toEqual([false, ["none", "none"]]);
  });

  it("says once that it stopped saving, also where only an ignored file came and went", async () => {
    const root = worktreeFixture({ ...FILES, ".gitignore": "out.log\n" });
    roots.push(root);
    const lines: string[] = [];
    const checkpoint = await open(root, (line) => void lines.push(line));
    await save(checkpoint, first);
    const kept = [...lines];
    writeFileSync(join(root, "out.log"), "");
    rmSync(join(root, "out.log"));
    await save(checkpoint, second);
    await save(checkpoint, second);
    expect([kept, lines, await recall(root)]).toEqual([
      [],
      ["saving stopped, because a file was changed, added or removed during the run"],
      ["kept", "none"],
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
      const checkpoint = await open(root, (line) => void lines.push(line));
      await whereGitFails(command, () => save(checkpoint, first));
      const early = existsSync(recordOf(root));
      await save(checkpoint, second);
      expect([early, lines, await recall(root)]).toEqual([false, [], ["kept", "kept"]]);
    },
  );

  it("keeps what it could not write to the record for the next save", async () => {
    const root = repo();
    const checkpoint = await open(root);
    mkdirSync(recordOf(root));
    await save(checkpoint, first);
    rmSync(recordOf(root), { recursive: true });
    await save(checkpoint, second);
    expect(await recall(root)).toEqual(["kept", "kept"]);
  });

  it("keeps nothing, blames no edit and touches no file where git cannot place the record", async () => {
    const root = repo();
    const lines: string[] = [];
    const before = worktreeChangeTimes(root);
    const home = process.cwd();
    process.chdir(root);
    try {
      const checkpoint = await whereGitFails("--git-path", () => open(root, (line) => void lines.push(line)));
      await save(checkpoint, first);
      await save(checkpoint, second);
    } finally {
      process.chdir(home);
    }
    expect([lines, worktreeChangeTimes(root) === before, await recall(root)]).toEqual([[], true, ["none", "none"]]);
  });

  it("does without a record where the hash process cannot start, at the open and at a save", async () => {
    const root = repo();
    const checkpoint = await open(root);
    rmSync(root, { recursive: true, force: true });
    await save(checkpoint, first);
    expect(await recall(root)).toEqual(["none", "none"]);
  });

  it("writes only when something was added since it last wrote", async () => {
    const root = repo();
    const checkpoint = await open(root);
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
    await save(await open(root), first);
    expect([existsSync(recordOf(root)), await recall(root)]).toEqual([false, ["none", "none"]]);
  });

  it("keeps what another run of the same tree saved meanwhile", async () => {
    const root = repo();
    const [one, other] = [await open(root), await open(root)];
    await save(one, first);
    await save(other, second);
    expect(await recall(root)).toEqual(["kept", "kept"]);
  });

  it("leaves the process free to work while it hashes the tree", async () => {
    let ticks = 0;
    const timer = setInterval(() => void ticks++, 1);
    await openCheckpoint(repo());
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(2);
  });

  it("does without a record outside a work tree and where it cannot write one", async () => {
    const plain = gateFixtureRoot(FILES);
    const blocked = repo();
    roots.push(plain);
    mkdirSync(recordOf(blocked));
    for (const root of [plain, blocked]) await save(await open(root), first);
    expect([await recall(plain), await recall(blocked)]).toEqual([
      ["none", "none"],
      ["none", "none"],
    ]);
  });
});
