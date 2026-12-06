import { afterAll, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";

import { CliError } from "../../cli/errors";
import { emptyEnvFile, envFileKeys } from "./env-file";

const dir = mkdtempSync(join(tmpdir(), "forge-env-file-"));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("envFileKeys", () => {
  it("lists each assigned name, skipping comments and blank lines", () => {
    expect(envFileKeys("# note\nA=1\n\nB = two\n")).toEqual(["A", "B"]);
  });

  // Each line shape is one wrangler's bundled dotenv parser assigns a name for (or does not), so the expected names are dotenv's own reading.
  const cases: { name: string; content: string; expected: string[] }[] = [
    { name: "an empty file", content: "", expected: [] },
    { name: "an indented assignment", content: "  INDENTED=1\n", expected: ["INDENTED"] },
    { name: "an empty value", content: "EMPTY=\n", expected: ["EMPTY"] },
    { name: "a quoted value holding `=` and `#`", content: 'QUOTED="a=b # c"\n', expected: ["QUOTED"] },
    { name: "CRLF line endings", content: "A=1\r\nB=2\r\n", expected: ["A", "B"] },
    { name: "a line with no `=`", content: "JUST_A_WORD\nA=1\n", expected: ["A"] },
    { name: "a line that starts with `=`", content: "=orphan\nA=1\n", expected: ["A"] },
    { name: "an indented comment", content: "   # A=1\nB=2\n", expected: ["B"] },
    { name: "an `export`-prefixed assignment", content: "export SECRET_KEY=value\n", expected: ["SECRET_KEY"] },
    { name: "a colon-separated assignment", content: "SECRET_KEY: value\n", expected: ["SECRET_KEY"] },
  ];

  for (const { name, content, expected } of cases) {
    it(`reads ${name}`, () => {
      expect(envFileKeys(content)).toEqual(expected);
    });
  }

  it("keeps no value: the names alone come back", () => {
    expect(JSON.stringify(envFileKeys("TOKEN=super-secret-value\n")).includes("super-secret-value")).toBe(false);
  });
});

describe("emptyEnvFile", () => {
  it("writes an empty `.forge/empty.env` beside the config and returns its absolute path", () => {
    const path = emptyEnvFile(dir);
    expect([path, readFileSync(path, "utf-8")]).toEqual([join(dir, ".forge", "empty.env"), ""]);
  });

  it("creates the file 0600 in a 0700 .forge folder", () => {
    const app = mkdtempSync(join(dir, "fresh-"));
    const path = emptyEnvFile(app);
    expect([statSync(join(app, ".forge")).mode & 0o777, statSync(path).mode & 0o777]).toEqual([0o700, 0o600]);
  });

  it("empties a file that holds content on every call", () => {
    const app = mkdtempSync(join(dir, "filled-"));
    mkdirSync(join(app, ".forge"), { mode: 0o700 });
    writeFileSync(join(app, ".forge", "empty.env"), "TOKEN=left-behind\n");
    expect(readFileSync(emptyEnvFile(app), "utf-8")).toBe("");
  });

  it("returns an absolute path for a relative directory", () => {
    const app = mkdtempSync(join(dir, "relative-"));
    expect(emptyEnvFile(relative(process.cwd(), app))).toBe(join(app, ".forge", "empty.env"));
  });

  it("leaves an existing .forge folder's mode as it found it", () => {
    const app = mkdtempSync(join(dir, "existing-"));
    mkdirSync(join(app, ".forge"));
    chmodSync(join(app, ".forge"), 0o755);
    emptyEnvFile(app);
    expect(statSync(join(app, ".forge")).mode & 0o777).toBe(0o755);
  });

  it("replaces a symlinked empty.env rather than truncating its target", () => {
    const app = mkdtempSync(join(dir, "linked-file-"));
    const victim = join(app, "victim.env");
    writeFileSync(victim, "TOKEN=keep\n");
    mkdirSync(join(app, ".forge"), { mode: 0o700 });
    symlinkSync(victim, join(app, ".forge", "empty.env"));
    const path = emptyEnvFile(app);
    expect([
      readFileSync(victim, "utf-8"),
      lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink(),
      readFileSync(path, "utf-8"),
      statSync(path).mode & 0o777,
    ]).toEqual(["TOKEN=keep\n", false, "", 0o600]);
  });

  it("replaces a dangling empty.env link without creating its target", () => {
    const app = mkdtempSync(join(dir, "dangling-"));
    const target = join(app, "never-created.env");
    mkdirSync(join(app, ".forge"), { mode: 0o700 });
    symlinkSync(target, join(app, ".forge", "empty.env"));
    const path = emptyEnvFile(app);
    expect([existsSync(target), lstatSync(path, { throwIfNoEntry: false })?.isFile(), readFileSync(path, "utf-8")]).toEqual([false, true, ""]);
  });

  it("refuses a symlinked .forge, writing nothing through it", () => {
    const app = mkdtempSync(join(dir, "linked-dir-"));
    const elsewhere = mkdtempSync(join(dir, "elsewhere-"));
    symlinkSync(elsewhere, join(app, ".forge"));
    const error = (() => {
      try {
        return emptyEnvFile(app);
      } catch (caught: unknown) {
        return caught;
      }
    })();
    expect([error instanceof CliError && error.kind, (error as Error).message, readdirSync(elsewhere)]).toEqual([
      "invalid-args",
      `${join(app, ".forge")} is a symbolic link; forge keeps its local files in a real folder, so replace the link with a directory`,
      [],
    ]);
  });

  it("refuses a dangling .forge link without creating its target", () => {
    const app = mkdtempSync(join(dir, "dangling-dir-"));
    const target = join(dir, `never-created-${app.split("/").at(-1)}`);
    symlinkSync(target, join(app, ".forge"));
    const error = (() => {
      try {
        return emptyEnvFile(app);
      } catch (caught: unknown) {
        return caught;
      }
    })();
    expect([error instanceof CliError && error.kind, (error as Error).message, existsSync(target)]).toEqual([
      "invalid-args",
      `${join(app, ".forge")} is a symbolic link; forge keeps its local files in a real folder, so replace the link with a directory`,
      false,
    ]);
  });

  it("is not blocked by a linked .forge/secrets, a folder it never writes through", () => {
    const app = mkdtempSync(join(dir, "linked-secrets-"));
    const elsewhere = mkdtempSync(join(dir, "elsewhere-"));
    mkdirSync(join(app, ".forge"), { mode: 0o700 });
    symlinkSync(elsewhere, join(app, ".forge", "secrets"));
    expect([emptyEnvFile(app), readdirSync(elsewhere)]).toEqual([join(app, ".forge", "empty.env"), []]);
  });
});
