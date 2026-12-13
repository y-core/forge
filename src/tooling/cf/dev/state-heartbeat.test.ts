import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startStateHeartbeat } from "./state-heartbeat";

const nowMs = Date.now();

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function plantedLock(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-state-heartbeat-"));
  roots.push(root);
  const path = join(root, "test-state.lock");
  writeFileSync(path, "{}");
  utimesSync(path, 1, 1);
  return path;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("startStateHeartbeat", () => {
  it("refreshes the mtime while running, and not after it is stopped", async () => {
    const path = plantedLock();
    const stop = startStateHeartbeat(path, 20);
    await wait(300);
    const refreshed = statSync(path).mtimeMs;
    stop();
    await wait(100);
    utimesSync(path, 1, 1);
    await wait(200);
    expect([refreshed > nowMs - 5_000, statSync(path).mtimeMs]).toEqual([true, 1000]);
  });

  it("refreshes the mtime while the main thread is blocked in spawnSync, as it is while wrangler serves", async () => {
    const path = plantedLock();
    const stop = startStateHeartbeat(path, 20);
    await wait(300);
    utimesSync(path, 1, 1);
    spawnSync("sleep", ["0.5"]);
    const duringBlock = statSync(path).mtimeMs;
    stop();
    expect(duringBlock > nowMs - 5_000).toBe(true);
  });

  it("keeps refreshing through the lock vanishing and reappearing, never recreating it", async () => {
    const path = plantedLock();
    const stop = startStateHeartbeat(path, 20);
    await wait(100);
    rmSync(path);
    await wait(150);
    const vanished = existsSync(path);
    writeFileSync(path, "{}");
    utimesSync(path, 1, 1);
    await wait(300);
    const resumed = statSync(path).mtimeMs;
    stop();
    expect([vanished, resumed > nowMs - 5_000]).toEqual([false, true]);
  });

  it("does not keep the process alive", () => {
    const source = join(import.meta.dir, "state-heartbeat.ts");
    const path = plantedLock();
    const script = [
      `import { startStateHeartbeat } from ${JSON.stringify(source)};`,
      `startStateHeartbeat(${JSON.stringify(path)});`,
      `console.log("ok");`,
    ].join("\n");
    const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf-8", timeout: 10_000 });
    expect([child.status, child.stdout]).toEqual([0, "ok\n"]);
  });
});
