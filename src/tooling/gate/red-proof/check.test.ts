import { afterAll, describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { worktreeChanges, worktreeGitPath, worktreeHash } from "../../cli/worktree";
import { gitIn, worktreeFixture } from "../../cli/worktree.fixture";
import { gateFixtureRoot } from "../checks/gate.fixture";
import { formatCheckResult } from "../finding";
import { checkRedProof, hasOxcParser, settleAlterations } from "./check";
import { openCheckpoint } from "./checkpoint";
import { alterationOf, GUARD, guardTest } from "./red-proof.fixture";
import type { JudgedAlteration, RedProofCheckOptions, TestRunner } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const PLAIN = 'export function guard(n: number): string {\n  return "ok";\n}\n';

function changedRepo(files: Record<string, string>): string {
  const root = worktreeFixture({ "package.json": '{ "name": "fixture", "type": "module" }\n', "src/guard.ts": PLAIN });
  roots.push(root);
  for (const [path, text] of Object.entries({ "src/guard.ts": GUARD, ...files })) writeFileSync(join(root, path), text);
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
    const root = worktreeFixture({ "src/guard.ts": PLAIN.replace('"ok"', "gone(n)"), "src/guard.test.ts": guardTest(1, "1") });
    roots.push(root);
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
    const root = worktreeFixture({ "src/f.ts": held, "src/f.test.ts": 'import "./f";\n' });
    roots.push(root);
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
    expect([(await check(root)).ok, await report(root, { maxTests: 1 })]).toEqual([
      true,
      expect.stringContaining("none of the 1 nearest of 2 test files noticed"),
    ]);
  });

  it("says so on a clean tree, still judging the exemptions", async () => {
    const root = worktreeFixture({ "src/guard.ts": GUARD });
    roots.push(root);
    expect(await report(root)).toBe("  ok no changed source to alter");
    expect((await check(root, { exempt: [{ file: "src/none.ts", code: "x", reason: "r" }] })).ok).toBe(false);
  });

  function committedGuard(test: string): string {
    const root = changedRepo({ "src/guard.test.ts": test });
    gitIn(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    gitIn(root, ["add", "-A"]);
    gitIn(root, ["commit", "-qm", "guard"]);
    return root;
  }

  it("judges the commits not yet pushed on a clean checkout under `since: pushed`, where the default finds nothing to alter", async () => {
    const untested = committedGuard(guardTest(1, "ok"));
    expect([worktreeChanges(untested), await report(untested)]).toEqual([[], "  ok no changed source to alter"]);
    expect(await report(untested, { since: "pushed" })).toContain("FAIL src/guard.ts:2: no test fails with `n < 0` forced to false");
    expect(await report(committedGuard(FULL_TEST), { since: "pushed" })).toBe("  ok 3 alterations of 1 changed file noticed by a test");
  });

  it("judges since a commit named in `since`, and refuses one that names none", async () => {
    const root = committedGuard(FULL_TEST);
    expect([await report(root, { since: "HEAD^" }), await report(root, { since: "gone" })]).toEqual([
      "  ok 3 alterations of 1 changed file noticed by a test",
      "FAIL: the change cannot be read, because `gone` in `since` names no commit",
    ]);
  });

  it("reports a stale exemption beside a `since` that names no commit", async () => {
    const exempt = [{ file: "src/none.ts", code: "x", reason: "r" }];
    const { findings } = await check(committedGuard(FULL_TEST), { since: "gone", exempt });
    expect(findings.map(({ message }) => message)).toEqual([
      "a red-proof exemption quotes `x`, which the file does not hold — delete the entry",
      "the change cannot be read, because `gone` in `since` names no commit",
    ]);
  });

  it("fails under `since: pushed` with nothing pushed and no release tag, rather than pass unjudged", async () => {
    const root = changedRepo({ "src/guard.test.ts": FULL_TEST });
    expect((await report(root, { since: "pushed" })).split("\n")).toEqual([
      "FAIL: there is no commit to read the change against: `origin/main` is missing or already holds `HEAD`, and no release tag comes before it",
      "    fetch `main` with its full history and tags, or name a commit in `since`",
    ]);
  });

  it("refuses sources that match nothing, a source that does not exist, a broken import map and a root outside git", async () => {
    const root = changedRepo({});
    const broken = changedRepo({ "tsconfig.json": "{" });
    const plain = gateFixtureRoot({ "src/a.ts": "" });
    roots.push(plain);
    expect([
      await report(root, { sources: ["none"] }),
      (await check(root, { sources: ["src", "none"] })).ok,
      (await check(broken)).findings[0]?.file,
      await report(plain),
    ]).toEqual([
      "FAIL: `sources` matched no module — refusing to report a green red-proof gate that scanned nothing",
      false,
      "tsconfig.json",
      "FAIL: the change cannot be read, because the root is in no git work tree with a commit",
    ]);
  });
});

describe("checkRedProof() run again on one tree", () => {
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

  it("tries nothing a test already noticed, also once the change is committed, and says so", async () => {
    const root = changedRepo({ "src/guard.test.ts": FULL_TEST });
    gitIn(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    const first = await report(root);
    const lines: string[] = [];
    const again = await report(root, { onProgress: (line) => void lines.push(line) });
    gitIn(root, ["add", "-A"]);
    gitIn(root, ["commit", "-qm", "guard"]);
    const reused = `  ok ${ALL}, 3 of them in an earlier run of this tree`;
    expect([first, again, await report(root, { since: "pushed" })]).toEqual([`  ok ${ALL}`, reused, reused]);
    expect(lines).toEqual(["3 alterations of 3 noticed in an earlier run of this tree"]);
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
      "1 alteration of 1 changed file noticed by a test, 1 of them in an earlier run of this tree",
    ]);
  });

  it("on an interrupt says what is left and ends by the signal, and the next run tries only that", async () => {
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
    expect(await report(root)).toBe(`  ok ${ALL}, 1 of them in an earlier run of this tree`);
    expect(lines().filter((line) => line === "refusedrefused")).toEqual([]);
  }, 30_000);
});

describe("settleAlterations()", () => {
  const judged = (...texts: string[]): JudgedAlteration[] =>
    texts.map((text) => ({ alteration: alterationOf("src/guard.ts", GUARD, "n < 0", text), tests: ["t"], loading: 1, verdict: "unreached" }));
  // Notices the alteration to `true`, and takes `slowMs` over one to `slow`.
  const runner =
    (slowMs: number): TestRunner =>
    async (tests, alteration) => {
      if (alteration?.text === "slow") await new Promise((settle) => setTimeout(settle, slowMs));
      return { timedOut: false, ms: 1, outcomes: new Map(tests.map((test) => [test, alteration?.text === "true" ? "failed" : "passed"])) };
    };
  const never = new AbortController().signal;

  it("names each alteration no test notices as it is found, and counts what is tried while it runs", async () => {
    const lines: string[] = [];
    const checkpoint = await openCheckpoint(changedRepo({}));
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
    const root = changedRepo({});
    const record = worktreeGitPath(root, "forge-red-proof.json") ?? "";
    const script = `import { settleAlterations } from ${JSON.stringify(join(import.meta.dir, "check.ts"))};
import { openCheckpoint } from ${JSON.stringify(join(import.meta.dir, "checkpoint.ts"))};
const run = async (tests, alteration) => {
  if (alteration?.text === "slow") await new Promise((settle) => setTimeout(settle, 15_000));
  return { timedOut: false, ms: 1, outcomes: new Map(tests.map((test) => [test, alteration ? "failed" : "passed"])) };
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
    const root = changedRepo({});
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
    const root = changedRepo({});
    const failing: TestRunner = (tests, alteration, deadlineMs) =>
      alteration?.text === "false" ? Promise.reject(new Error("no")) : runner(0)(tests, alteration, deadlineMs);
    const options = { workers: 1, signal: never, checkpoint: await openCheckpoint(root) };
    await expect(settleAlterations(failing, judged("true", "false"), options)).rejects.toThrow("no");
    const [caught] = judged("true");
    expect(caught && (await openCheckpoint(root)).has(caught)).toBe(true);
  });
});

describe("hasOxcParser()", () => {
  it("tells an installed peer from an absent one", () => {
    expect([hasOxcParser(), hasOxcParser("no-such-peer")]).toEqual([true, false]);
  });
});
