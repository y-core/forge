import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { mapHandler } from "../../testing/route";
import { readHxCurrentUrl, readHxSource, readHxTarget, isBoosted, isPartial, readHxRequest } from "./htmx-headers";
import { isHxRequest } from "./hx-request";

describe("readHxRequest", () => {
  it("populates every field from request headers", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => Response.json(readHxRequest(c)));
    const res = await app.request("/", {
      headers: {
        "HX-Request": "true",
        "HX-Boosted": "true",
        "HX-Source": "button#my-btn",
        "HX-Target": "div#result",
        "HX-Request-Type": "partial",
        "HX-Current-URL": "https://example.com/page",
      },
    });
    const data = await res.json();
    expect(data).toEqual({
      enabled: true,
      boosted: true,
      source: "button#my-btn",
      target: "div#result",
      requestType: "partial",
      currentUrl: "https://example.com/page",
    });
  });

  it("defaults fields to false/empty string when headers absent", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => Response.json(readHxRequest(c)));
    const res = await app.request("/");
    const data = await res.json();
    expect(data).toEqual({ enabled: false, boosted: false, source: "", target: "", requestType: "", currentUrl: "" });
  });

  it("carries no triggerName field and ignores the htmx 2 trigger headers", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => Response.json(readHxRequest(c)));
    const res = await app.request("/", { headers: { "HX-Trigger": "my-btn", "HX-Trigger-Name": "submit-btn" } });
    const data = await res.json();
    expect(data).not.toHaveProperty("triggerName");
    expect(data).not.toHaveProperty("trigger");
    expect(data.source).toBe("");
  });

  const requestTypeCases: Array<{ header?: string; expected: string }> = [
    { header: "partial", expected: "partial" },
    { header: "full", expected: "full" },
    { expected: "" },
    { header: "PARTIAL", expected: "" },
    { header: "Full", expected: "" },
    { header: "x", expected: "" },
    { header: "", expected: "" },
  ];

  for (const { header, expected } of requestTypeCases) {
    it(`requestType is ${JSON.stringify(expected)} for HX-Request-Type ${header === undefined ? "absent" : JSON.stringify(header)}`, async () => {
      const app = new Forge();
      mapHandler(app, "GET", "/", (c) => Response.json(readHxRequest(c)));
      const headers: Record<string, string> = { "HX-Request": "true" };
      if (header !== undefined) headers["HX-Request-Type"] = header;
      const res = await app.request("/", { headers });
      expect((await res.json()).requestType).toBe(expected);
    });
  }
});

describe("isPartial", () => {
  const cases: Array<{ name: string; headers: Record<string, string>; expected: boolean }> = [
    { name: "htmx + partial → true", headers: { "HX-Request": "true", "HX-Request-Type": "partial" }, expected: true },
    {
      name: "boosted navigation (full) → false",
      headers: { "HX-Request": "true", "HX-Boosted": "true", "HX-Request-Type": "full" },
      expected: false,
    },
    {
      name: "history restore (full, no HX-Boosted) → false",
      headers: { "HX-Request": "true", "HX-History-Restore-Request": "true", "HX-Request-Type": "full" },
      expected: false,
    },
    { name: "htmx with no request type → false", headers: { "HX-Request": "true" }, expected: false },
    { name: "partial without HX-Request → false", headers: { "HX-Request-Type": "partial" }, expected: false },
    { name: "no htmx → false", headers: {}, expected: false },
  ];

  for (const { name, headers, expected } of cases) {
    it(name, async () => {
      const app = new Forge();
      mapHandler(app, "GET", "/", (c) => Response.json({ partial: isPartial(c) }));
      const res = await app.request("/", { headers });
      const data = await res.json();
      expect(data.partial).toBe(expected);
    });
  }
});

describe("isPartial Vary", () => {
  const cases: Array<{ name: string; headers: Record<string, string>; body: string }> = [
    { name: "a fragment request", headers: { "HX-Request": "true", "HX-Request-Type": "partial" }, body: "fragment" },
    { name: "a plain page request", headers: {}, body: "page" },
    { name: "a history restore", headers: { "HX-Request": "true", "HX-Request-Type": "full" }, body: "page" },
  ];

  for (const { name, headers, body } of cases) {
    it(`varies ${name} on HX-Request and HX-Request-Type`, async () => {
      const app = new Forge();
      mapHandler(app, "GET", "/", (c) => new Response(isPartial(c) ? "fragment" : "page"));
      const res = await app.request("/", { headers });
      expect({ body: await res.text(), vary: res.headers.get("vary") }).toEqual({ body, vary: "hx-request, hx-request-type" });
    });
  }

  it("names each htmx header once however often the predicates are asked", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => new Response(String([isPartial(c), isPartial(c), isHxRequest(c)])));
    const res = await app.request("/", { headers: { "HX-Request": "true", "HX-Request-Type": "partial" } });
    expect(res.headers.get("vary")).toBe("hx-request, hx-request-type");
  });
});

describe("htmx accessor Vary", () => {
  const accessors: Array<{ name: string; read: (c: Parameters<typeof isBoosted>[0]) => unknown; vary: string }> = [
    { name: "isBoosted", read: isBoosted, vary: "hx-boosted" },
    { name: "readHxSource", read: readHxSource, vary: "hx-source" },
    { name: "readHxTarget", read: readHxTarget, vary: "hx-target" },
    { name: "readHxCurrentUrl", read: readHxCurrentUrl, vary: "hx-current-url" },
  ];

  for (const { name, read, vary } of accessors) {
    it(`${name} varies the response on the header it read`, async () => {
      const app = new Forge();
      mapHandler(app, "GET", "/", (c) => Response.json(read(c)));
      const res = await app.request("/", { headers: { "HX-Request": "true", "HX-Boosted": "true" } });
      expect(res.headers.get("vary")).toBe(vary);
    });
  }

  const plainRequestCases: Array<{ name: string; read: (c: Parameters<typeof isBoosted>[0]) => unknown; vary: string }> = [
    { name: "isBoosted", read: isBoosted, vary: "hx-boosted" },
    { name: "readHxSource", read: readHxSource, vary: "hx-source" },
    { name: "readHxTarget", read: readHxTarget, vary: "hx-target" },
    { name: "readHxCurrentUrl", read: readHxCurrentUrl, vary: "hx-current-url" },
    { name: "readHxRequest", read: readHxRequest, vary: "hx-request, hx-boosted, hx-source, hx-target, hx-request-type, hx-current-url" },
  ];

  for (const { name, read, vary } of plainRequestCases) {
    it(`${name} varies a plain page request too, which carries no htmx header`, async () => {
      const app = new Forge();
      mapHandler(app, "GET", "/", (c) => Response.json(read(c)));
      const res = await app.request("/");
      expect(res.headers.get("vary")).toBe(vary);
    });
  }

  it("readHxRequest varies the response on all six htmx headers it reads", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => Response.json(readHxRequest(c)));
    const res = await app.request("/", { headers: { "HX-Request": "true", "HX-Request-Type": "partial" } });
    expect(res.headers.get("vary")).toBe("hx-request, hx-boosted, hx-source, hx-target, hx-request-type, hx-current-url");
  });

  it("names each header once when isHxRequest, isPartial and readHxRequest are all asked", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => Response.json([isHxRequest(c), isPartial(c), readHxRequest(c), readHxCurrentUrl(c)]));
    const res = await app.request("/", { headers: { "HX-Request": "true" } });
    const tokens = (res.headers.get("vary") ?? "").split(", ");
    expect(tokens).toEqual(["hx-request", "hx-request-type", "hx-boosted", "hx-source", "hx-target", "hx-current-url"]);
  });
});

describe("convenience readers", () => {
  it("isBoosted returns true for HX-Boosted: true", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => Response.json({ v: isBoosted(c) }));
    const res = await app.request("/", { headers: { "HX-Boosted": "true" } });
    expect((await res.json()).v).toBe(true);
  });

  it("readHxSource returns the issuing element's tag#id", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => Response.json({ v: readHxSource(c) }));
    const res = await app.request("/", { headers: { "HX-Source": "button#my-btn" } });
    expect((await res.json()).v).toBe("button#my-btn");
  });

  it("readHxSource returns an empty string when HX-Source is absent", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => Response.json({ v: readHxSource(c) }));
    const res = await app.request("/", { headers: { "HX-Trigger": "my-btn" } });
    expect((await res.json()).v).toBe("");
  });

  it("readHxTarget returns the target's tag#id", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => Response.json({ v: readHxTarget(c) }));
    const res = await app.request("/", { headers: { "HX-Target": "div#result" } });
    expect((await res.json()).v).toBe("div#result");
  });

  it("readHxCurrentUrl returns current URL", async () => {
    const app = new Forge();
    mapHandler(app, "GET", "/", (c) => Response.json({ v: readHxCurrentUrl(c) }));
    const res = await app.request("/", { headers: { "HX-Current-URL": "https://example.com" } });
    expect((await res.json()).v).toBe("https://example.com");
  });
});
