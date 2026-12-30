import { afterAll, describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { worktreeChanges, worktreeGitPath, worktreeHash, worktreeTree } from "../../cli/worktree";
import { failingGit, gitIn, gitWorkTree, worktreeFixture } from "../../cli/worktree.fixture";
import { gateFixtureRoot } from "../checks/gate.fixture";
import { formatCheckResult } from "../finding";
import { checkRedProof, hasOxcParser, settleAlterations } from "./check";
import { openCheckpoint } from "./checkpoint";
import { alterationOf, GUARD, guardTest, proveHead } from "./red-proof.fixture";
import type { JudgedAlteration, RedProofCheckOptions, TestRunner } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const PLAIN = 'export function guard(n: number): string {\n  return "ok";\n}\n';

function unprovedRepo(files: Record<string, string>): string {
  const root = worktreeFixture(files);
  roots.push(root);
  return root;
}

function provedRepo(files: Record<string, string>): string {
  const root = unprovedRepo(files);
  proveHead(root);
  return root;
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
}

function commit(root: string, files: Record<string, string> = {}): void {
  write(root, files);
  gitIn(root, ["add", "-A"]);
  gitIn(root, ["commit", "-qm", "next"]);
}

function changedRepo(files: Record<string, string>): string {
  const root = provedRepo({ "package.json": '{ "name": "fixture", "type": "module" }\n', "src/guard.ts": PLAIN });
  write(root, { "src/guard.ts": GUARD, ...files });
  return root;
}

const check = (root: string, options: Partial<RedProofCheckOptions> = {}): ReturnType<typeof checkRedProof> =>
  // One worker, because the red-proof step runs this file in several processes at once.
  checkRedProof({ root, sources: ["src"], workers: 1, ...options });

const report = async (root: string, options: Partial<RedProofCheckOptions> = {}): Promise<string> => formatCheckResult(await check(root, options));

const FULL_TEST = `${guardTest(-1, "refused")}it("accepts", () => {\n  expect(guard(1)).toBe("ok");\n});\n`;

describe("checkRedProof()", () => {
  it("passes a change every line of which a test guards, and leaves the checkout and the temp folder as they were", async () => {
    const root = changedRepo({ "src/guard.test.ts": FULL_TEST });
    const before = [worktreeHash(root), worktreeChanges(root)];
    expect(await report(root)).toBe("  ok 3 alterations of 1 changed file noticed by a test");
    expect([worktreeHash(root), worktreeChanges(root)]).toEqual(before);
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith("forge-red-proof-") && name.includes(`-${process.pid}-`))).toEqual([]);
  });

  it("fails and names the line once the test that covers it is gone", async () => {
    const root = changedRepo({ "src/guard.test.ts": guardTest(1, "ok") });
    expect((await report(root)).split("\n")).toEqual([
      "FAIL src/guard.ts:2: no test fails with `n < 0` forced to false",
      "    none of the 1 test file that load it noticed",
      "    add a test that fails without it, or exempt the code with a reason",
      'FAIL src/guard.ts:2: no test fails with `if (n < 0) return "refused";` put back to its old text',
      "    none of the 1 test file that load it noticed",
      "    add a test that fails without it, or exempt the code with a reason",
    ]);
  });

  it("lists an alteration that only breaks an import as not counted, never as noticed", async () => {
    const root = changedRepo({
      "src/guard.ts": "export const other = 1;\n",
      "src/guard.test.ts": 'import { expect, it } from "bun:test";\nimport { other } from "./guard";\nit("is", () => expect(other).toBe(1));\n',
    });
    expect(await report(root)).toBe(
      [
        "warn: 1 alteration not counted, each for the reason beside it",
        "    src/guard.ts:1 `export const other = 1;` put back to its old text: its module does not load, or its tests were killed",
        "  ok 0 alterations of 1 changed file noticed by a test",
      ].join("\n"),
    );
  });

  it("does not count old text that leaves a name undeclared, though the test then fails", async () => {
    const root = provedRepo({ "src/guard.ts": PLAIN.replace('"ok"', "gone(n)"), "src/guard.test.ts": guardTest(1, "1") });
    writeFileSync(join(root, "src/guard.ts"), PLAIN.replace('"ok"', "String(n)"));
    expect(await report(root)).toBe(
      [
        "warn: 1 alteration not counted, each for the reason beside it",
        "    src/guard.ts:2 `return String(n);` put back to its old text: leaves `gone` undeclared",
        "  ok 0 alterations of 1 changed file noticed by a test",
      ].join("\n"),
    );
  });

  it("finds a test that loads the file by the package's own name", async () => {
    const root = changedRepo({
      "package.json": '{ "name": "fixture", "type": "module", "exports": { "./guard": "./src/guard.ts" } }\n',
      "src/named.test.ts": FULL_TEST.replace("./guard", "fixture/guard"),
    });
    expect(await report(root)).toBe("  ok 3 alterations of 1 changed file noticed by a test");
  });

  it("names a changed file no `bun test` file loads, and passes over a test, a declaration file and an excluded source", async () => {
    const root = changedRepo({ "src/types.d.ts": "export declare const a: 1;\n", "src/x.fixture.ts": "go();\n", "src/skipped.ts": "go();\n" });
    expect(await report(root, { sources: ["src", "!src/skipped.ts"] })).toBe(
      [
        "warn src/guard.ts: unproved, because no `bun test` file loads it",
        "    prove each guard in it with `forge red-proof`, against the spec that covers it",
        "  ok 0 alterations of 1 changed file noticed by a test",
      ].join("\n"),
    );
  });

  it("names each new file that holds code, whatever it alters there, and one no test loads as unproved", async () => {
    const root = changedRepo({
      "src/guard.ts": PLAIN,
      "src/allow.ts": 'export const LIMIT = 5;\nexport const allow = (role: string): boolean => role === "admin";\n',
      "src/allow.test.ts": 'import { it } from "bun:test";\nimport "./allow";\nit("loads", () => {});\n',
      "src/lone.ts": "export const lone = 1;\n",
      "src/shape.ts": "export type Shape = 1;\n",
    });
    expect(await report(root)).toBe(
      [
        "warn: only conditions, `&&` and `||` operands, throws, early returns and expression statements are altered in 1 new file",
        "    prove any other code that matters with `forge red-proof`",
        "    src/allow.ts",
        "warn src/lone.ts: unproved, because no `bun test` file loads it",
        "    prove each guard in it with `forge red-proof`, against the spec that covers it",
        "  ok 0 alterations of 3 changed files noticed by a test",
      ].join("\n"),
    );
  });

  it("names a new file though a test notices every alteration in it", async () => {
    const root = changedRepo({
      "src/guard.ts": PLAIN,
      "src/policy.ts":
        'export const POLICY = {\n  limit: 5,\n  check: (n: number): void => {\n    if (n < 0) throw new Error("no");\n  },\n};\nexport const access = (role: string, a: boolean, b: boolean): unknown => ({\n  admin: role === "admin",\n  both: a && b,\n});\n',
      "src/policy.test.ts":
        'import { expect, it } from "bun:test";\nimport { access, POLICY } from "./policy";\nit("holds", () => {\n  POLICY.check(1);\n  expect(() => POLICY.check(-1)).toThrow();\n  expect([access("", true, false), access("", false, true)]).toMatchObject([{ both: false }, { both: false }]);\n});\n',
    });
    expect(await report(root)).toBe(
      [
        "warn: only conditions, `&&` and `||` operands, throws, early returns and expression statements are altered in 1 new file",
        "    prove any other code that matters with `forge red-proof`",
        "    src/policy.ts",
        "  ok 4 alterations of 1 changed file noticed by a test",
      ].join("\n"),
    );
  });

  it("warns where a guard and an operand were only removed", async () => {
    const held =
      "export const f = (a: number, b: number): number => {\n  if (a < 0) throw new Error();\n  const c =\n    a > 1 &&\n    b > 1;\n  return c ? 1 : 0;\n};\n";
    const root = provedRepo({ "src/f.ts": held, "src/f.test.ts": 'import "./f";\n' });
    writeFileSync(join(root, "src/f.ts"), held.replace("  if (a < 0) throw new Error();\n", "").replace("    a > 1 &&\n", ""));
    expect((await report(root)).split("\n").slice(0, 3)).toEqual([
      "warn: 2 alterations not counted, each for the reason beside it",
      "    src/f.ts:2 `if (a < 0) throw new Error();` removed: the step does not put removed code back",
      "    src/f.ts:3 `a > 1 &&` removed: the step does not put removed code back",
    ]);
  });

  it("lets an exempted alteration through, and fails an exemption that matches nothing", async () => {
    const root = changedRepo({ "src/guard.test.ts": guardTest(1, "ok") });
    const exempt = [
      { file: "src/guard.ts", code: "n < 0", reason: "r" },
      { file: "src/guard.ts", code: 'if (n < 0) return "refused";', reason: "r" },
    ];
    expect(await report(root, { exempt })).toBe("  ok 0 alterations of 1 changed file noticed by a test");
    expect((await check(root, { exempt: [...exempt, { file: "src/guard.ts", code: "gone", reason: "r" }] })).findings).toEqual([
      { level: "fail", file: "src/guard.ts", message: "a red-proof exemption quotes `gone`, which the file does not hold — delete the entry" },
    ]);
  });

  it("tries a condition forced one way only where no dropped operand covers it, an exempted one covering nothing", async () => {
    const root = changedRepo({
      "src/guard.ts": GUARD.replace("n < 0", "n < 0 && n > -9"),
      "src/guard.test.ts": `${FULL_TEST}it("accepts the lowest", () => {\n  expect(guard(-9)).toBe("ok");\n});\n`,
    });
    const exempt = [{ file: "src/guard.ts", code: "n > -9", reason: "r" }];
    expect([await report(root), await report(root, { exempt })]).toEqual([
      "  ok 4 alterations of 1 changed file noticed by a test",
      "  ok 4 alterations of 1 changed file noticed by a test, 3 of them in an earlier run",
    ]);
  });

  it("exempts only the place `within` names, where the file repeats the code", async () => {
    const twin = (name: string): string => `export function ${name}(n: number): string {\n  if (n < 0) return "no";\n  return "ok";\n}\n`;
    const root = changedRepo({
      "src/guard.ts": PLAIN,
      "src/twins.ts": twin("first") + twin("second"),
      "src/twins.test.ts": 'import { it } from "bun:test";\nimport "./twins";\nit("loads", () => {});\n',
    });
    const failing = async (options: Partial<RedProofCheckOptions>): Promise<(number | undefined)[]> =>
      (await check(root, options)).findings.filter(({ level }) => level === "fail").map(({ line }) => line);
    const within = "second(n: number): string {\n  if (n < 0)";
    expect([await failing({}), await failing({ exempt: [{ file: "src/twins.ts", code: "n < 0", within, reason: "r" }] })]).toEqual([
      [2, 2, 6, 6],
      [2, 2],
    ]);
  });

  it("runs no more tests than `maxTests`", async () => {
    const root = changedRepo({ "src/guard.test.ts": guardTest(1, "ok"), "src/other.test.ts": FULL_TEST });
    expect([await report(root, { maxTests: 1 }), (await check(root)).ok]).toEqual([
      expect.stringContaining("none of the 1 nearest of 2 test files noticed"),
      true,
    ]);
  });

  it("says so on a clean tree, still judging the exemptions", async () => {
    const root = provedRepo({ "src/guard.ts": GUARD });
    expect(await report(root)).toBe("  ok no changed source to alter");
    expect((await check(root, { exempt: [{ file: "src/none.ts", code: "x", reason: "r" }] })).ok).toBe(false);
  });

  it("refuses sources that match nothing, a source that does not exist, a broken import map, a root outside git and one with no commit", async () => {
    const root = changedRepo({});
    const broken = changedRepo({ "tsconfig.json": "{" });
    const plain = gateFixtureRoot({ "src/a.ts": "" });
    const empty = gateFixtureRoot({ "src/a.ts": "" });
    gitWorkTree(empty);
    roots.push(plain, empty);
    expect([
      await report(root, { sources: ["none"] }),
      (await check(root, { sources: ["src", "none"] })).ok,
      (await check(broken)).findings[0]?.file,
      await report(plain),
      await report(empty),
    ]).toEqual([
      "FAIL: `sources` matched no module — refusing to report a green red-proof gate that scanned nothing",
      false,
      "tsconfig.json",
      "FAIL: the change cannot be read, because the root is in no git work tree with a commit",
      "FAIL: the change cannot be read, because the root is in no git work tree with a commit",
    ]);
  });
});

describe("checkRedProof() — the commit it reads the change against", () => {
  const BASE = { "README.md": "# app\n" };
  const module = (name: string): Record<string, string> => ({ [`src/${name}.ts`]: `export const ${name} = 1;\n` });
  const SEED = { ...BASE, ...module("seed") };

  // No test loads these modules, so each one judged is named in a warning and no test process starts.
  const judged = async (root: string, options: Partial<RedProofCheckOptions> = {}): Promise<string[]> =>
    (await check(root, options)).findings
      .filter(({ message }) => message.startsWith("unproved"))
      .map(({ file = "" }) => file)
      .sort();

  const push = (root: string): void => gitIn(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);

  const provedOf = (root: string): { tree: string; root: string; scope: string }[] => {
    const path = worktreeGitPath(root, "forge-red-proof.json") ?? "";
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")).proved ?? []) : [];
  };

  it("judges the pending change alone once a green run judged what `HEAD` holds", async () => {
    const root = provedRepo(SEED);
    write(root, module("a"));
    const first = await judged(root);
    commit(root);
    write(root, module("b"));
    expect([first, await judged(root)]).toEqual([["src/a.ts"], ["src/b.ts"]]);
  });

  it("judges a commit no run judged beside the pending change, and nothing before the nearest cleared commit", async () => {
    const root = provedRepo(SEED);
    commit(root, module("a"));
    proveHead(root);
    commit(root, module("b"));
    commit(root, module("c"));
    write(root, module("d"));
    expect(await judged(root)).toEqual(["src/b.ts", "src/c.ts", "src/d.ts"]);
  });

  it.each(["main", "side"])("judges across a merge only the side that was not proved, when `%s` was", async (proved) => {
    const root = provedRepo(SEED);
    gitIn(root, ["branch", "-M", "main"]);
    gitIn(root, ["checkout", "-qb", "side"]);
    commit(root, module("side"));
    gitIn(root, ["checkout", "-q", "main"]);
    commit(root, module("main"));
    gitIn(root, ["checkout", "-q", proved]);
    const alone = await judged(root);
    gitIn(root, ["checkout", "-q", "main"]);
    gitIn(root, ["merge", "-q", "--no-ff", "-m", "merge", "side"]);
    expect([alone, await judged(root)]).toEqual([[`src/${proved}.ts`], [proved === "main" ? "src/side.ts" : "src/main.ts"]]);
  });

  it("with nothing proved, judges from where `HEAD` left `origin/main`, and warns of nothing", async () => {
    const root = unprovedRepo(SEED);
    commit(root, module("a"));
    push(root);
    commit(root, module("b"));
    write(root, module("c"));
    expect((await check(root)).findings.map(({ file }) => file)).toEqual(["src/b.ts", "src/c.ts"]);
  });

  const UNPROVED_HISTORY = "no earlier commit is proved, so only the uncommitted change was judged";

  // Each holds one released commit and one after it, neither proved.
  const unprovedHistory = (): string => {
    const root = unprovedRepo(SEED);
    gitIn(root, ["branch", "-M", "main"]);
    gitIn(root, ["tag", "v1.0.0"]);
    commit(root, module("a"));
    return root;
  };
  const onMain = (): string => {
    const root = unprovedHistory();
    push(root);
    return root;
  };
  const shallowClone = (): string => {
    const outside = gateFixtureRoot();
    roots.push(outside);
    const root = join(outside, "clone");
    gitIn(outside, ["clone", "-q", "--depth", "1", `file://${unprovedHistory()}`, root]);
    return root;
  };

  it.each([
    ["on a commit `origin/main` holds, a release tag before it", onMain],
    ["without `origin/main`, a release tag before `HEAD`", unprovedHistory],
    ["in a shallow clone", shallowClone],
  ])("with nothing proved, %s, judges the pending change alone with one warning, and the next run goes on from there", async (_name, create) => {
    const root = create();
    write(root, module("b"));
    const first = await check(root);
    commit(root);
    const next = await check(root);
    commit(root, module("c"));
    const last = await check(root);
    const said = first.findings.map(({ level, file, message }) => (file === undefined ? [level, message] : [level, file]));
    expect([first.ok, said.sort()]).toEqual([
      true,
      [
        ["warn", UNPROVED_HISTORY],
        ["warn", "src/b.ts"],
      ],
    ]);
    expect([next.findings, last.findings.map(({ file }) => file)]).toEqual([[], ["src/c.ts"]]);
  });

  it("with nothing proved, still fails a stale exemption, and warns again at the next run", async () => {
    const root = unprovedHistory();
    const failed = await check(root, { exempt: [{ file: "src/none.ts", code: "x", reason: "r" }] });
    const recorded = provedOf(root);
    expect([failed.ok, recorded, (await check(root)).findings.map(({ message }) => message)]).toEqual([false, [], [UNPROVED_HISTORY]]);
  });

  it.each<[string, Record<string, string>, Partial<RedProofCheckOptions>]>([
    ["an alteration no test noticed", { "src/guard.ts": GUARD, "src/guard.test.ts": guardTest(1, "ok") }, {}],
    ["a stale exemption alone", module("guard"), { exempt: [{ file: "src/none.ts", code: "x", reason: "r" }] }],
  ])("proves no tree by a run that failed on %s", async (_name, files, options) => {
    const root = provedRepo(SEED);
    write(root, files);
    const failed = await check(root, options);
    commit(root);
    expect([failed.ok, provedOf(root), (await check(root)).summary]).toEqual([false, [], expect.stringContaining("of 1 changed file")]);
  });

  it("proves no tree edited while a test ran", async () => {
    const root = provedRepo(SEED);
    const writes = 'import { writeFileSync } from "node:fs";\nwriteFileSync("written", "");\n';
    write(root, { "src/guard.ts": GUARD, "src/guard.test.ts": writes + FULL_TEST });
    const green = await check(root);
    gitIn(root, ["add", "src"]);
    gitIn(root, ["commit", "-qm", "guard"]);
    expect([green.ok, provedOf(root), await report(root)]).toEqual([true, [], expect.stringContaining("of 1 changed file")]);
  });

  it("proves no tree edited after the change was read and before a test ran", async () => {
    const root = provedRepo(SEED);
    write(root, { "src/seed.ts": "export const seed = 2;\n" });
    const bin = failingGit("-U0", `echo 'export const late = 1;' > "${root}/src/late.ts"`);
    roots.push(bin);
    const path = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${path}`;
    const first = await judged(root).finally(() => void (process.env.PATH = path));
    commit(root);
    expect([first, await judged(root)]).toEqual([["src/seed.ts"], ["src/late.ts", "src/seed.ts"]]);
  });

  it("proves a tree for its own `sources` and `maxTests` alone, whatever the exemptions and the workers", async () => {
    const root = provedRepo({ ...SEED, "lib/x.ts": "export const x = 1;\n" });
    commit(root, module("a"));
    const exempt = [{ file: "src/seed.ts", code: "seed = 1", reason: "r" }];
    const runs = [{}, { workers: 2, exempt }, { maxTests: 3 }, { sources: ["src", "lib"] }, {}];
    const said: unknown[] = [];
    for (const options of runs) said.push(await judged(root, options));
    expect(said).toEqual([["src/a.ts"], [], ["src/a.ts"], ["src/a.ts"], []]);
  });

  it("proves a tree for its own gate root alone, and takes a commit's clearance only at the top of the repository", async () => {
    const root = provedRepo({ "one/src/seed.ts": "", "two/src/seed.ts": "" });
    push(root);
    commit(root, { "one/src/a.ts": "export const a = 1;\n", "two/src/b.ts": "export const b = 1;\n" });
    const [one, two] = [join(root, "one"), join(root, "two")];
    const own = [await judged(one), await judged(one)];
    proveHead(root);
    expect([own, await judged(two)]).toEqual([[["src/a.ts"], []], ["src/b.ts"]]);
  });

  it("records a run that found nothing to alter, newest first, and keeps the last 200", async () => {
    const root = provedRepo(SEED);
    const before = Array.from({ length: 200 }, (_, at) => ({ tree: at.toString(16).padStart(40, "0"), root, scope: "s" }));
    writeFileSync(worktreeGitPath(root, "forge-red-proof.json") ?? "", JSON.stringify({ proved: before, caught: [] }));
    const summary = await report(root);
    const trees = provedOf(root).map(({ tree }) => tree);
    expect([summary, trees]).toEqual(["  ok no changed source to alter", [worktreeTree(root), ...before.slice(0, 199).map(({ tree }) => tree)]]);
  });

  it("reads past the malformed entries of its record, and an old record as empty", async () => {
    const root = provedRepo(SEED);
    push(root);
    commit(root, module("a"));
    const record = worktreeGitPath(root, "forge-red-proof.json") ?? "";
    const tree = worktreeTree(root) ?? "";
    writeFileSync(record, JSON.stringify({ tree, root, forge: "f".repeat(64), bun: "1.5.0", caught: ["c".repeat(64)] }));
    const old = await judged(root);
    const [good] = provedOf(root);
    writeFileSync(record, JSON.stringify({ proved: [null, 1, "x", {}, { tree, root }, good], caught: 1 }));
    const beside = await judged(root);
    writeFileSync(record, JSON.stringify({ proved: [null, 1, "x", {}, { tree, root }, { ...good, tree: 1 }], caught: [] }));
    expect([old, beside, await judged(root)]).toEqual([["src/a.ts"], [], ["src/a.ts"]]);
  });
});

describe("checkRedProof() run again", () => {
  const ALL = "3 alterations of 1 changed file noticed by a test";

  // Logs what each run answers, before any test can end the run, and holds one without its guard while `wait` exists.
  const counted = (log: string, wait: string): string =>
    `import { appendFileSync, existsSync } from "node:fs";
${FULL_TEST.replace(
  'it("answers"',
  `it("counts", async () => {
  const said = guard(-1) + guard(1);
  appendFileSync(${JSON.stringify(log)}, said + "\\n");
  while (said === "okok" && existsSync(${JSON.stringify(wait)})) await new Promise((settle) => setTimeout(settle, 20));
});
it("answers"`,
)}`;

  it("tries nothing a test already noticed and says so, and finds nothing to alter once the change is committed", async () => {
    const root = changedRepo({ "src/guard.test.ts": FULL_TEST });
    const first = await report(root);
    const lines: string[] = [];
    const again = await report(root, { onProgress: (line) => void lines.push(line) });
    commit(root);
    expect([first, again, await report(root)]).toEqual([
      `  ok ${ALL}`,
      `  ok ${ALL}, 3 of them in an earlier run`,
      "  ok no changed source to alter",
    ]);
    expect(lines).toEqual(["3 alterations of 3 noticed in an earlier run"]);
  });

  it("says that it saves nothing where the tests write into the tree", async () => {
    const writes = 'import { writeFileSync } from "node:fs";\nwriteFileSync("written", "");\n';
    const root = changedRepo({ "src/guard.test.ts": writes + FULL_TEST });
    const lines: string[] = [];
    await check(root, { onProgress: (line) => void lines.push(line) });
    expect([lines, await report(root)]).toEqual([["saving stopped, because a file was changed, added or removed during the run"], `  ok ${ALL}`]);
  });

  it("tries again what no test noticed, and fails it every time", async () => {
    const root = changedRepo({ "src/guard.test.ts": guardTest(1, "ok") });
    const [first, again] = [await check(root), await check(root)];
    expect([first.ok, again.findings, again.summary]).toEqual([
      false,
      first.findings,
      "1 alteration of 1 changed file noticed by a test, 1 of them in an earlier run",
    ]);
  });

  it("on an interrupt says what is left, ends by the signal and proves no tree, so the next run tries only what is left, committed or not", async () => {
    const outside = gateFixtureRoot({ wait: "", log: "" });
    roots.push(outside);
    const [log, wait] = [join(outside, "log"), join(outside, "wait")];
    const root = changedRepo({ "src/guard.test.ts": counted(log, wait) });
    const script = `import { checkRedProof } from ${JSON.stringify(join(import.meta.dir, "check.ts"))};
await checkRedProof({ root: ${JSON.stringify(root)}, sources: ["src"], workers: 1, onProgress: (line) => console.error(line) });
console.log("went on");
`;
    const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout?.on("data", (chunk: unknown) => void (output += String(chunk)));
    child.stderr?.on("data", (chunk: unknown) => void (output += String(chunk)));
    const ended = new Promise((settle) => child.on("close", settle));
    const lines = (): string[] => readFileSync(log, "utf-8").split("\n").slice(0, -1);
    for (const end = Date.now() + 15_000; !lines().includes("okok") && Date.now() < end;) await new Promise((settle) => setTimeout(settle, 20));
    child.kill("SIGINT");
    await ended;
    expect([child.signalCode, output]).toEqual(["SIGINT", "interrupted with 2 alterations of 3 left to try\n"]);

    rmSync(wait);
    writeFileSync(log, "");
    commit(root);
    expect(await report(root)).toBe(`  ok ${ALL}, 1 of them in an earlier run`);
    expect(lines().filter((line) => line === "refusedrefused")).toEqual([]);
  }, 30_000);
});

describe("checkRedProof() after an edit", () => {
  const touch = (root: string, path: string): void => writeFileSync(join(root, path), `${readFileSync(join(root, path), "utf-8")}// edited\n`);

  const ALL = "  ok 3 alterations of 1 changed file noticed by a test";
  const KEPT = `${ALL}, 3 of them in an earlier run`;

  function logFile(): { log: string; take: () => string[] } {
    const outside = gateFixtureRoot({ log: "" });
    roots.push(outside);
    const log = join(outside, "log");
    const take = (): string[] => {
      const lines = readFileSync(log, "utf-8").split("\n").slice(0, -1).sort();
      writeFileSync(log, "");
      return lines;
    };
    return { log, take };
  }

  // Each test logs its id and what the guard answered it, before it can fail.
  const says = (log: string, id: string, value: number, answer: string, name = id): string =>
    `it(${JSON.stringify(name)}, () => {
  const said = guard(${value});
  appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(id)} + " " + said + "\\n");
  expect(said).toMatch(new RegExp(${JSON.stringify(answer)}));
});
`;
  const file = (body: string, from = "./guard"): string =>
    `import { appendFileSync } from "node:fs";\nimport { describe, expect, it } from "bun:test";\nimport { guard } from "${from}";\n${body}`;
  const both = (log: string, refused = "^refused$", name = "refuses"): string =>
    file(says(log, "accepts", 1, "^ok$") + says(log, "refuses", -1, refused, name));
  const WEAK = "^(ok|refused)$";

  // Each remembered test alone: once with nothing altered, then with each alteration it noticed.
  const ALONE = ["accepts ok", "accepts refused", "refuses ok", "refuses ok", "refuses refused"];

  const failures = async (root: string): Promise<string[]> =>
    (await check(root)).findings.filter(({ level }) => level === "fail").map(({ message }) => message);
  const UNNOTICED = ["no test fails with `n < 0` forced to false", 'no test fails with `if (n < 0) return "refused";` put back to its old text'];

  it("runs no test while the source and the test that noticed are unchanged, whatever else changed", async () => {
    const { log, take } = logFile();
    const root = changedRepo({ "src/guard.test.ts": both(log) });
    const first = await report(root);
    const ran = take().length;
    write(root, { "README.md": "edited\n" });
    expect([first, ran > 0, await report(root), take()]).toEqual([ALL, true, KEPT, []]);
  });

  it.each([
    ["the test", "src/guard.test.ts", (text: string) => `${text}// edited\n`],
    ["the source", "src/guard.ts", (text: string) => `// moved\n\n${text}`],
  ])("after an edit to %s, runs only the test that noticed each alteration of it, and then keeps the new result", async (_name, path, edit) => {
    const { log, take } = logFile();
    const other = logFile();
    const root = provedRepo({ "src/guard.ts": PLAIN, "src/limit.ts": PLAIN });
    write(root, {
      "src/guard.ts": GUARD,
      "src/limit.ts": GUARD,
      "src/guard.test.ts": both(log),
      "src/limit.test.ts": both(other.log).replace("./guard", "./limit"),
    });
    await check(root);
    take();
    other.take();
    writeFileSync(join(root, path), edit(readFileSync(join(root, path), "utf-8")));
    const edited = [await report(root), take(), other.take()];
    const settled = [await report(root), take(), other.take()];
    const six = "  ok 6 alterations of 2 changed files noticed by a test";
    expect([edited, settled]).toEqual([
      [`${six}, 3 of them in an earlier run`, ALONE, []],
      [`${six}, 6 of them in an earlier run`, [], []],
    ]);
  });

  it("fails an alteration once the test that noticed it no longer does and no other test does", async () => {
    const { log } = logFile();
    const root = changedRepo({ "src/guard.test.ts": both(log) });
    const before = await failures(root);
    write(root, { "src/guard.test.ts": both(log, WEAK) });
    expect([before, await failures(root), await failures(root)]).toEqual([[], UNNOTICED, UNNOTICED]);
  });

  it("remembers another test that notices once the first no longer does", async () => {
    const { log, take } = logFile();
    const root = changedRepo({ "src/guard.test.ts": both(log), "src/other.test.ts": file(says(log, "other", -1, "^refused$")) });
    await check(root);
    write(root, { "src/guard.test.ts": both(log, WEAK) });
    const edited = await report(root);
    take();
    touch(root, "src/other.test.ts");
    expect([edited, await report(root), take()]).toEqual([ALL, `${ALL}, 1 of them in an earlier run`, ["other ok", "other ok", "other refused"]]);
  });

  it("trusts no test file that was deleted, and judges a renamed one afresh", async () => {
    const { log } = logFile();
    const root = changedRepo({ "src/guard.test.ts": both(log), "src/weak.test.ts": both(log, WEAK) });
    await check(root);
    renameSync(join(root, "src/guard.test.ts"), join(root, "src/named.test.ts"));
    const renamed = await report(root);
    rmSync(join(root, "src/named.test.ts"));
    expect([renamed, await failures(root)]).toEqual([ALL, UNNOTICED]);
  });

  it("judges afresh once the test that noticed has another name, which no test then answers to", async () => {
    const { log } = logFile();
    const root = changedRepo({ "src/guard.test.ts": both(log) });
    await check(root);
    write(root, { "src/guard.test.ts": both(log, "^refused$", "turns away") });
    expect([await report(root), await report(root)]).toEqual([ALL, KEPT]);
  });

  it("does not take for noticed what a test fails only because it runs alone", async () => {
    const leaning = (refused: string): string =>
      file(
        `let ready = false;\nit("prepares", () => {\n  ready = true;\n  expect(guard(1)).toBe("ok");\n});\nit("leans", () => {\n  expect(ready).toBe(true);\n  expect(guard(-1)).toMatch(new RegExp("${refused}"));\n});\n`,
      );
    const root = changedRepo({ "src/guard.test.ts": leaning("^refused$") });
    const before = await failures(root);
    write(root, { "src/guard.test.ts": leaning(WEAK) });
    expect([before, await failures(root)]).toEqual([[], UNNOTICED]);
  });

  it("runs alone the one test of that name, its `describe`s included, whatever characters they hold", async () => {
    const { log, take } = logFile();
    const chain = ['guard() & "co" <n>', "[a|b]+ (x)?"];
    const name = "refuses n < 0, it's $1.50 \\ a*b^ — é";
    const nest = (names: readonly string[], body: string): string =>
      names.reduceRight((inner, title) => `describe(${JSON.stringify(title)}, () => {\n${inner}});\n`, body);
    const root = changedRepo({
      "src/guard.test.ts": file(
        nest(chain, says(log, "named", -1, "^refused$", name) + says(log, "longer", 1, "^ok$", `${name} twice`)) +
          nest(["outer", ...chain], says(log, "deeper", 1, "^ok$", name)),
      ),
    });
    const first = await report(root);
    take();
    touch(root, "src/guard.test.ts");
    expect([first, await report(root), take()]).toEqual([ALL, ALL, ["longer ok", "longer refused", "named ok", "named ok", "named refused"]]);
  });
});

describe("settleAlterations()", () => {
  const judged = (...texts: string[]): JudgedAlteration[] =>
    texts.map((text) => ({
      alteration: alterationOf("src/guard.ts", GUARD, "n < 0", text),
      tests: ["src/guard.test.ts"],
      loading: 1,
      verdict: "unreached",
    }));
  const repo = (): string => changedRepo({ "src/guard.test.ts": FULL_TEST });
  // Notices the alteration to `true`, and takes `slowMs` over one to `slow`.
  const runner =
    (slowMs: number): TestRunner =>
    async (tests, alteration) => {
      if (alteration?.text === "slow") await new Promise((settle) => setTimeout(settle, slowMs));
      const outcomes = new Map(tests.map((test) => [test, alteration?.text === "true" ? ("failed" as const) : ("passed" as const)]));
      return {
        timedOut: false,
        ms: 1,
        outcomes,
        ...(alteration?.text === "true" ? { failed: { test: "src/guard.test.ts", name: "accepts" } } : {}),
      };
    };
  const never = new AbortController().signal;

  it("names each alteration no test notices as it is found, and counts what is tried while it runs", async () => {
    const lines: string[] = [];
    const checkpoint = await openCheckpoint(repo());
    const asked = judged("true", "false", "slow");
    const options = { workers: 1, signal: never, checkpoint, onProgress: (line: string) => void lines.push(line), reportEveryMs: 200 };
    expect(await settleAlterations(runner(500), asked, options)).toBe(0);
    expect([asked.map(({ verdict }) => verdict), lines[0], lines[1], lines.at(-1)]).toEqual([
      ["caught", "survived", "survived"],
      "no test notices src/guard.ts:2 `n < 0` deleted",
      "2 alterations of 3 tried",
      "no test notices src/guard.ts:2 `n < 0` deleted",
    ]);
    const { length } = lines;
    await new Promise((settle) => setTimeout(settle, 450));
    expect(lines).toHaveLength(length);
  });

  it("keeps what it had saved when it is killed outright", async () => {
    const root = repo();
    const record = worktreeGitPath(root, "forge-red-proof.json") ?? "";
    const script = `import { settleAlterations } from ${JSON.stringify(join(import.meta.dir, "check.ts"))};
import { openCheckpoint } from ${JSON.stringify(join(import.meta.dir, "checkpoint.ts"))};
const run = async (tests, alteration) => {
  if (alteration?.text === "slow") await new Promise((settle) => setTimeout(settle, 15_000));
  const outcomes = new Map(tests.map((test) => [test, alteration ? "failed" : "passed"]));
  return { timedOut: false, ms: 1, outcomes, ...(alteration ? { failed: { test: tests[0], name: "accepts" } } : {}) };
};
const checkpoint = await openCheckpoint(${JSON.stringify(root)});
await settleAlterations(run, ${JSON.stringify(judged("true", "slow"))}, { workers: 1, signal: new AbortController().signal, checkpoint, saveEveryMs: 50 });
`;
    const child = spawn(process.execPath, ["-e", script], { stdio: "ignore" });
    const ended = new Promise((settle) => child.on("close", settle));
    for (const end = Date.now() + 10_000; !existsSync(record) && Date.now() < end;) await new Promise((settle) => setTimeout(settle, 20));
    child.kill("SIGKILL");
    await ended;
    const asked = judged("true", "false");
    const reused = await settleAlterations(runner(0), asked, { workers: 1, signal: never, checkpoint: await openCheckpoint(root) });
    expect([child.signalCode, reused, asked.map(({ verdict }) => verdict)]).toEqual(["SIGKILL", 1, ["caught", "survived"]]);
  }, 20_000);

  it("tries again an alteration whose run only passed its deadline", async () => {
    const root = repo();
    const stalled: TestRunner = async (tests, alteration, deadlineMs) => ({
      ...(await runner(0)(tests, alteration, deadlineMs)),
      timedOut: alteration !== undefined,
    });
    const settled: unknown[] = [];
    for (const run of [stalled, runner(0)]) {
      const asked = judged("false");
      const reused = await settleAlterations(run, asked, { workers: 1, signal: never, checkpoint: await openCheckpoint(root) });
      settled.push([reused, asked[0]?.verdict]);
    }
    expect(settled).toEqual([
      [0, "caught"],
      [0, "survived"],
    ]);
  });

  it("saves what was noticed though a run cannot start", async () => {
    const root = repo();
    const failing: TestRunner = (tests, alteration, deadlineMs) =>
      alteration?.text === "false" ? Promise.reject(new Error("no")) : runner(0)(tests, alteration, deadlineMs);
    const options = { workers: 1, signal: never, checkpoint: await openCheckpoint(root) };
    await expect(settleAlterations(failing, judged("true", "false"), options)).rejects.toThrow("no");
    const asked = judged("true");
    const reused = await settleAlterations(runner(0), asked, { workers: 1, signal: never, checkpoint: await openCheckpoint(root) });
    expect([reused, asked[0]?.verdict]).toEqual([1, "caught"]);
  });
});

describe("hasOxcParser()", () => {
  it("tells an installed peer from an absent one", () => {
    expect([hasOxcParser(), hasOxcParser("no-such-peer")]).toEqual([true, false]);
  });
});
