import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeFileAtomic } from "./write-atomic";

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "forge-write-atomic-"));
  roots.push(dir);
  return dir;
}

const modeOf = (path: string) => statSync(path).mode & 0o777;

describe("writeFileAtomic", () => {
  it("writes an owner-only file under owner-only, sweeping a temp file a gone process left and leaving no temp of its own", () => {
    const dir = folder();
    const path = join(dir, "generated.json");
    writeFileSync(join(dir, ".generated.json.forge-999999999.tmp"), "left by a crashed write");
    writeFileAtomic(path, "{}\n", "owner-only");
    expect([readFileSync(path, "utf-8"), modeOf(path), readdirSync(dir)]).toEqual(["{}\n", 0o600, ["generated.json"]]);
  });

  it("spares the temp file of a writer that is still running", () => {
    const dir = folder();
    const path = join(dir, "generated.json");
    const live = ".generated.json.forge-1.tmp";
    writeFileSync(join(dir, live), "a concurrent write in progress");
    writeFileAtomic(path, "{}\n", "owner-only");
    expect([readdirSync(dir).sort(), readFileSync(join(dir, live), "utf-8")]).toEqual([
      [live, "generated.json"].sort(),
      "a concurrent write in progress",
    ]);
  });

  it("keeps the replaced file's mode under preserve, and sweeps nothing", () => {
    const dir = folder();
    const path = join(dir, "wrangler.jsonc");
    writeFileSync(path, "{}\n");
    chmodSync(path, 0o640);
    writeFileSync(join(dir, ".wrangler.jsonc.forge-999999999.tmp"), "not this policy's to sweep");
    writeFileAtomic(path, '{ "name": "app" }\n', "preserve");
    expect([readFileSync(path, "utf-8"), modeOf(path), readdirSync(dir).sort()]).toEqual([
      '{ "name": "app" }\n',
      0o640,
      [".wrangler.jsonc.forge-999999999.tmp", "wrangler.jsonc"],
    ]);
  });
});
