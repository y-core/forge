import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";

import type { D1Database } from "../../storage/db/types";
import { openInHome } from "./home";

const own = process.env.TMPDIR;
const binding = {} as D1Database;
let temp: string;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "forge-d1-home-"));
  process.env.TMPDIR = temp;
});

afterEach(() => {
  if (own === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = own;
  rmSync(temp, { recursive: true, force: true });
});

describe("openInHome()", () => {
  it("opens over a config and a state folder in a home of its own", async () => {
    let opened: { config: string; sameHome: boolean; home: string } | undefined;
    const platform = await openInHome("the config", async (configPath, persistPath) => {
      opened = { config: readFileSync(configPath, "utf-8"), sameHome: dirname(configPath) === dirname(persistPath), home: dirname(configPath) };
      return { binding, dispose: async () => {} };
    });
    await platform.dispose();
    expect([opened?.config, opened?.sameHome, dirname(opened?.home ?? ""), platform.binding]).toEqual(["the config", true, temp, binding]);
  });

  it("removes the home once the database in it is disposed, and leaves no exit listener", async () => {
    const before = process.listenerCount("exit");
    let homeAtDisposal = false;
    const { dispose } = await openInHome("", async (configPath) => ({
      binding,
      dispose: async () => {
        homeAtDisposal = existsSync(configPath);
      },
    }));
    const during = [readdirSync(temp).length, process.listenerCount("exit")];
    await dispose();
    expect([during, homeAtDisposal, readdirSync(temp), process.listenerCount("exit")]).toEqual([[1, before + 1], true, [], before]);
  });

  it("removes the home and passes the failure on when the database does not open", async () => {
    const before = process.listenerCount("exit");
    await expect(openInHome("", () => Promise.reject(new Error("no runtime")))).rejects.toThrow("no runtime");
    expect([readdirSync(temp), process.listenerCount("exit")]).toEqual([[], before]);
  });

  it("removes the home when the process exits with the database still open", () => {
    const script = `import { openInHome } from ${JSON.stringify(join(import.meta.dir, "home.ts"))};
import { readdirSync } from "node:fs";
await openInHome("", async () => ({ binding: {}, dispose: async () => {} }));
console.log(readdirSync(process.env.TMPDIR).length);
process.exit(130);
`;
    const { status, stdout } = spawnSync(process.execPath, ["-e", script], { env: { ...process.env, TMPDIR: temp }, encoding: "utf-8" });
    expect([status, stdout, readdirSync(temp)]).toEqual([130, "1\n", []]);
  });
});
