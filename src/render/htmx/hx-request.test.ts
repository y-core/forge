import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { mapHandler } from "../../testing/route";
import { isHxRequest } from "./hx-request";

describe("isHxRequest predicate", () => {
  it("returns true when HX-Request header is 'true'", async () => {
    const app = new Forge();
    let captured: boolean | undefined;
    mapHandler(app, "GET", "/test", (c) => {
      captured = isHxRequest(c);
      return new Response("ok");
    });
    await app.request("/test", { headers: { "HX-Request": "true" } });
    expect(captured).toBe(true);
  });

  it("returns false when HX-Request header is absent", async () => {
    const app = new Forge();
    let captured: boolean | undefined;
    mapHandler(app, "GET", "/test", (c) => {
      captured = isHxRequest(c);
      return new Response("ok");
    });
    await app.request("/test");
    expect(captured).toBe(false);
  });

  it("returns false when HX-Request is not 'true'", async () => {
    const app = new Forge();
    let captured: boolean | undefined;
    mapHandler(app, "GET", "/test", (c) => {
      captured = isHxRequest(c);
      return new Response("ok");
    });
    await app.request("/test", { headers: { "HX-Request": "false" } });
    expect(captured).toBe(false);
  });
});

describe("isHxRequest Vary", () => {
  it("varies the response on HX-Request for an htmx request and a plain one alike", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/test", (c) => new Response(isHxRequest(c) ? "fragment" : "page"));
    const htmx = await app.request("/test", { headers: { "HX-Request": "true" } });
    const plain = await app.request("/test");
    expect([
      { body: await htmx.text(), vary: htmx.headers.get("vary") },
      { body: await plain.text(), vary: plain.headers.get("vary") },
    ]).toEqual([
      { body: "fragment", vary: "hx-request" },
      { body: "page", vary: "hx-request" },
    ]);
  });

  it("adds no Vary when the handler never asks", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/test", () => new Response("page"));
    const res = await app.request("/test", { headers: { "HX-Request": "true" } });
    expect(res.headers.get("vary")).toBeNull();
  });
});
