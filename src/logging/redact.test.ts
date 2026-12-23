import { describe, expect, it } from "bun:test";

import { LOG_REDACTED } from "./log-clone";
import { applyLogRedaction, defaultLogRedaction, defineLogRedaction } from "./redact";
import { serializeError } from "./serialize-error";

function masked(data: Record<string, unknown>): Record<string, unknown> {
  return applyLogRedaction(data, defaultLogRedaction);
}

describe("defaultLogRedaction — one case per BOUNDARIES.md §4a field class", () => {
  const cases: [string, string][] = [
    ["email addresses", "email"],
    ["display names", "displayName"],
    ["passwords", "password"],
    ["keys", "apiKey"],
    ["tokens", "token"],
    ["secrets", "secret"],
    ["request body content", "body"],
    ["credential headers", "authorization"],
    ["cookies", "cookie"],
    ["session identifiers", "sessionId"],
  ];

  for (const [klass, key] of cases) {
    it(`masks ${klass} at \`${key}\``, () => {
      expect(masked({ [key]: "live" })).toStrictEqual({ [key]: LOG_REDACTED });
    });
  }
});

describe("defaultLogRedaction — every built-in stem", () => {
  const stems =
    "email displayname username firstname lastname givenname familyname fullname nickname password passwd passphrase passcode pass pwd " +
    "secret token apikey accesskey privatekey signingkey encryptionkey masterkey credential signature hmac otp body payload formdata " +
    "authorization bearer cookie session sessid csrf recoverycode assertion clientdatajson codeverifier sid jwt ip forwarded ipaddr " +
    "remoteaddr clientaddr peeraddr sourceaddr remoteip clientip userip realip peerip sourceip srcip visitorip hostip pin mac sig auth ipv";

  for (const key of stems.split(" ")) {
    it(`masks a field named \`${key}\``, () => {
      expect(masked({ [key]: "live" })).toStrictEqual({ [key]: LOG_REDACTED });
    });
  }
});

describe("defaultLogRedaction — the compound key names a bare `key` stem would leave out", () => {
  for (const key of ["apiKey", "accessKey", "privateKey", "signingKey", "encryptionKey", "masterKey"]) {
    it(`masks \`${key}\``, () => {
      expect(masked({ [key]: "live" })).toStrictEqual({ [key]: LOG_REDACTED });
    });
  }
});

describe("defaultLogRedaction — a header or field that names a client's address", () => {
  const headers = ["x-forwarded-for", "forwarded", "x-original-forwarded-for", "cf-connecting-ip", "x-real-ip", "true-client-ip", "x-client-ip"];
  const fields = [
    "remoteAddr",
    "remote_addr",
    "remoteAddress",
    "REMOTE_ADDR",
    "clientAddress",
    "client_addr",
    "peerAddress",
    "sourceAddress",
    "ipaddr",
  ];
  const lowercase = ["ipaddress", "remoteip", "clientip", "userip", "realip", "peerip", "sourceip", "srcip", "visitorip", "hostip"];
  const overCaptured = ["x-forwarded-host", "x-forwarded-proto"];

  for (const key of [...headers, ...fields, ...lowercase, ...overCaptured]) {
    it(`masks \`${key}\``, () => {
      expect(masked({ [key]: "203.0.113.7" })).toStrictEqual({ [key]: LOG_REDACTED });
    });
  }

  it("keeps the ordinary names that only resemble them", () => {
    const data = { host: "a", remote: "b", remoteUrl: "c", clientId: "d", userId: "e", address: "f", forward: "g", recipe: "h", equipment: "i" };
    expect(masked(data)).toStrictEqual(data);
  });
});

describe("defaultLogRedaction — a long stem matches by substring over a normalized key", () => {
  const spellings = ["email", "emailAddress", "user_email", "USER-EMAIL", "userEmail", "EmailAddress"];

  for (const key of spellings) {
    it(`masks \`${key}\``, () => {
      expect(masked({ [key]: "a@b.test" })).toStrictEqual({ [key]: LOG_REDACTED });
    });
  }

  it("masks the over-captured `tokenCount`, which the allow hatch is what pays for", () => {
    expect(masked({ tokenCount: 3 })).toStrictEqual({ tokenCount: LOG_REDACTED });
  });

  it("masks the over-captured `emailVerifiedAt`, likewise", () => {
    expect(masked({ emailVerifiedAt: "2026-05-31" })).toStrictEqual({ emailVerifiedAt: LOG_REDACTED });
  });
});

describe("defaultLogRedaction — the stems deliberately absent from the set", () => {
  it("keeps `hostname` and `filename`, which a bare `name` stem would have taken with it", () => {
    expect(masked({ hostname: "app.example.com", filename: "a.ts" })).toStrictEqual({ hostname: "app.example.com", filename: "a.ts" });
  });

  it("keeps a `message`, because masking every error message is log destruction rather than redaction", () => {
    expect(masked({ message: "boom" })).toStrictEqual({ message: "boom" });
  });

  it("keeps `mailer` and `mailbox`, which a `mail` stem would have taken for no coverage `email` misses", () => {
    expect(masked({ mailer: "ses", mailbox: "inbox" })).toStrictEqual({ mailer: "ses", mailbox: "inbox" });
  });

  it("keeps `pinnedAt`, because the short `pin` stem matches only a whole key segment", () => {
    expect(masked({ pinnedAt: "2026-05-31" })).toStrictEqual({ pinnedAt: "2026-05-31" });
  });

  it("keeps an opaque `userId`, the affordance §4a directs an application to log instead", () => {
    expect(masked({ userId: "u_1" })).toStrictEqual({ userId: "u_1" });
  });

  it("keeps a KV `key`, which only the compound key stems match", () => {
    expect(masked({ key: "session||1" })).toStrictEqual({ key: "session||1" });
  });

  it("keeps `cacheKey`, `routeKey`, `idempotencyKey` and `objectKey`, which a bare `key` stem would have taken with it", () => {
    const data = { key: "k", cacheKey: "c", routeKey: "r", idempotencyKey: "i", objectKey: "o" };
    expect(masked(data)).toStrictEqual(data);
  });

  it('masks `key`, `cacheKey`, `routeKey`, `idempotencyKey` and `objectKey` once an application opts in with `also: ["key"]`', () => {
    const data = { key: "k", cacheKey: "c", routeKey: "r", idempotencyKey: "i", objectKey: "o" };
    expect(applyLogRedaction(data, defineLogRedaction({ also: ["key"] }))).toStrictEqual({
      key: LOG_REDACTED,
      cacheKey: LOG_REDACTED,
      routeKey: LOG_REDACTED,
      idempotencyKey: LOG_REDACTED,
      objectKey: LOG_REDACTED,
    });
  });
});

describe("defaultLogRedaction — D-3: the secret-bearing keys a caller may log", () => {
  const sensitive = [
    "_csrf",
    "csrf",
    "recoveryCodes",
    "sid",
    "jwt",
    "assertion",
    "clientDataJSON",
    "ip",
    "pin",
    "mac",
    "sig",
    "auth",
    "otpCode",
    "x-api-key",
    "set-cookie",
    "secretKey",
    "recoveryCode",
    "recovery_code",
    "PHPSESSID",
    "phpsessid",
    "sessid",
    "hmac",
    "hmacSha256",
    "x-hmac-signature",
  ];

  for (const key of sensitive) {
    it(`masks \`${key}\``, () => {
      expect(masked({ [key]: "live" })).toStrictEqual({ [key]: LOG_REDACTED });
    });
  }

  it("masks the short password spellings `pwd` and `pass` and a PKCE `code_verifier`, and keeps `bypass` and `passage`", () => {
    const masks = ["pwd", "pass", "dbPass", "user_pwd", "code_verifier", "codeVerifier", "pkceCodeVerifier"];
    const keeps = ["bypass", "passage", "compass"];
    expect(masked(Object.fromEntries([...masks, ...keeps].map((key) => [key, "v"])))).toStrictEqual(
      Object.fromEntries([...masks.map((key) => [key, LOG_REDACTED]), ...keeps.map((key) => [key, "v"])]),
    );
  });

  it("keeps `code`, under which applications log error codes", () => {
    expect(masked({ code: "E_RATE_LIMITED" })).toStrictEqual({ code: "E_RATE_LIMITED" });
  });

  it("keeps the public WebAuthn and JOSE values `kid`, `challenge` and `nonce`", () => {
    expect(masked({ kid: "k1", challenge: "c1", nonce: "n1" })).toStrictEqual({ kid: "k1", challenge: "c1", nonce: "n1" });
  });

  it("keeps `monkey`, `design`, `authorName` and `pinnedAt`, which hold a short stem inside a longer word", () => {
    const data = { monkey: "m", design: "d", authorName: "a", pinnedAt: "2026-05-31" };
    expect(masked(data)).toStrictEqual({ monkey: "m", design: "d", authorName: "a", pinnedAt: "2026-05-31" });
  });

  it("logs a URL string under each URL-named key without its query, and leaves one under `to` as written", () => {
    const leaky = "https://x.example/cb?token=abc";
    const data = { url: leaky, href: leaky, location: leaky, referer: leaky, referrer: leaky, redirectUrl: leaky, to: leaky };
    expect(masked(data)).toStrictEqual({
      url: "https://x.example/cb",
      href: "https://x.example/cb",
      location: "https://x.example/cb",
      referer: "https://x.example/cb",
      referrer: "https://x.example/cb",
      redirectUrl: "https://x.example/cb",
      to: "https://x.example/cb?token=abc",
    });
  });
});

describe("defaultLogRedaction — a short stem matches a whole key segment", () => {
  const ipSpellings = ["ip", "clientIp", "client_ip", "cf-connecting-ip", "IPAddress", "userIP", "client.ip"];

  for (const key of ipSpellings) {
    it(`masks \`${key}\` under \`ip\``, () => {
      expect(masked({ [key]: "203.0.113.7" })).toStrictEqual({ [key]: LOG_REDACTED });
    });
  }

  it("keeps `zip`, which holds `ip` only as a substring", () => {
    expect(masked({ zip: "10115" })).toStrictEqual({ zip: "10115" });
  });

  it("masks `mycsrf`, because the long `csrf` stem still matches by substring", () => {
    expect(masked({ mycsrf: "live" })).toStrictEqual({ mycsrf: LOG_REDACTED });
  });

  it("keeps `otp` on substring matching, so a passcode under any compound key is masked, `footprint` included", () => {
    const keys = ["otpcode", "smsotp", "phoneotp", "userotp", "otpvalue", "otpCode", "otp_code", "totp", "hotp", "otpauthUri", "footprint"];
    expect(masked(Object.fromEntries(keys.map((key) => [key, "v"])))).toStrictEqual(Object.fromEntries(keys.map((key) => [key, LOG_REDACTED])));
  });
  it("masks a short stem held as a whole plural or versioned acronym, and keeps the words it sits inside", () => {
    const masks = ["PINs", "JWTs", "SIDs", "clientIPs", "IPv4Address", "clientIPv6", "ipv4", "ipv6"];
    const keeps = ["monkey", "design", "zip", "pinnedAt", "authorName"];
    expect(masked(Object.fromEntries([...masks, ...keeps].map((key) => [key, "v"])))).toStrictEqual(
      Object.fromEntries([...masks.map((key) => [key, LOG_REDACTED]), ...keeps.map((key) => [key, "v"])]),
    );
  });

  it('masks `SSNs`, `userSSNs`, `ssns` and `user_ssns` under `also: ["ssn"]`, a plural segment matching its stem', () => {
    const policy = defineLogRedaction({ also: ["ssn"] });
    expect(applyLogRedaction({ SSNs: "v", userSSNs: "v", ssns: "v", user_ssns: "v" }, policy)).toStrictEqual({
      SSNs: LOG_REDACTED,
      userSSNs: LOG_REDACTED,
      ssns: LOG_REDACTED,
      user_ssns: LOG_REDACTED,
    });
  });

  it("masks lowercase plurals of the built-in short stems", () => {
    expect(masked({ pins: "v", ips: "v", sids: "v", jwts: "v" })).toStrictEqual({
      pins: LOG_REDACTED,
      ips: LOG_REDACTED,
      sids: LOG_REDACTED,
      jwts: LOG_REDACTED,
    });
  });

  it("masks `x-auth-token` and `x-auth` through the `auth` segment", () => {
    expect(masked({ "x-auth-token": "live", "x-auth": "live" })).toStrictEqual({ "x-auth-token": LOG_REDACTED, "x-auth": LOG_REDACTED });
  });
});

describe("defineLogRedaction — a short `also` or `allow` stem follows the segment rule", () => {
  it('masks `keyId` and keeps `monkey` under `also: ["key"]`', () => {
    const policy = defineLogRedaction({ also: ["key"] });
    expect(applyLogRedaction({ keyId: "k1", monkey: "m" }, policy)).toStrictEqual({ keyId: LOG_REDACTED, monkey: "m" });
  });

  it('masks `ssn`, `userSsn` and `user_ssn` and keeps `classname` under `also: ["ssn"]`', () => {
    const policy = defineLogRedaction({ also: ["ssn"] });
    expect(applyLogRedaction({ ssn: "s", userSsn: "s", user_ssn: "s", classname: "c" }, policy)).toStrictEqual({
      ssn: LOG_REDACTED,
      userSsn: LOG_REDACTED,
      user_ssn: LOG_REDACTED,
      classname: "c",
    });
  });

  it("masks the key spelled exactly as a short stem that spans several segments, through the substring pass", () => {
    const policy = defineLogRedaction({ also: ["x-id", "dOB", "e_id"] });
    const keys = ["x-id", "xId", "xid", "dOB", "d_ob", "e_id", "e-id"];
    expect(applyLogRedaction(Object.fromEntries(keys.map((key) => [key, "v"])), policy)).toStrictEqual(
      Object.fromEntries(keys.map((key) => [key, LOG_REDACTED])),
    );
  });

  it("masks the key spelled as a short stem that repeats one segment (`a-a`, `x_x`)", () => {
    const policy = defineLogRedaction({ also: ["a-a", "x_x"] });
    expect(applyLogRedaction({ "a-a": "v", x_x: "v" }, policy)).toStrictEqual({ "a-a": LOG_REDACTED, x_x: LOG_REDACTED });
  });

  it('keeps `x-id` under `allow: ["x-id"]`, classified on its raw spelling as `also` is', () => {
    const policy = defineLogRedaction({ allow: ["x-id"], also: ["x-id"] });
    expect(applyLogRedaction({ "x-id": "v", xId: "v" }, policy)).toStrictEqual({ "x-id": "v", xId: "v" });
  });

  it('keeps `clientIp` and `ip` under `allow: ["ip"]` and still masks `email`', () => {
    const policy = defineLogRedaction({ allow: ["ip"] });
    expect(applyLogRedaction({ clientIp: "203.0.113.7", ip: "203.0.113.8", email: "a@b.test" }, policy)).toStrictEqual({
      clientIp: "203.0.113.7",
      ip: "203.0.113.8",
      email: LOG_REDACTED,
    });
  });

  it('keeps `sig` and still masks `signature` under `allow: ["sig"]`', () => {
    const policy = defineLogRedaction({ allow: ["sig"] });
    expect(applyLogRedaction({ sig: "s", signature: "s" }, policy)).toStrictEqual({ sig: "s", signature: LOG_REDACTED });
  });

  it("matches a stem holding punctuation by substring, so `tenant.ref` masks itself and not `tenantxref`", () => {
    const policy = defineLogRedaction({ also: ["tenant.ref"] });
    expect(applyLogRedaction({ "tenant.ref": "t", tenantxref: "t" }, policy)).toStrictEqual({ "tenant.ref": LOG_REDACTED, tenantxref: "t" });
  });
});

describe("an application's `also` over its own `name` and `message` fields", () => {
  it("masks both, and leaves the error record they no longer collide with", () => {
    const thrown = new TypeError("x.y is not a function");
    const policy = defineLogRedaction({ also: ["name", "message"] });

    const result = applyLogRedaction({ name: "Jane Example", message: "hello", thrown: serializeError(thrown) }, policy);

    expect(result).toStrictEqual({
      name: LOG_REDACTED,
      message: LOG_REDACTED,
      thrown: { type: "TypeError", detail: "x.y is not a function", stack: thrown.stack },
    });
  });
});

describe("defaultLogRedaction — the mask never derives from its value", () => {
  it("produces the same output for a 1-character and a 64-character value", () => {
    const short = masked({ password: "a" });
    const long = masked({ password: "a".repeat(64) });
    expect(short.password).toBe(long.password as string);
    expect(short.password).toBe(LOG_REDACTED);
  });
});

describe("applyLogRedaction — nesting and containers", () => {
  it("reaches a nested key", () => {
    expect(masked({ user: { email: "a@b.test", id: "u_1" } })).toStrictEqual({ user: { email: LOG_REDACTED, id: "u_1" } });
  });

  it("reaches a key inside an array element", () => {
    expect(masked({ users: [{ email: "a@b.test" }] })).toStrictEqual({ users: [{ email: LOG_REDACTED }] });
  });

  it("masks a whole array whose own key matches", () => {
    expect(masked({ emails: ["a@b.test", "c@d.test"] })).toStrictEqual({ emails: LOG_REDACTED });
  });

  it("masks a Map and a Set held under a matching key", () => {
    expect(masked({ tokens: new Map([["a", 1]]), secrets: new Set(["x"]) })).toStrictEqual({ tokens: LOG_REDACTED, secrets: LOG_REDACTED });
  });

  it("walks into a Map's values under a key the policy keeps", () => {
    expect(masked({ rows: new Map([["a", { email: "a@b.test" }]]) })).toStrictEqual({
      rows: { type: "Map", entries: [["a", { email: LOG_REDACTED }]] },
    });
  });

  it("masks the credential headers of a Map built from a request's headers", () => {
    const headers = new Map(new Headers({ authorization: "Bearer secret", cookie: "sid=abc", accept: "text/html" }));
    expect(masked({ headers })).toStrictEqual({
      headers: {
        type: "Map",
        entries: [
          ["accept", "text/html"],
          ["authorization", LOG_REDACTED],
          ["cookie", LOG_REDACTED],
        ],
      },
    });
  });

  it("redacts a cyclic graph and marks the back-reference", () => {
    const node: Record<string, unknown> = { email: "a@b.test" };
    node.self = node;
    expect(masked(node)).toStrictEqual({ email: LOG_REDACTED, self: "[circular]" });
  });

  it("renders a Date as its ISO instant and a URL as origin and path", () => {
    expect(masked({ at: new Date("2026-05-31T10:00:00.000Z"), to: new URL("https://a.test/p?token=S") })).toStrictEqual({
      at: "2026-05-31T10:00:00.000Z",
      to: "https://a.test/p",
    });
  });

  it("leaves the caller's object unmutated", () => {
    const data = { email: "a@b.test", user: { email: "c@d.test" } };
    masked(data);
    expect(data).toStrictEqual({ email: "a@b.test", user: { email: "c@d.test" } });
  });
});

describe("defineLogRedaction — mode", () => {
  it("defaults to mask, so a suppressed field is distinguishable from an absent one", () => {
    expect(defineLogRedaction().mode).toBe("mask");
  });

  it("deletes the key under `remove`", () => {
    const data = applyLogRedaction({ email: "a@b.test", id: "u_1" }, defineLogRedaction({ mode: "remove" }));
    expect("email" in data).toBe(false);
    expect(data).toStrictEqual({ id: "u_1" });
  });
});

describe("defineLogRedaction — also and allow", () => {
  it("adds a stem through `also`", () => {
    const policy = defineLogRedaction({ also: ["invoice"] });
    expect(applyLogRedaction({ invoiceId: "inv_1" }, policy)).toStrictEqual({ invoiceId: LOG_REDACTED });
  });

  it("matches an `also` stem with the same normalization the built-in set gets", () => {
    const policy = defineLogRedaction({ also: ["tenant-ref"] });
    expect(applyLogRedaction({ tenantRef: "t_1" }, policy)).toStrictEqual({ tenantRef: LOG_REDACTED });
  });

  it("lets a built-in stem back out through `allow`", () => {
    const policy = defineLogRedaction({ allow: ["tokencount"] });
    expect(applyLogRedaction({ tokenCount: 3, token: "live" }, policy)).toStrictEqual({ tokenCount: 3, token: LOG_REDACTED });
  });

  it("gives `allow` the decision over a consumer's own `also`", () => {
    const policy = defineLogRedaction({ also: ["ref"], allow: ["traceref"] });
    expect(applyLogRedaction({ traceRef: "t_1", ownerRef: "o_1" }, policy)).toStrictEqual({ traceRef: "t_1", ownerRef: LOG_REDACTED });
  });

  it("treats a stem's `.` as a literal, so `a.b` does not match `axb`", () => {
    const policy = defineLogRedaction({ also: ["a.b"] });
    expect(applyLogRedaction({ axb: "live", "a.b": "live" }, policy)).toStrictEqual({ axb: "live", "a.b": LOG_REDACTED });
  });

  it("treats an `allow` that matches nothing as a no-op rather than a throw at construction", () => {
    expect(() => defineLogRedaction({ allow: ["nothingmatchesthis"] })).not.toThrow();
    expect(applyLogRedaction({ email: "a@b.test" }, defineLogRedaction({ allow: ["nothingmatchesthis"] }))).toStrictEqual({ email: LOG_REDACTED });
  });

  it("keeps the built-in set when `also` is empty", () => {
    expect(applyLogRedaction({ email: "a@b.test" }, defineLogRedaction({ also: [] }))).toStrictEqual({ email: LOG_REDACTED });
  });

  it("ignores an empty stem rather than compiling an alternation that matches every key", () => {
    const policy = defineLogRedaction({ also: [""] });
    expect(applyLogRedaction({ id: "u_1" }, policy)).toStrictEqual({ id: "u_1" });
  });

  it("ignores a separator-only `allow`, which would otherwise normalize to nothing and keep every key", () => {
    const policy = defineLogRedaction({ allow: ["-"] });
    expect(applyLogRedaction({ email: "a@b.test", password: "x" }, policy)).toStrictEqual({ email: LOG_REDACTED, password: LOG_REDACTED });
  });

  it("ignores a separator-only `also`, which would otherwise mask every key", () => {
    const policy = defineLogRedaction({ also: ["_"] });
    expect(applyLogRedaction({ id: "u_1", status: 200 }, policy)).toStrictEqual({ id: "u_1", status: 200 });
  });
});
