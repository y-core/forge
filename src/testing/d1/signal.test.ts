import { afterEach, describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { join } from "node:path";
import process from "node:process";

import { disposeOnSignal, signalExitStatus } from "./signal";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

describe("signalExitStatus", () => {
  it("answers 128 plus each interrupting signal's own number", () => {
    expect(SIGNALS.map(signalExitStatus)).toEqual([130, 143, 129]);
  });
});

describe("disposeOnSignal()", () => {
  const owed: (() => Promise<void>)[] = [];
  const listeners = (): number[] => SIGNALS.map((signal) => process.listenerCount(signal));

  afterEach(async () => {
    for (const dispose of owed.splice(0)) await dispose();
  });

  it("handles each signal once for any number of handles, and stops when the last one is disposed", async () => {
    const before = listeners();
    const [first, second] = [disposeOnSignal(async () => {}), disposeOnSignal(async () => {})];
    owed.push(first, second);
    const both = listeners();
    await first();
    const one = listeners();
    await second();
    expect([both, one, listeners()]).toEqual([before.map((count) => count + 1), before.map((count) => count + 1), before]);
  });

  it("stops handling signals after a disposal that failed, and passes the failure on", async () => {
    const before = listeners();
    const dispose = disposeOnSignal(() => Promise.reject(new Error("still busy")));
    await expect(dispose()).rejects.toThrow("still busy");
    expect(listeners()).toEqual(before);
  });

  it("disposes once, however often it is called", async () => {
    let disposed = 0;
    const dispose = disposeOnSignal(async () => {
      disposed += 1;
    });
    await Promise.all([dispose(), dispose()]);
    await dispose();
    expect(disposed).toBe(1);
  });

  const interrupted = async (dispose: string, signals: readonly (typeof SIGNALS)[number][]) => {
    const script = `import { disposeOnSignal } from ${JSON.stringify(join(import.meta.dir, "signal.ts"))};
disposeOnSignal(async () => { ${dispose} });
setTimeout(() => console.log("went on"), 3_000);
console.log("ready");
`;
    const child = spawn(process.execPath, ["-e", script]);
    const waiting = [...signals];
    let output = "";
    child.stdout.on("data", (chunk: unknown) => {
      output += String(chunk);
      const next = waiting.shift();
      if (next !== undefined) child.kill(next);
    });
    await new Promise((settle) => child.on("close", settle));
    return { status: child.exitCode, signal: child.signalCode, output };
  };

  it.each(SIGNALS)("on %s disposes what is still open, then exits with that signal's status", async (signal) => {
    expect(await interrupted('await new Promise((settle) => setImmediate(settle)); console.log("disposed");', [signal])).toEqual({
      status: signalExitStatus(signal),
      signal: null,
      output: "ready\ndisposed\n",
    });
  });

  it("lets a second signal end a disposal that hangs", async () => {
    expect(await interrupted('console.log("hanging"); await new Promise(() => {});', ["SIGINT", "SIGINT"])).toEqual({
      status: null,
      signal: "SIGINT",
      output: "ready\nhanging\n",
    });
  });
});
