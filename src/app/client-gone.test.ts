import { describe, expect, it } from "bun:test";

import { post } from "@remix-run/fetch-router/routes";

import { lostFormRequest } from "../form/lost-body.fixture";
import { parseFormData } from "../form/parse-form-data";
import { createWebhookSigning } from "../security/webhook";
import { createFakeExecutionContext, createTestContext } from "../testing/context";
import { captureLogs } from "../testing/logs";
import { mapHandler } from "../testing/route";
import { v } from "../validation/validation";
import { isClientGone } from "./client-gone";
import { Forge } from "./forge-app";
import { createHandlerFactory } from "./handler-factory";

const { defineAction, definePage } = createHandlerFactory();
const testRoute = post("/test");
const URL_TEST = "http://localhost/test";

describe("isClientGone", () => {
  it("answers true for any error once the signal is aborted", () => {
    expect(isClientGone(createTestContext(new Request(URL_TEST, { signal: AbortSignal.abort() })), new Error("any"))).toBe(true);
  });

  it("answers true for a form body that stopped arriving, though the signal is not aborted", async () => {
    const context = createTestContext(lostFormRequest(URL_TEST, false));
    const error = await parseFormData(context).catch((thrown: unknown) => thrown);
    expect([context.request.signal.aborted, isClientGone(context, error)]).toEqual([false, true]);
  });

  it("answers false for a body that is no form and for any other error", async () => {
    const context = createTestContext(new Request(URL_TEST, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    const error = await parseFormData(context).catch((thrown: unknown) => thrown);
    expect([isClientGone(context, error), isClientGone(context, new Error("any")), isClientGone(context, undefined)]).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe("a webhook sender that leaves while its body is read", () => {
  it("is answered 499 with no record, though the signal is not aborted", async () => {
    const { logger, records } = captureLogs();
    const signing = createWebhookSigning({ secrets: [`whsec_${btoa("0123456789abcdef0123456789abcdef")}`] });
    const app = new Forge(logger);
    mapHandler(app, "POST", "/test", async (c) => Response.json(await signing.verify(c.request)));
    const lost = lostFormRequest(URL_TEST, false);
    for (const [name, value] of Object.entries(await signing.sign({ id: "msg_1", body: "" }))) lost.headers.set(name, value);

    const res = await app.fetch(lost, {}, createFakeExecutionContext());

    expect([res.status, records]).toEqual([499, []]);
  });
});

describe("a client that leaves while its form is read", () => {
  const hooks = { onError: () => new Response("app error") };
  const schema = v.object({ name: v.string() });
  const cases = [
    ["defineAction", defineAction(testRoute, { ...hooks, schema, handle: () => new Response("ok") })],
    ["definePage", definePage(testRoute, { ...hooks, schema, action: () => new Response("ok"), view: () => new Response("ok") })],
  ] as const;
  for (const [name, handler] of cases) {
    it.each([true, false])(`answers 499 from ${name} with no record and no onError call, signal aborted: %s`, async (abortsSignal) => {
      const { logger, records } = captureLogs();
      const app = new Forge(logger);
      mapHandler(app, "POST", "/test", handler);
      const res = await app.fetch(lostFormRequest(URL_TEST, abortsSignal), {}, createFakeExecutionContext());
      expect([res.status, res.body, records]).toEqual([499, null, []]);
    });
  }
});
