import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfigModule } from "./config-module";

const repoRoot = mkdtempSync(join(tmpdir(), "forge-config-module-"));

function write(name: string, source: string): string {
  writeFileSync(join(repoRoot, name), source, "utf-8");
  return name;
}

afterAll(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

const REQUEST = { root: repoRoot, explicit: false, what: "step table" };

describe("loadConfigModule()", () => {
  it("returns the default export of a module at a relative path", async () => {
    const path = write("present.ts", "export default [{ label: 'typecheck' }];");

    expect((await loadConfigModule({ ...REQUEST, path }))?.value).toEqual([{ label: "typecheck" }]);
  });

  it("returns the default export alone, never the module's named exports", async () => {
    const path = write("named.ts", "export const GATE_INPUTS = ['src/**']; export default [];");

    expect(await loadConfigModule({ ...REQUEST, path })).toEqual({ value: [] });
  });

  it("accepts an absolute path as readily as a relative one", async () => {
    write("absolute.ts", "export default 'reached';");

    expect((await loadConfigModule({ ...REQUEST, path: join(repoRoot, "absolute.ts") }))?.value).toBe("reached");
  });

  it("reads a module edited after an earlier load in the same process as it is on disk now", async () => {
    const path = write("edited.ts", "export default 'v1';");
    await loadConfigModule({ ...REQUEST, path });
    write("edited.ts", "export default 'v2';");

    expect((await loadConfigModule({ ...REQUEST, path }))?.value).toBe("v2");
  });

  it("returns undefined for an absent default path, so an optional config stays optional", async () => {
    expect(await loadConfigModule({ ...REQUEST, path: "forge-no-such-config.ts" })).toBeUndefined();
  });

  it("refuses an absent path the caller named, so a typo in --config is never a silent fallback", async () => {
    const request = { ...REQUEST, path: "forge-no-such-config.ts", explicit: true };

    expect(loadConfigModule(request)).rejects.toThrow("No step table at `forge-no-such-config.ts` — --config names a module that does not exist.");
  });

  it("names the caller's option, not --config, when the option it passed names an absent module", async () => {
    const request = { ...REQUEST, path: "forge-no-such-config.ts", explicit: true, option: "`hostConfig`" };

    expect(loadConfigModule(request)).rejects.toThrow(
      "No step table at `forge-no-such-config.ts` — `hostConfig` names a module that does not exist.",
    );
  });

  it("refuses a module that exports everything but a default", async () => {
    const path = write("named-only.ts", "export const STEPS = [];");

    expect(loadConfigModule({ ...REQUEST, path })).rejects.toThrow(
      "`named-only.ts` has no default export — a step table module must `export default` the value it holds.",
    );
  });

  it("names what was being loaded in its errors, so one message serves every bin", async () => {
    const request = { ...REQUEST, path: "forge-no-such-config.ts", explicit: true, what: "release config" };

    expect(loadConfigModule(request)).rejects.toThrow("No release config at");
  });

  it("lets a module's own throw surface rather than reporting it as a missing default", async () => {
    const path = write("throws.ts", "throw new Error('config module is broken');");

    expect(loadConfigModule({ ...REQUEST, path })).rejects.toThrow("config module is broken");
  });
});
