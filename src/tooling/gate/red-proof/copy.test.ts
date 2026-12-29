import { afterAll, describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { worktreeFixture } from "../../cli/worktree.fixture";
import { gateFixtureRoot } from "../checks/gate.fixture";
import { createRedProofCommand, proveOnCopy } from "./copy";
import { GUARD, guardTest } from "./red-proof.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const kept = (root: string): string => {
  roots.push(root);
  return root;
};

const root = kept(
  worktreeFixture({
    ".gitignore": "node_modules\nsecret\n",
    "src/guard.ts": GUARD,
    "src/guard.test.ts": guardTest(-1, "refused"),
    "src/loose.test.ts": guardTest(1, "ok"),
  }),
);
mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
writeFileSync(join(root, "node_modules/.bin/tool"), "#!/bin/sh\necho linked tool\n", { encoding: "utf-8", mode: 0o755 });
writeFileSync(join(root, "secret"), "x");
writeFileSync(join(root, "node_modules/dep.js"), "x");
symlinkSync(join(root, "src/guard.ts"), join(root, "src/link.ts"));

const removal = { file: "src/guard.ts", code: 'if (n < 0) return "refused";' };
const scratch = (): string[] => readdirSync(tmpdir()).filter((name) => name.startsWith("forge-red-proof-") && name.includes(`-${process.pid}-`));

describe("proveOnCopy()", () => {
  it("is caught where the command fails without the code, and leaves the checkout and the temp folder as they were", async () => {
    const { verdict, output } = await proveOnCopy(root, removal, ["bun", "test", "src/guard.test.ts"]);
    expect([verdict, output.includes("(fail) answers"), readFileSync(join(root, removal.file), "utf-8"), scratch()]).toEqual([
      "caught",
      true,
      GUARD,
      [],
    ]);
  });

  it("survives where the command still passes, and is broken where it failed with nothing removed", async () => {
    const run = async (...argv: [string, ...string[]]): Promise<string> => (await proveOnCopy(root, removal, argv)).verdict;
    expect([await run("bun", "test", "src/loose.test.ts"), await run("false"), scratch()]).toEqual(["survived", "broken", []]);
  });

  it("takes an absolute path inside the root", async () => {
    const asked = { ...removal, file: join(root, removal.file) };
    expect((await proveOnCopy(root, asked, ["grep", "-q", "refused", removal.file])).verdict).toBe("caught");
  });

  it("copies what git lists, links the modules under a relative root too, and puts their tools on the path", async () => {
    const { output } = await proveOnCopy(relative(process.cwd(), root), removal, ["sh", "-c", 'ls -A; tool; test "$TMPDIR" != "" && ls "$TMPDIR"']);
    expect(output.trim().split("\n")).toEqual([".gitignore", "node_modules", "src", "linked tool"]);
  });

  it("copies a tree that has no modules", async () => {
    const bare = kept(worktreeFixture({ "a.ts": "one;\n" }));
    expect((await proveOnCopy(bare, { file: "a.ts", code: "one;" }, ["grep", "-q", "one", "a.ts"])).verdict).toBe("caught");
  });

  it.each([
    ["code the file does not hold", { file: "src/guard.ts", code: "absent" }, "holds exactly once, and it holds it 0 times"],
    ["code the file holds twice", { file: "src/guard.ts", code: "return" }, "holds exactly once, and it holds it 2 times"],
    ["no code", { file: "src/guard.ts", code: "" }, "holds exactly once, and it holds it 0 times"],
    ["a file outside the root", { file: "../x.ts", code: "x" }, "--file ../x.ts lies outside"],
    ["a file that is not there", { file: "src/none.ts", code: "x" }, "--file src/none.ts does not exist"],
    ["a file git ignores", { file: "secret", code: "x" }, "--file secret is not in the copy"],
    ["a file under the linked modules", { file: "node_modules/dep.js", code: "x" }, "--file node_modules/dep.js is not in the copy"],
    ["a link, which could lead back to the checkout", { file: "src/link.ts", code: removal.code }, "--file src/link.ts is a link"],
  ])("refuses %s", async (_name, asked, message) => {
    await expect(proveOnCopy(root, asked, ["true"])).rejects.toThrow(message);
  });

  it("refuses a root that is no git work tree", async () => {
    const plain = kept(gateFixtureRoot({ "a.ts": "one;\n" }));
    await expect(proveOnCopy(plain, { file: "a.ts", code: "one;" }, ["true"])).rejects.toThrow("git ls-files failed");
  });
});

describe("createRedProofCommand()", () => {
  async function ran(argv: string[], code = removal.code): Promise<{ exit: number | undefined; log: string[]; error: string[] }> {
    const [log, error, own]: [string[], string[], unknown[]] = [[], [], [console.log, console.error]];
    let exit: number | undefined;
    console.log = (line: string) => void log.push(line);
    console.error = (line: string) => void error.push(line);
    const quit = (status: number): never => {
      exit = status;
      return undefined as never;
    };
    try {
      const ctx = { io: { exit: quit } } as unknown as Parameters<NonNullable<ReturnType<typeof createRedProofCommand>["run"]>>[2];
      await createRedProofCommand(root).run?.(argv, { file: removal.file, remove: code, root: undefined }, ctx);
    } finally {
      [console.log, console.error] = own as [typeof console.log, typeof console.error];
    }
    return { exit, log, error };
  }

  it("shows how the test failed and exits 0 on a proof", async () => {
    const { exit, log, error } = await ran(["bun", "test", "src/guard.test.ts"]);
    expect([exit, log[0]?.includes("(fail) answers"), log[1], error]).toEqual([
      undefined,
      true,
      "✓ red proof: `bun test src/guard.test.ts` passes, and fails without the code — check above that it failed for that reason",
      [],
    ]);
  });

  it("exits 1 and says why there is no proof", async () => {
    const dies = "grep -q refused src/guard.ts || kill -9 $$";
    const [survived, broken, killed] = [await ran(["true"]), await ran(["false"]), await ran(["sh", "-c", dies])];
    expect([killed.exit, killed.error, survived.exit, survived.error, broken.exit, broken.error]).toEqual([
      1,
      [`✗ no proof: \`sh -c ${dies}\` was killed by a signal without the code, which no test did`],
      1,
      ["✗ no proof: `true` still passes without the code — no test in it guards src/guard.ts"],
      1,
      ["✗ no proof: `false` fails with nothing removed — the copy leaves out what git ignores, so generate such a file in the command"],
    ]);
  });

  it("shows the last forty lines", async () => {
    const { log } = await ran(["seq", "50"]);
    expect(log[0]?.split("\n").length).toBe(40);
  });
});

describe("forge red-proof, interrupted", () => {
  const BIN = join(import.meta.dir, "../../root/bin.ts");

  async function killed(signal: string): Promise<{ temp: string; left: string[]; output: string }> {
    const temp = kept(mkdtempSync(join(tmpdir(), "forge-interrupt-")));
    const args = [
      BIN,
      "red-proof",
      "--root",
      root,
      "--file",
      removal.file,
      "--remove",
      removal.code,
      "--",
      "sh",
      "-c",
      `touch ${join(temp, "started")}; sleep 4`,
    ];
    const child = spawn(process.execPath, args, { env: { ...process.env, TMPDIR: temp } });
    let output = "";
    child.stderr.on("data", (chunk: unknown) => void (output += String(chunk)));
    const closed = new Promise((settle) => child.on("close", settle));
    const limit = Date.now() + 5_000;
    while (!readdirSync(temp).includes("started") && Date.now() < limit) await new Promise((settle) => setTimeout(settle, 20));
    child.kill(signal);
    await closed;
    return { temp, left: readdirSync(temp).filter((name) => name !== "started"), output };
  }

  it("removes the copy on an interrupt", async () => {
    expect((await killed("SIGINT")).left).toEqual([]);
  });

  it("removes on the next run the copy a hard kill left", async () => {
    const { temp, left } = await killed("SIGKILL");
    const again = spawn(process.execPath, [BIN, "red-proof", "--root", root, "--file", removal.file, "--remove", removal.code, "--", "true"], {
      env: { ...process.env, TMPDIR: temp },
    });
    await new Promise((settle) => again.on("close", settle));
    expect([left.length, readdirSync(temp)]).toEqual([1, ["started"]]);
  });
});
