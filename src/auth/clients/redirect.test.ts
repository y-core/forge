import { describe, expect, it } from "bun:test";

import { checkClientRedirectUri, matchClientRedirectUri } from "./redirect";

const REGISTERED = ["https://app.example.com/auth/callback", "https://app.example.com/signed-out"];

describe("matchClientRedirectUri", () => {
  it("admits a registered URI given character for character", () => {
    expect(matchClientRedirectUri("https://app.example.com/auth/callback", REGISTERED)).toEqual({ ok: true, data: undefined });
    expect(matchClientRedirectUri("https://app.example.com/signed-out", REGISTERED).ok).toBe(true);
  });

  it.each([
    ["a trailing slash", "https://app.example.com/auth/callback/"],
    ["a path in another case", "https://app.example.com/Auth/Callback"],
    ["a host in another case", "https://APP.example.com/auth/callback"],
    ["an added query", "https://app.example.com/auth/callback?next=/"],
    ["an empty query", "https://app.example.com/auth/callback?"],
    ["a longer path under it", "https://app.example.com/auth/callback/evil"],
    ["a prefix of it", "https://app.example.com/auth/"],
    ["an explicit default port", "https://app.example.com:443/auth/callback"],
    ["a percent-encoded spelling", "https://app.example.com/auth/%63allback"],
    ["a sibling host", "https://app.example.com.evil.test/auth/callback"],
  ])("refuses %s as unregistered", (_label, presented) => {
    expect(matchClientRedirectUri(presented, REGISTERED)).toEqual({ ok: false, error: "unregistered" });
  });

  it("refuses an http URI even when it is registered", () => {
    expect(matchClientRedirectUri("http://app.example.com/cb", ["http://app.example.com/cb"])).toEqual({ ok: false, error: "not-https" });
  });

  it("refuses everything against an empty registration", () => {
    expect(matchClientRedirectUri(REGISTERED[0] ?? "", [])).toEqual({ ok: false, error: "unregistered" });
  });
});

describe("checkClientRedirectUri", () => {
  it.each([
    ["a relative path", "/auth/callback"],
    ["an empty string", ""],
    ["a fragment", "https://app.example.com/cb#code"],
    ["an empty fragment", "https://app.example.com/cb#"],
    ["userinfo", "https://evil.test@app.example.com/cb"],
    ["a host holding a semicolon", "https://a;b.example/cb"],
    ["a host holding a comma", "https://a,b.example/cb"],
    ["a host holding a dollar sign", "https://a$b.example/cb"],
    ["a wildcard host", "https://*.example.com/cb"],
    ["no slashes after the scheme", "https:app.example.com/cb"],
    ["one slash after the scheme", "https:/app.example.com/cb"],
    ["backslashes for slashes", "https:\\\\app.example.com\\cb"],
    ["a backslash in the path", "https://app.example.com/a\\cb"],
    ["a leading space", " https://app.example.com/cb"],
    ["a trailing space", "https://app.example.com/cb "],
    ["a tab in the host", "https://app.exa\tmple.com/cb"],
    ["a newline in the path", "https://app.example.com/c\nb"],
    ["a trailing control character", "https://app.example.com/cb\u0001"],
    ["empty userinfo", "https://@app.example.com/cb"],
    ["an empty user and password", "https://:@app.example.com/cb"],
  ])("refuses %s as malformed", (_label, uri) => {
    expect(checkClientRedirectUri(uri)).toEqual({ ok: false, error: "malformed" });
  });

  it.each([
    ["http", "http://app.example.com/cb"],
    ["http on localhost", "http://localhost:8787/cb"],
    ["a custom scheme", "com.example.app:/cb"],
    ["javascript", "javascript:alert(1)"],
  ])("refuses %s as not https", (_label, uri) => {
    expect(checkClientRedirectUri(uri)).toEqual({ ok: false, error: "not-https" });
  });

  it("admits an absolute https URI with a port, path and query", () => {
    expect(checkClientRedirectUri("https://app.example.com:8443/cb?tenant=a").ok).toBe(true);
  });

  it.each([
    ["https on localhost", "https://localhost:8787/auth/callback"],
    ["an uppercase scheme", "HTTPS://app.example.com/cb"],
    ["no path", "https://app.example.com"],
    ["a query straight after the host", "https://app.example.com?tenant=a"],
    ["an at sign in the path", "https://app.example.com/@ada/cb"],
    ["a host holding an underscore", "https://my_app.example.com/cb"],
    ["a host ending in a dot", "https://example.com./cb"],
    ["an IPv6 host", "https://[2001:db8::1]:8443/cb"],
    ["https on a *.localhost host", "https://task-forge.localhost:8787/auth/callback"],
  ])("admits %s", (_label, uri) => {
    expect(checkClientRedirectUri(uri)).toEqual({ ok: true, data: undefined });
  });
});
