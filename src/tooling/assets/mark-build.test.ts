import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { convertSvgToMark } from "../../render/pdf/build/mark";
import { buildMarks } from "./mark-build";

const repoRoot = resolve(import.meta.dir, "../../..");
const FIXTURE = "tests/fixtures/mark/mark.svg";

describe("what the build step writes", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const scratch = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "forge-marks-"));
    roots.push(dir);
    return dir;
  };

  const expected = `${JSON.stringify(convertSvgToMark(readFileSync(join(repoRoot, FIXTURE), "utf-8")), null, 2)}\n`;

  test("writes the conversion of each configured SVG under the asset root", () => {
    const out = scratch();
    buildMarks([{ from: FIXTURE, to: "marks/letterhead.json" }], repoRoot, out);
    expect(readFileSync(join(out, "marks/letterhead.json"), "utf-8")).toBe(expected);
  });

  test("reads a source outside the root, as every other local read does", () => {
    const brand = scratch();
    copyFileSync(join(repoRoot, FIXTURE), join(brand, "logo.svg"));
    const app = scratch();
    const out = join(app, "public");
    buildMarks([{ from: relative(app, join(brand, "logo.svg")), to: "marks/logo.json" }], app, out);
    expect(readFileSync(join(out, "marks/logo.json"), "utf-8")).toBe(expected);
  });

  test("refuses an output that leaves the asset root, writing nothing", () => {
    const out = join(scratch(), "public");
    expect(() => buildMarks([{ from: FIXTURE, to: "../escaped.json" }], repoRoot, out)).toThrow("escapes the asset root");
    expect(existsSync(join(out, "..", "escaped.json"))).toBe(false);
  });
});
