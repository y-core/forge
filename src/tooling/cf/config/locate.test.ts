import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CliError } from "../../cli/errors";
import { findWranglerConfig, locateWranglerConfig } from "./locate";

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function folder(files: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "forge-locate-"));
  roots.push(dir);
  for (const name of files) writeFileSync(join(dir, name), "{}");
  return dir;
}

describe("findWranglerConfig", () => {
  it("takes wrangler.json, then wrangler.jsonc, then wrangler.toml, as wrangler does", () => {
    expect(findWranglerConfig(folder(["wrangler.jsonc", "wrangler.json", "wrangler.toml"]), undefined)).toBe("wrangler.json");
    expect(findWranglerConfig(folder(["wrangler.toml", "wrangler.jsonc"]), undefined)).toBe("wrangler.jsonc");
    expect(findWranglerConfig(folder(["wrangler.toml"]), undefined)).toBe("wrangler.toml");
  });

  it("returns a named config as given, and null when none is there", () => {
    expect(findWranglerConfig(folder(["wrangler.json"]), "config/prod.jsonc")).toBe("config/prod.jsonc");
    expect(findWranglerConfig(folder([]), undefined)).toBeNull();
  });
});

describe("locateWranglerConfig", () => {
  it("refuses a folder with no wrangler config, naming the flag that names one", () => {
    expect(() => locateWranglerConfig(folder([]), undefined, "--wrangler")).toThrow(
      new CliError(
        "invalid-args",
        "No `wrangler.json` or `wrangler.jsonc` here; run it from the Worker's directory, or name the config with --wrangler.",
      ),
    );
  });

  it("refuses a TOML config, which forge does not read", () => {
    expect(() => locateWranglerConfig(folder(["wrangler.toml"]), undefined)).toThrow(
      "`wrangler.toml` is a TOML config, which forge does not read; convert it to `wrangler.jsonc`.",
    );
  });
});
