import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { nullLogger } from "../testing/context";
import { captureLogs } from "../testing/logs";
import { createErrorLog } from "./error-log";

let lines: string[] = [];
let printed: ReturnType<typeof spyOn>;

beforeEach(() => {
  lines = [];
  printed = spyOn(console, "log").mockImplementation((line: string) => void lines.push((JSON.parse(line) as { message: string }).message));
});

afterEach(() => {
  printed.mockRestore();
});

const fails = (): never => {
  throw new Error("sink down");
};

describe("createErrorLog", () => {
  it("writes to the logger it resolves and prints nothing itself", async () => {
    const { logger, records } = captureLogs();
    const log = createErrorLog(() => logger);
    log.error("one", { n: 1 });
    await log.flush();
    expect([records.map(({ message, data }) => [message, data]), lines]).toEqual([[["one", { n: 1 }]], []]);
  });

  it("prints every record when no logger resolves", () => {
    const log = createErrorLog(fails);
    log.error("one");
    log.error("two");
    expect(lines).toEqual(["app logger threw", "one", "two"]);
  });

  it("prints the record a throwing logger refused, and never calls that logger again", () => {
    let calls = 0;
    const log = createErrorLog(() => ({
      ...nullLogger,
      error: () => {
        calls += 1;
        fails();
      },
    }));
    log.error("one");
    log.error("two");
    expect([calls, lines]).toEqual([1, ["app logger threw", "one", "two"]]);
  });

  it("resolves a flush the logger rejects", async () => {
    await createErrorLog(() => ({ ...nullLogger, flush: () => Promise.reject(new Error("sink down")) })).flush();
    expect(lines).toEqual(["app logger threw"]);
  });
});
