import { describe, expect, it } from "bun:test";

import { aiHandler, createDeclarativeHandler } from "./declarative";
import type { HandlerContext } from "./types";

const AUTH = { apiToken: "tok", accountId: "acc" };

type AnyEntry = { binding?: string; name?: string; [key: string]: unknown };

function makeCtx(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return { auth: AUTH, scriptName: "worker", prefix: "", dryRun: false, fetch: globalThis.fetch, ...overrides };
}

describe("createDeclarativeHandler() — no remote object", () => {
  const handler = createDeclarativeHandler("ai", "AI", (c) => (c.ai ? [c.ai as AnyEntry] : []), {
    kind: "no-remote-object",
    reason: "an account-level capability",
  });

  it("reports deploy-pushes, since the deploy is what binds it", async () => {
    const res = await handler.reconcile([{ binding: "AI" }], makeCtx());
    expect(res.results[0]?.action).toBe("deploy-pushes");
    expect(res.results[0]?.binding).toBe("AI");
  });

  it("says why nothing was checked", async () => {
    const res = await handler.reconcile([{ binding: "AI" }], makeCtx());
    expect(res.results[0]?.detail).toBe("an account-level capability");
  });

  it("returns empty for empty entries", async () => {
    const res = await handler.reconcile([], makeCtx());
    expect(res.results).toHaveLength(0);
  });
});

describe("the shipped declarative handlers", () => {
  it("gives a binding with no remote object its own reason", async () => {
    const res = await aiHandler.reconcile([{ binding: "AI" }], makeCtx());
    expect(res.results[0]?.action).toBe("deploy-pushes");
    expect(res.results[0]?.detail).toBe("an account-level capability, not a provisioned resource");
  });
});
