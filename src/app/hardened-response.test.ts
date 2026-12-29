import { describe, expect, it } from "bun:test";

import { RequestContext } from "@remix-run/fetch-router";

import { setPendingHeader } from "../context/pending-headers";
import { recordEncodeBody } from "../http/encode-body.fixture";
import { markEncodedBody } from "../http/rebuild";
import { hardenedText, withBaselineHeaders } from "./hardened-response";

function freshContext(): RequestContext {
  return new RequestContext(new Request("http://test/"));
}

describe("hardenedText", () => {
  it("answers plain text under the baseline hardening headers, with the status it is given", async () => {
    const res = hardenedText(freshContext(), "Not Found", 404);

    expect(res.status).toBe(404);
    expect(Object.fromEntries(res.headers)).toEqual({
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
      "referrer-policy": "no-referrer",
    });
    expect(await res.text()).toBe("Not Found");
  });

  it("sets the extra headers last, so they add to the baseline", () => {
    const res = hardenedText(freshContext(), "Method Not Allowed", 405, { allow: "GET, HEAD" });

    expect(res.headers.get("allow")).toBe("GET, HEAD");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("leaves out each baseline name the request has a header queued for", () => {
    const context = freshContext();
    setPendingHeader(context, "content-security-policy", "default-src 'self'");

    expect(Object.fromEntries(hardenedText(context, "Not Found", 404).headers)).toEqual({
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
  });
});

describe("withBaselineHeaders", () => {
  it("fills in only the baseline names neither the response nor the request's queue carries", () => {
    const context = freshContext();
    setPendingHeader(context, "content-security-policy", "default-src 'self'");
    const res = withBaselineHeaders(context, new Response("down", { headers: { "referrer-policy": "same-origin" } }));

    expect(Object.fromEntries(res.headers)).toEqual({ "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
  });
});

describe("withBaselineHeaders over an encoded body", () => {
  it("keeps the body marked as already encoded, so workerd does not encode it again", async () => {
    const answer = markEncodedBody(new Response("gz", { headers: { "content-encoding": "gzip" } }));
    expect(await recordEncodeBody(() => withBaselineHeaders(freshContext(), answer))).toEqual(["manual"]);
  });
});
