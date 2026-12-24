import { beforeAll, describe, expect, it } from "bun:test";

import { Forge } from "../../../app/forge-app";
import { applyMiddlewareChain } from "../../../app/middleware-chain";
import { importKeyRing } from "../../../crypto/keyring/ring";
import type { KeyRing } from "../../../crypto/keyring/types";
import { createCsrfToken } from "../../../form/csrf";
import type { LogRecord } from "../../../logging/types";
import type { MailMessage } from "../types";
import { createDevMailbox, createDevMailboxWith, registerDevMailbox, registerDevMailboxWith } from "./mailbox";
import { createRecordingMailTransport } from "./recording";
import type { DevMailbox, DevMailboxRouteOptions } from "./types";

const isArmed = (): boolean => true;
const isUnarmed = (): boolean => false;
const sentAtMs = Date.UTC(2026, 11, 11, 9, 30, 15, 250);
const CSRF_SECRET = "38f516127047072640d79f757593f8c971ed2324a5e1db688f6f129f9b0478db";
const MAILBOX_TOKEN = "dev-mailbox-7d1c2e9a";
const BEARER = { authorization: `Bearer ${MAILBOX_TOKEN}` };
const withToken: DevMailboxRouteOptions = { token: () => MAILBOX_TOKEN };

const message = (subject: string, to: MailMessage["to"] = ["alice@example.com"]): MailMessage => ({ to, subject, text: `body ${subject}` });

async function sendAll(mailbox: DevMailbox, messages: readonly MailMessage[]): Promise<void> {
  const transport = mailbox.transport(createRecordingMailTransport());
  for (const each of messages) await transport.send(each);
}

const subjects = (mailbox: DevMailbox, address?: string): string[] => mailbox.list(address).map((each) => each.subject);

const countDown = (from: number, to: number): string[] => Array.from({ length: from - to + 1 }, (_, at) => String(from - at));

describe("createDevMailboxWith — the ring", () => {
  it("keeps the newest `capacity` after capacity + 1 sends, dropping the oldest", async () => {
    const mailbox = createDevMailboxWith({ capacity: 3 }, isArmed);
    await sendAll(
      mailbox,
      ["1", "2", "3", "4"].map((subject) => message(subject)),
    );
    expect(subjects(mailbox)).toEqual(["4", "3", "2"]);
  });

  it("keeps 50 by default", async () => {
    const mailbox = createDevMailboxWith({}, isArmed);
    await sendAll(
      mailbox,
      countDown(51, 1)
        .reverse()
        .map((subject) => message(subject)),
    );
    expect(subjects(mailbox)).toEqual(countDown(51, 2));
  });

  it("lists newest first", async () => {
    const mailbox = createDevMailboxWith({}, isArmed);
    await sendAll(mailbox, [message("first"), message("second")]);
    expect(subjects(mailbox)).toEqual(["second", "first"]);
  });

  it("keeps one message at capacity 1", async () => {
    const mailbox = createDevMailboxWith({ capacity: 1 }, isArmed);
    await sendAll(mailbox, [message("first"), message("second")]);
    expect(subjects(mailbox)).toEqual(["second"]);
  });

  it("records the recipients as addresses, the subject, the text and the clock's ISO time", async () => {
    const mailbox = createDevMailboxWith({ now: () => sentAtMs }, isArmed);
    await sendAll(mailbox, [
      { to: [{ email: "alice@example.com", name: "Alice" }, "bob@example.com"], subject: "Your code", text: "123456" },
      { to: ["carol@example.com"], subject: "Html only", html: "<p>hi</p>" },
    ]);
    expect(mailbox.list()).toEqual([
      { to: ["carol@example.com"], subject: "Html only", text: null, sentAt: "2026-12-11T09:30:15.250Z" },
      { to: ["alice@example.com", "bob@example.com"], subject: "Your code", text: "123456", sentAt: "2026-12-11T09:30:15.250Z" },
    ]);
  });

  for (const capacity of [0, -1, 1.5]) {
    it(`throws on capacity ${capacity}`, () => {
      expect(() => createDevMailboxWith({ capacity }, isArmed)).toThrow(
        new RangeError(`dev mailbox capacity must be an integer of at least 1, got ${capacity}`),
      );
    });
  }
});

describe("createDevMailboxWith — list by address", () => {
  async function filled(): Promise<DevMailbox> {
    const mailbox = createDevMailboxWith({}, isArmed);
    await sendAll(mailbox, [
      message("plain", ["alice@example.com"]),
      message("other", ["bob@example.com"]),
      message("named", [{ email: "alice@example.com", name: "Alice" }]),
      message("mixed case stored", ["Alice@Example.COM"]),
      message("one of two", ["bob@example.com", "alice@example.com"]),
    ]);
    return mailbox;
  }

  it("matches an address case-insensitively, plain and named recipients alike", async () => {
    expect(subjects(await filled(), "Alice@Example.com")).toEqual(["one of two", "mixed case stored", "named", "plain"]);
  });

  it("matches no message for an address nobody was sent", async () => {
    expect(subjects(await filled(), "carol@example.com")).toEqual([]);
  });

  it("matches the whole address, not a part of it", async () => {
    expect(subjects(await filled(), "example.com")).toEqual([]);
  });

  it("lists every message with no address", async () => {
    expect(subjects(await filled())).toEqual(["one of two", "mixed case stored", "named", "other", "plain"]);
  });
});

describe("createDevMailboxWith — the transport", () => {
  it("returns the inner transport's result and provider, recording the message", async () => {
    const mailbox = createDevMailboxWith({}, isArmed);
    const transport = mailbox.transport(createRecordingMailTransport());
    const result = await transport.send(message("sent"));
    expect([transport.provider, result, subjects(mailbox)]).toEqual([
      "dev",
      { ok: true, data: { provider: "dev", messageId: "recorded-1" } },
      ["sent"],
    ]);
  });

  it("records nothing the inner transport refuses as invalid, returning its refusal", async () => {
    const mailbox = createDevMailboxWith({}, isArmed);
    const result = await mailbox.transport(createRecordingMailTransport()).send(message("Code\r\nBcc: eve@example.com"));
    expect([result.ok ? null : [result.error.failure, result.error.code], mailbox.list()]).toEqual([["invalid", "subject"], []]);
  });

  it("records nothing the inner transport answers unavailable, returning its refusal", async () => {
    const mailbox = createDevMailboxWith({}, isArmed);
    const inner = createRecordingMailTransport();
    inner.scriptOutcomes("unavailable");
    const result = await mailbox.transport(inner).send(message("lost"));
    expect([result.ok ? null : result.error.failure, mailbox.list()]).toEqual(["unavailable", []]);
  });

  it("answers the inner transport itself unarmed, recording nothing", async () => {
    const mailbox = createDevMailboxWith({}, isUnarmed);
    const inner = createRecordingMailTransport();
    const transport = mailbox.transport(inner);
    await transport.send(message("unarmed"));
    expect(transport).toBe(inner);
    expect([inner.sent.length, mailbox.list()]).toEqual([1, []]);
  });
});

describe("createDevMailbox", () => {
  it("answers the inner transport itself in a build that never defined __FORGE_DEV__", () => {
    const inner = createRecordingMailTransport();
    expect(createDevMailbox().transport(inner)).toBe(inner);
  });
});

let ring: KeyRing;
beforeAll(async () => {
  ring = await importKeyRing([CSRF_SECRET]);
});

type Mount = { kind: "armed"; options?: DevMailboxRouteOptions } | { kind: "unarmed" } | { kind: "public" } | { kind: "none" };

function buildApp(mailbox: DevMailbox, mount: Mount, records: LogRecord[] = []): Forge {
  const app = new Forge();
  applyMiddlewareChain(app, {
    securityHeaders: {},
    csrf: { ring: () => ring, subject: false },
    logging: { channels: () => [{ write: (record) => void records.push(record) }] },
  });
  if (mount.kind === "armed") registerDevMailboxWith(app, mailbox, mount.options ?? withToken, isArmed);
  if (mount.kind === "unarmed") registerDevMailboxWith(app, mailbox, withToken, isUnarmed);
  if (mount.kind === "public") registerDevMailbox(app, mailbox, withToken);
  return app;
}

async function filledMailbox(): Promise<DevMailbox> {
  const mailbox = createDevMailboxWith({ now: () => sentAtMs }, isArmed);
  await sendAll(mailbox, [message("for alice", ["alice@example.com"]), message("for bob", ["bob@example.com"])]);
  return mailbox;
}

async function observe(res: Response) {
  return {
    status: res.status,
    type: res.headers.get("content-type")?.split(";")[0] ?? null,
    cacheControl: res.headers.get("cache-control"),
    body: await res.text(),
  };
}

const ALICE = { to: ["alice@example.com"], subject: "for alice", text: "body for alice", sentAt: "2026-12-11T09:30:15.250Z" };
const BOB = { to: ["bob@example.com"], subject: "for bob", text: "body for bob", sentAt: "2026-12-11T09:30:15.250Z" };

describe("registerDevMailboxWith — the route", () => {
  it("answers GET ?to= with that address's messages as uncached JSON", async () => {
    const app = buildApp(await filledMailbox(), { kind: "armed" });
    expect(await observe(await app.request("/__dev/mail?to=alice@example.com", { headers: BEARER }))).toEqual({
      status: 200,
      type: "application/json",
      cacheControl: "no-store",
      body: JSON.stringify({ messages: [ALICE] }),
    });
  });

  it("answers every message without ?to=", async () => {
    const app = buildApp(await filledMailbox(), { kind: "armed" });
    expect(await (await app.request("/__dev/mail", { headers: BEARER })).json()).toEqual({ messages: [BOB, ALICE] });
  });

  it("answers on a custom path, and not on the default one", async () => {
    const app = buildApp(await filledMailbox(), { kind: "armed", options: { ...withToken, path: "/__dev/inbox" } });
    const custom = await app.request("/__dev/inbox?to=bob@example.com", { headers: BEARER });
    const fallback = await app.request("/__dev/mail", { headers: BEARER });
    expect([custom.status, await custom.json(), fallback.status]).toEqual([200, { messages: [BOB] }, 404]);
  });
});

const NOT_FOUND = { status: 404, type: "text/plain", cacheControl: null, body: "Not Found" };

describe("registerDevMailboxWith — the bearer token", () => {
  it("answers the configured token with the messages", async () => {
    const app = buildApp(await filledMailbox(), { kind: "armed" });
    const res = await app.request("/__dev/mail?to=bob@example.com", { headers: BEARER });
    expect([res.status, await res.json()]).toEqual([200, { messages: [BOB] }]);
  });

  it("reads the scheme in any case and past several spaces, as RFC 9110 has it", async () => {
    const app = buildApp(await filledMailbox(), { kind: "armed" });
    const res = await app.request("/__dev/mail?to=bob@example.com", { headers: { authorization: `bEARER   ${MAILBOX_TOKEN}` } });
    expect([res.status, await res.json()]).toEqual([200, { messages: [BOB] }]);
  });

  it("answers the configured token on a non-loopback host", async () => {
    const app = buildApp(await filledMailbox(), { kind: "armed" });
    const res = await app.request("http://192.168.1.5/__dev/mail?to=bob@example.com", { headers: BEARER });
    expect([res.status, await res.json()]).toEqual([200, { messages: [BOB] }]);
  });

  const refused: readonly { readonly name: string; readonly url: string; readonly headers: Record<string, string> }[] = [
    { name: "no authorization header", url: "/__dev/mail", headers: {} },
    { name: "a wrong token", url: "/__dev/mail", headers: { authorization: "Bearer wrong" } },
    { name: "a token one character longer", url: "/__dev/mail", headers: { authorization: `Bearer ${MAILBOX_TOKEN}x` } },
    { name: "the token under the Basic scheme", url: "/__dev/mail", headers: { authorization: `Basic ${MAILBOX_TOKEN}` } },
    { name: "the token after another credential", url: "/__dev/mail", headers: { authorization: `Basic x, Bearer ${MAILBOX_TOKEN}` } },
    { name: "the token followed by another word", url: "/__dev/mail", headers: { authorization: `Bearer ${MAILBOX_TOKEN} x` } },
    { name: "the token as a query value", url: `/__dev/mail?token=${MAILBOX_TOKEN}`, headers: {} },
  ];
  for (const { name, url, headers } of refused) {
    it(`answers ${name} as it answers an unmounted path`, async () => {
      const app = buildApp(await filledMailbox(), { kind: "armed" });
      const answered = { mail: await observe(await app.request(url, { headers })), nope: await observe(await app.request("/nope")) };
      expect(answered).toEqual({ mail: answered.nope, nope: NOT_FOUND });
    });
  }

  for (const configured of [undefined, ""]) {
    it(`answers any token as an unmounted path when the configured token is ${JSON.stringify(configured) ?? "undefined"}`, async () => {
      const app = buildApp(await filledMailbox(), { kind: "armed", options: { token: () => configured } });
      const answered = {
        bearer: await observe(await app.request("/__dev/mail", { headers: BEARER })),
        empty: await observe(await app.request("/__dev/mail", { headers: { authorization: "Bearer " } })),
        nope: await observe(await app.request("/nope")),
      };
      expect(answered).toEqual({ bearer: answered.nope, empty: answered.nope, nope: NOT_FOUND });
    });
  }
});

describe("registerDevMailboxWith — an app that does not mount it", () => {
  for (const mount of [{ kind: "none" }, { kind: "unarmed" }, { kind: "public" }] as const) {
    it(`answers GET /__dev/mail as it answers GET /nope, mount ${mount.kind}`, async () => {
      const app = buildApp(await filledMailbox(), mount);
      const answered = {
        mail: await observe(await app.request("/__dev/mail?to=alice@example.com", { headers: BEARER })),
        nope: await observe(await app.request("/nope")),
      };
      expect(answered).toEqual({ mail: answered.nope, nope: NOT_FOUND });
    });
  }

  for (const token of [false, true]) {
    it(`answers a POST to the path the same mounted or not, ${token ? "token-bearing" : "tokenless"}`, async () => {
      const headers = { ...BEARER, "content-type": "application/x-www-form-urlencoded", origin: "http://localhost" };
      const init = async (): Promise<RequestInit> => ({
        method: "POST",
        headers: token ? { ...headers, "x-csrf-token": await createCsrfToken(ring, "/__dev/mail") } : headers,
        body: "a=1",
      });
      const mounted = buildApp(await filledMailbox(), { kind: "armed" });
      const unmounted = buildApp(await filledMailbox(), { kind: "none" });
      const answered = {
        mounted: await observe(await mounted.request("/__dev/mail", await init())),
        unmounted: await observe(await unmounted.request("/__dev/mail", await init())),
      };
      expect(answered).toEqual({
        mounted: answered.unmounted,
        unmounted: token ? NOT_FOUND : { status: 403, type: null, cacheControl: null, body: "Forbidden" },
      });
    });
  }
});

describe("registerDevMailboxWith — the request log", () => {
  it("logs the path without the address the query names or the token", async () => {
    const records: LogRecord[] = [];
    const app = buildApp(await filledMailbox(), { kind: "armed" }, records);
    const res = await app.request("/__dev/mail?to=alice@example.com", { headers: BEARER });
    const completed = records.find((record) => record.message === "request.completed");
    const logged = JSON.stringify(records).toLowerCase();
    expect({
      status: res.status,
      path: completed?.data?.["path"],
      leaked: logged.includes("alice@example.com"),
      tokenLeaked: logged.includes(MAILBOX_TOKEN.toLowerCase()),
    }).toEqual({ status: 200, path: "/__dev/mail", leaked: false, tokenLeaked: false });
  });
});
