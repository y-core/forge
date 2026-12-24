import { describe, expect, it } from "bun:test";

import { createRouter } from "@remix-run/fetch-router";
import type { Middleware } from "@remix-run/fetch-router";
import { form, get, post, Route, route } from "@remix-run/fetch-router/routes";
import type { RequestMethod } from "@remix-run/fetch-router/routes";

import { Forge } from "../app/forge-app";
import { mapHandler } from "../testing/route";
import { createMethodFilter, listRoutePaths } from "./filter";

describe("listRoutePaths", () => {
  const routes = route({ home: get("/"), save: post("/api/save"), importDoc: post("/api/import"), any: new Route("ANY", "/api/any") });

  it("returns POST source paths in declaration order, including ANY routes", () => {
    expect(listRoutePaths(routes, { method: "POST" })).toEqual(["/api/save", "/api/import", "/api/any"]);
  });

  it("returns GET source paths, including ANY routes", () => {
    expect(listRoutePaths(routes, { method: "GET" })).toEqual(["/", "/api/any"]);
  });

  it("returns only declared-ANY source paths for the ANY filter", () => {
    expect(listRoutePaths(routes, { method: "ANY" })).toEqual(["/api/any"]);
  });

  it("excludes a route declared for another concrete method", () => {
    const getOnly = route({ home: get("/"), save: post("/api/save") });
    expect(listRoutePaths(getOnly, { method: "POST" })).toEqual(["/api/save"]);
  });

  it("returns every path when no filter is given", () => {
    expect(listRoutePaths(routes)).toEqual(["/", "/api/save", "/api/import", "/api/any"]);
  });

  it("lists a path two routes share once, so a loop registers its middleware once", async () => {
    const shared = route({ contact: form("/contact"), any: new Route("ANY", "/a"), save: post("/a") });
    expect(listRoutePaths(shared)).toEqual(["/contact", "/a"]);
    expect(listRoutePaths(shared, { method: "POST" })).toEqual(["/contact", "/a"]);

    const app = new Forge();
    let runs = 0;
    for (const path of listRoutePaths(shared)) {
      app.use(path, (_context, next) => {
        runs += 1;
        return next();
      });
    }
    mapHandler(app, "GET", "/contact", () => new Response("ok"));
    await app.request("/contact");
    expect(runs).toBe(1);
  });

  it("recurses into nested route maps", () => {
    const nested = route({ top: get("/top"), api: route({ save: post("/api/save"), importDoc: post("/api/import") }) });
    expect(listRoutePaths(nested, { method: "POST" })).toEqual(["/api/save", "/api/import"]);
    expect(listRoutePaths(nested)).toEqual(["/top", "/api/save", "/api/import"]);
  });

  it("does not throw when a nested branch contributes nothing but the top level still matches", () => {
    const nested = route({ save: post("/api/save"), reads: route({ load: get("/api/load") }) });
    expect(listRoutePaths(nested, { method: "POST" })).toEqual(["/api/save"]);
  });

  it("throws when a method filter matches no route in a non-empty map", () => {
    const readOnly = route({ home: get("/"), load: get("/api/load") });
    expect(() => listRoutePaths(readOnly, { method: "POST" })).toThrow('no route serves method "POST"');
  });

  it("returns an empty array for an empty route map", () => {
    expect(listRoutePaths(route({}))).toEqual([]);
  });

  it("does not throw for a filtered empty route map", () => {
    expect(listRoutePaths(route({}), { method: "POST" })).toEqual([]);
  });
});

describe("createMethodFilter", () => {
  const deny: Middleware = () => new Response("denied", { status: 403 });

  function bothMethodsApp(): Forge {
    const app = new Forge();
    mapHandler(app, "GET", "/api/thing", () => new Response("get"));
    mapHandler(app, "POST", "/api/thing", () => new Response("post"));
    mapHandler(app, "DELETE", "/api/thing", () => new Response("delete"));
    return app;
  }

  it("leaves the GET untouched and applies the guard to the POST on a path serving both", async () => {
    const app = bothMethodsApp();
    app.use("/api/thing", createMethodFilter("POST", deny));

    const read = await app.request("/api/thing");
    expect([read.status, await read.text()]).toEqual([200, "get"]);

    expect((await app.request("/api/thing", { method: "POST" })).status).toBe(403);
  });

  it("bare app.use catches both — the imprecision createMethodFilter exists to close", async () => {
    const app = bothMethodsApp();
    app.use("/api/thing", deny);

    expect((await app.request("/api/thing")).status).toBe(403);
    expect((await app.request("/api/thing", { method: "POST" })).status).toBe(403);
  });

  it("an array of methods matches any member and no others", async () => {
    const app = bothMethodsApp();
    app.use("/api/thing", createMethodFilter(["POST", "DELETE"], deny));

    expect((await app.request("/api/thing", { method: "POST" })).status).toBe(403);
    expect((await app.request("/api/thing", { method: "DELETE" })).status).toBe(403);
    expect((await app.request("/api/thing")).status).toBe(200);
  });

  it("applies the guard for a method named in lower case, which a caller outside the types can pass", async () => {
    const app = bothMethodsApp();
    app.use("/api/thing", createMethodFilter("post" as RequestMethod, deny));

    expect((await app.request("/api/thing", { method: "POST" })).status).toBe(403);
    expect((await app.request("/api/thing")).status).toBe(200);
  });

  it("passes the request through untouched when the method does not match", async () => {
    const app = bothMethodsApp();
    let ran = 0;
    app.use(
      "/api/thing",
      createMethodFilter("POST", (_context, next) => {
        ran++;
        return next();
      }),
    );

    const read = await app.request("/api/thing");
    expect([read.status, await read.text(), ran]).toEqual([200, "get", 0]);

    await app.request("/api/thing", { method: "POST" });
    expect(ran).toBe(1);
  });

  it("on a forge app, a GET filter covers a HEAD request, because the app serves HEAD as GET", async () => {
    const app = bothMethodsApp();
    app.use("/api/thing", createMethodFilter("GET", deny));

    expect((await app.request("/api/thing", { method: "HEAD" })).status).toBe(403);
  });

  it("on a forge app, a HEAD filter never runs, because the app serves HEAD as GET", async () => {
    const app = bothMethodsApp();
    app.use("/api/thing", createMethodFilter("HEAD", deny));

    expect((await app.request("/api/thing", { method: "HEAD" })).status).toBe(200);
  });

  it("on a bare fetch-router, a HEAD request stays HEAD, so a GET filter does not cover it", async () => {
    const router = createRouter({ middleware: [createMethodFilter("GET", deny)] });
    router.get("/api/thing", () => new Response("get"));

    expect((await router.fetch(new Request("https://forge.test/api/thing", { method: "HEAD" }))).status).toBe(200);
  });

  it("keeps a listRoutePaths(POST) loop off the GET half of an ANY route", async () => {
    const routes = route({ health: new Route("ANY", "/health"), save: post("/api/save") });
    expect(listRoutePaths(routes, { method: "POST" })).toEqual(["/health", "/api/save"]);

    const app = new Forge();
    mapHandler(app, "ANY", "/health", () => new Response("ok"));
    mapHandler(app, "POST", "/api/save", () => new Response("saved"));
    for (const path of listRoutePaths(routes, { method: "POST" })) {
      app.use(path, createMethodFilter("POST", deny));
    }

    expect((await app.request("/health")).status).toBe(200);
    expect((await app.request("/health", { method: "POST" })).status).toBe(403);
    expect((await app.request("/api/save", { method: "POST" })).status).toBe(403);
  });
});
