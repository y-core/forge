import { describe, expect, it } from "bun:test";

import { signalExitStatus } from "./signal";

describe("signalExitStatus", () => {
  it("answers 128 plus each interrupting signal's own number", () => {
    expect((["SIGINT", "SIGTERM", "SIGHUP"] as const).map(signalExitStatus)).toEqual([130, 143, 129]);
  });
});
