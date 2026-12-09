import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { wardenRoot } from "../paths";
import { printExample, SUBJECTS } from "./show";

describe("SUBJECTS", () => {
  it("names a file the installed warden directory actually carries", () => {
    expect(existsSync(join(wardenRoot, SUBJECTS.zed.file))).toBe(true);
  });
});

describe("printExample()", () => {
  it("writes the payload alone to stdout, with no trailing newline of its own, and the destination caveat to stderr", () => {
    const written: string[] = [];
    const stdout = process.stdout as unknown as { write: (data: string) => boolean };
    const original = stdout.write;
    stdout.write = (data) => {
      written.push(data);
      return true;
    };
    const errors: unknown[] = [];
    const consoleError = console.error;
    console.error = (...args: unknown[]) => errors.push(args);

    try {
      printExample("zed");
    } finally {
      stdout.write = original;
      console.error = consoleError;
    }

    expect(written).toEqual([readFileSync(join(wardenRoot, SUBJECTS.zed.file), "utf-8")]);
    expect(errors.map((args) => (args as unknown[]).join(" ")).join("\n")).toMatch(
      existsSync(SUBJECTS.zed.destination)
        ? /already exists — merge these keys into it by hand\.\nOverwriting it would discard your own settings/
        : /No file at .+ yet — create it with these contents\./,
    );
  });
});
