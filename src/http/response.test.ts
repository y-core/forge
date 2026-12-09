import { describe, expect, it } from "bun:test";

import { ContentDisposition } from "./headers";
import {
  createRedirectResponse,
  createFragmentResponse,
  createHtmlResponse,
  createJsonResponse,
  createPdfResponse,
  problemResponse,
} from "./response";

describe("createHtmlResponse", () => {
  it("defaults to status 200", () => {
    const res = createHtmlResponse("<p>hello</p>");
    expect(res.status).toBe(200);
  });

  it("sets content-type to text/html; charset=utf-8 (normalized, even without a headers arg)", () => {
    const res = createHtmlResponse("<p>hello</p>");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("accepts a custom status code", () => {
    const res = createHtmlResponse("<p>not found</p>", 404);
    expect(res.status).toBe(404);
  });

  it("passes an HTML fragment through after the DOCTYPE it prepends", async () => {
    const res = createHtmlResponse("<h1>Title</h1>");
    expect(await res.text()).toBe("<!DOCTYPE html><h1>Title</h1>");
  });

  it("prepends a leading <!DOCTYPE html> for full pages", async () => {
    const body = await createHtmlResponse("<html></html>").text();
    expect(body).toBe("<!DOCTYPE html><html></html>");
  });

  it("does not double-prefix a body that already carries a DOCTYPE", async () => {
    expect(await createHtmlResponse("<!DOCTYPE html><html></html>").text()).toBe("<!DOCTYPE html><html></html>");
  });

  it("treats a lowercase doctype as already present", async () => {
    expect(await createHtmlResponse("<!doctype html><html></html>").text()).toBe("<!doctype html><html></html>");
  });

  it("tolerates leading whitespace before the doctype", async () => {
    expect(await createHtmlResponse("\n  <!DOCTYPE html><html></html>").text()).toBe("\n  <!DOCTYPE html><html></html>");
  });
});

describe("createFragmentResponse", () => {
  it("defaults to status 200", () => {
    const res = createFragmentResponse("<div>x</div>");
    expect(res.status).toBe(200);
  });

  it("sets content-type to text/html; charset=utf-8 (lowercase)", () => {
    const res = createFragmentResponse("<div>x</div>");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("passes the body through with no <!DOCTYPE html> prepended", async () => {
    const res = createFragmentResponse("<div>x</div>");
    expect(await res.text()).toBe("<div>x</div>");
  });

  it("accepts a custom status code", () => {
    const res = createFragmentResponse("<div>error</div>", 422);
    expect(res.status).toBe(422);
  });
});

describe("createRedirectResponse", () => {
  it("returns a 302 response with the Location header set", () => {
    const res = createRedirectResponse("/login", 302);
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/login");
  });

  it("defaults to status 302 with no init", () => {
    expect(createRedirectResponse("/login").status).toBe(302);
  });

  it("takes a numeric init as the status", () => {
    expect(createRedirectResponse("/x", 303).status).toBe(303);
  });

  it("merges a ResponseInit — status and extra headers both survive", () => {
    const res = createRedirectResponse("/x", { status: 307, headers: { "cache-control": "no-store" } });
    expect(res.status).toBe(307);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("Location")).toBe("/x");
  });

  it("stringifies a URL location", () => {
    expect(createRedirectResponse(new URL("https://example.com/next")).headers.get("Location")).toBe("https://example.com/next");
  });

  it("does not overwrite a caller-supplied Location header", () => {
    const res = createRedirectResponse("/ignored", { headers: { Location: "/kept" } });
    expect(res.headers.get("Location")).toBe("/kept");
  });

  it("has a null body", async () => {
    const res = createRedirectResponse("/login");
    expect(res.body).toBeNull();
    expect(await res.text()).toBe("");
  });
});

describe("createFragmentResponse — content-type is fixed", () => {
  it("throws when a caller supplies a lowercase content-type key", () => {
    expect(() => createFragmentResponse("<div>ok</div>", 200, { "content-type": "application/json" })).toThrow(
      "createFragmentResponse: content-type is fixed for HTML responses — remove it from headers",
    );
  });

  it("throws when a caller supplies a mixed-case Content-Type key", () => {
    expect(() => createFragmentResponse("<div>ok</div>", 200, { "Content-Type": "application/json" })).toThrow(
      "createFragmentResponse: content-type is fixed for HTML responses — remove it from headers",
    );
  });
});

describe("createHtmlResponse — content-type is fixed", () => {
  it("throws when a caller supplies a lowercase content-type key", () => {
    expect(() => createHtmlResponse("<p>ok</p>", 200, { "content-type": "application/json" })).toThrow(
      "createHtmlResponse: content-type is fixed for HTML responses — remove it from headers",
    );
  });

  it("throws when a caller supplies a mixed-case Content-Type key", () => {
    expect(() => createHtmlResponse("<p>ok</p>", 200, { "Content-Type": "application/json" })).toThrow(
      "createHtmlResponse: content-type is fixed for HTML responses — remove it from headers",
    );
  });
});

describe("createJsonResponse", () => {
  it("defaults to status 200 and the JSON content type", () => {
    const res = createJsonResponse({ ok: true });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
  });

  it("serializes the body with JSON.stringify", async () => {
    expect(await createJsonResponse({ id: 7, name: "aurora" }).text()).toBe('{"id":7,"name":"aurora"}');
  });

  it("serializes a bare array, string and null", async () => {
    expect(await createJsonResponse([1, 2]).text()).toBe("[1,2]");
    expect(await createJsonResponse("hello").text()).toBe('"hello"');
    expect(await createJsonResponse(null).text()).toBe("null");
  });

  it("honors an explicit status", () => {
    expect(createJsonResponse({ error: "nope" }, 422).status).toBe(422);
  });

  it("merges caller headers alongside the fixed content type", () => {
    const res = createJsonResponse({}, 200, { "cache-control": "no-store" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
  });
});

describe("createJsonResponse — content-type is fixed", () => {
  it("throws on a lowercase caller-supplied content-type", () => {
    expect(() => createJsonResponse({}, 200, { "content-type": "text/html" })).toThrow(
      "createJsonResponse: content-type is fixed for JSON responses — remove it from headers",
    );
  });

  it("throws on any casing of a caller-supplied content-type", () => {
    expect(() => createJsonResponse({}, 200, { "Content-Type": "text/html" })).toThrow(
      "createJsonResponse: content-type is fixed for JSON responses — remove it from headers",
    );
  });
});

describe("problemResponse", () => {
  it("answers RFC 9457 problem+json of type about:blank carrying exactly the title and status", async () => {
    const res = problemResponse(429, "Too Many Requests");

    expect({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.json() }).toEqual({
      status: 429,
      headers: { "content-type": "application/problem+json; charset=utf-8" },
      body: { type: "about:blank", title: "Too Many Requests", status: 429 },
    });
  });

  it("serializes a title holding JSON metacharacters so it parses back unchanged", async () => {
    expect(await problemResponse(400, 'Bad "Request" \\ here').json()).toEqual({
      type: "about:blank",
      title: 'Bad "Request" \\ here',
      status: 400,
    });
  });
});

describe("createPdfResponse", () => {
  const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

  it("sets the PDF content type and returns the bytes unchanged", async () => {
    const res = createPdfResponse(BYTES);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(BYTES);
  });

  it("defaults to 200 and honors an explicit status", () => {
    expect(createPdfResponse(BYTES).status).toBe(200);
    expect(createPdfResponse(BYTES, 201).status).toBe(201);
  });

  it("carries a ContentDisposition through headers rather than an option of its own", () => {
    const disposition = new ContentDisposition({ type: "attachment", filename: "declaration.pdf" }).toString();
    const res = createPdfResponse(BYTES, 200, { "content-disposition": disposition });
    expect(res.headers.get("content-disposition")).toBe("attachment; filename=declaration.pdf");
    expect(res.headers.get("content-type")).toBe("application/pdf");
  });
});

describe("createPdfResponse — content-type is fixed", () => {
  const BYTES = new Uint8Array([0x25]);

  it("throws on a lowercase caller-supplied content-type", () => {
    expect(() => createPdfResponse(BYTES, 200, { "content-type": "text/html" })).toThrow(
      "createPdfResponse: content-type is fixed for PDF responses — remove it from headers",
    );
  });

  it("throws on any casing of a caller-supplied content-type", () => {
    expect(() => createPdfResponse(BYTES, 200, { "Content-Type": "text/html" })).toThrow(
      "createPdfResponse: content-type is fixed for PDF responses — remove it from headers",
    );
  });
});
