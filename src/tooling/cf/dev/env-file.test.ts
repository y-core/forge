import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { mergeEnvironment, parseEnvFile } from "./env-file";

describe("parseEnvFile()", () => {
  it.each([
    { form: "an `=` assignment", text: "KEY=v", value: "v" },
    { form: "an exported assignment", text: "export KEY=v", value: "v" },
    { form: "dotenv's colon form", text: "KEY: v", value: "v" },
    { form: "a single-quoted value", text: "KEY='v # kept'", value: "v # kept" },
    { form: "a double-quoted value", text: 'KEY="v"', value: "v" },
    { form: "a backtick-quoted value", text: "KEY=`v`", value: "v" },
    { form: "a trailing comment", text: "KEY=v # note", value: "v" },
    { form: "a colon form with a trailing comment", text: "KEY: `a,b` # note", value: "a,b" },
  ])("reads $form", ({ text, value }) => {
    expect(parseEnvFile(text)).toEqual([{ key: "KEY", value, line: 1 }]);
  });

  it("ignores a commented-out assignment and numbers each line as written", () => {
    expect(parseEnvFile("# KEY=dev\n\nA=1\r\nB: 2\n")).toEqual([
      { key: "A", value: "1", line: 3 },
      { key: "B", value: "2", line: 4 },
    ]);
  });

  it("expands `\\n` in a double-quoted value only", () => {
    expect(parseEnvFile("A=\"x\\ny\"\nB='x\\ny'").map((entry) => entry.value)).toEqual(["x\ny", "x\\ny"]);
  });
});

describe("mergeEnvironment()", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function project(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), "forge-env-file-test-"));
    roots.push(root);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    return root;
  }

  it("layers .env, .env.local, .env.<env> and .env.<env>.local in that order, under the shell", () => {
    const root = project({
      ".env": "A=env\nB=env\nC=env\nD=env\nE=env\n",
      ".env.local": "B=local\nC=local\nD=local\nE=local\n",
      ".env.staging": "C=staging\nD=staging\nE=staging\n",
      ".env.staging.local": "D=staging-local\nE=staging-local\n",
    });
    expect(mergeEnvironment(root, "staging", { E: "shell", F: undefined })).toEqual({
      A: "env",
      B: "local",
      C: "staging",
      D: "staging-local",
      E: "shell",
    });
  });

  it("reads no environment's own files without --env", () => {
    const root = project({ ".env.staging": "CLOUDFLARE_ENV: staging\n" });
    expect(mergeEnvironment(root, undefined, {})).toEqual({});
  });
});
