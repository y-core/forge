import { describe, expect, it } from "bun:test";

import type { Logger } from "../../../logging/types";
import { createTestContext, nullLogger } from "../../../testing/context";
import { captureLogs } from "../../../testing/logs";
import { HOSTILE_TEXT } from "../../web/web.fixture";
import type { AuthClient } from "../types";
import { authorizeUrl, createFakeIssuerStores, issuerRoutes, NOTES } from "./front.fixture";
import { createAuthIssuerJourney, deriveAuthClientReturn } from "./journey";
import { defineAuthIssuerRoutes } from "./routes";
import type { AuthIssuerRoutes, AuthIssuerStores } from "./types";

const UNKNOWN_CLIENT_ID = "01920000-0000-7000-8000-0000000000ff";

function counted(stores: AuthIssuerStores = createFakeIssuerStores()) {
  const reads: string[] = [];
  const wrapped: AuthIssuerStores = {
    ...stores,
    clients: {
      findById: (id) => {
        reads.push(id);
        return stores.clients.findById(id);
      },
    },
  };
  return { reads, stores: wrapped };
}

async function resolve(
  next: string,
  options: { clients?: readonly AuthClient[]; failing?: "clients"; routes?: AuthIssuerRoutes; logger?: Logger } = {},
) {
  const { reads, stores } = counted(createFakeIssuerStores(options.clients ?? [NOTES], [], options.failing ?? null));
  const logger = options.logger ?? nullLogger;
  const journey = createAuthIssuerJourney({ routes: options.routes ?? issuerRoutes, stores: () => stores, logger: () => logger });
  const client = await journey.resolveClient(createTestContext(new Request("https://auth.example.test/auth/signin")), next);
  return { client, reads: reads.length };
}

describe("createAuthIssuerJourney — a registered client with its exact redirect URI", () => {
  it("names the client and the origin it returns to, from one read", async () => {
    expect(await resolve(authorizeUrl())).toEqual({ client: { name: "Notes", origin: "https://notes.example.test" }, reads: 1 });
  });

  it("returns an administrator-chosen name verbatim, leaving escaping to the page that renders it", async () => {
    expect(await resolve(authorizeUrl(), { clients: [{ ...NOTES, name: HOSTILE_TEXT }] })).toEqual({
      client: { name: HOSTILE_TEXT, origin: "https://notes.example.test" },
      reads: 1,
    });
  });
});

describe("createAuthIssuerJourney — a request naming a client it cannot vouch for", () => {
  it.each([
    { label: "a spoofed client_id", next: authorizeUrl({ client_id: UNKNOWN_CLIENT_ID }) },
    { label: "an unregistered redirect_uri", next: authorizeUrl({ redirect_uri: "https://evil.example/auth/callback" }) },
    { label: "a trailing slash on the redirect_uri", next: authorizeUrl({ redirect_uri: "https://notes.example.test/auth/callback/" }) },
    { label: "an extra query on the redirect_uri", next: authorizeUrl({ redirect_uri: "https://notes.example.test/auth/callback?x=1" }) },
    { label: "an http redirect_uri", next: authorizeUrl({ redirect_uri: "http://notes.example.test/auth/callback" }) },
    { label: "an uppercase host on the redirect_uri", next: authorizeUrl({ redirect_uri: "https://NOTES.example.test/auth/callback" }) },
    { label: "a different path on the redirect_uri", next: authorizeUrl({ redirect_uri: "https://notes.example.test/auth/other" }) },
  ])("names nothing for $label, after the one read that judged it", async ({ next }) => {
    expect(await resolve(next)).toEqual({ client: null, reads: 1 });
  });

  it("names nothing for a disabled client", async () => {
    expect(await resolve(authorizeUrl(), { clients: [{ ...NOTES, disabledAt: 5 }] })).toEqual({ client: null, reads: 1 });
  });

  it("names nothing when the client store cannot be read, logging the failed read once", async () => {
    const logs = captureLogs();

    expect({ ...(await resolve(authorizeUrl(), { failing: "clients", logger: logs.logger })), records: logs.records }).toEqual({
      client: null,
      reads: 1,
      records: [
        expect.objectContaining({
          level: "error",
          message: "auth issuer journey client read failed",
          data: { code: "unavailable", operation: "clients.findById" },
        }),
      ],
    });
  });
});

describe("createAuthIssuerJourney — a return-to that is not this issuer's /authorize", () => {
  it.each([
    { label: "the sign-in page", next: "/auth/signin" },
    { label: "the sign-out page carrying a client_id", next: `/signout?client_id=${NOTES.id}` },
    { label: "a path below /authorize", next: "/authorize/x" },
    { label: "/authorize below another path", next: `/x${authorizeUrl()}` },
    { label: "another origin's /authorize", next: `https://evil.example${authorizeUrl()}` },
    { label: "an /authorize missing its state", next: authorizeUrl({ state: null }) },
    { label: "an /authorize repeating client_id", next: `${authorizeUrl()}&client_id=${NOTES.id}` },
    { label: "a value no URL parser accepts", next: "http://[" },
  ])("names nothing for $label, and reads no client", async ({ next }) => {
    expect(await resolve(next)).toEqual({ client: null, reads: 0 });
  });
});

describe("createAuthIssuerJourney — an issuer mounted under a base path", () => {
  const routes = defineAuthIssuerRoutes("/sso");

  it("resolves the mounted /sso/authorize", async () => {
    expect(await resolve(`/sso${authorizeUrl()}`, { routes })).toEqual({
      client: { name: "Notes", origin: "https://notes.example.test" },
      reads: 1,
    });
  });

  it("names nothing for the root /authorize it does not serve, and reads no client", async () => {
    expect(await resolve(authorizeUrl(), { routes })).toEqual({ client: null, reads: 0 });
  });
});

describe("deriveAuthClientReturn", () => {
  it.each([
    {
      label: "the origin of the only redirect URI",
      redirectUris: ["https://notes.example.test/auth/callback"],
      expected: "https://notes.example.test",
    },
    {
      label: "the first redirect URI's origin when two sit on different origins",
      redirectUris: ["https://a.example.test/cb", "https://b.example.test/cb"],
      expected: "https://a.example.test",
    },
    { label: "the port the first redirect URI names", redirectUris: ["https://a.example.test:8443/cb"], expected: "https://a.example.test:8443" },
  ])("links to $label", ({ redirectUris, expected }) => {
    expect(deriveAuthClientReturn({ ...NOTES, redirectUris })).toEqual({ name: "Notes", href: expected });
  });

  it.each([
    { label: "no redirect URI", redirectUris: [] },
    { label: "an http first redirect URI, though the second is https", redirectUris: ["http://a.example.test/cb", "https://b.example.test/cb"] },
    { label: "a first redirect URI no URL parser accepts", redirectUris: ["not a url"] },
  ])("links nowhere for $label", ({ redirectUris }) => {
    expect(deriveAuthClientReturn({ ...NOTES, redirectUris })).toBeNull();
  });
});

describe("createAuthIssuerJourney — resolveReturn", () => {
  async function returnFor(clientId: string, options: { clients?: readonly AuthClient[]; failing?: "clients"; logger?: Logger } = {}) {
    const { reads, stores } = counted(createFakeIssuerStores(options.clients ?? [NOTES], [], options.failing ?? null));
    const logger = options.logger ?? nullLogger;
    const journey = createAuthIssuerJourney({ routes: issuerRoutes, stores: () => stores, logger: () => logger });
    const returnTo = await journey.resolveReturn(createTestContext(new Request("https://auth.example.test/account")), clientId);
    return { returnTo, reads };
  }

  it("links an enabled client back to its first redirect URI's origin, from one read", async () => {
    expect(await returnFor(NOTES.id)).toEqual({ returnTo: { name: "Notes", href: "https://notes.example.test" }, reads: [NOTES.id] });
  });

  it.each([
    { label: "a disabled client", clientId: NOTES.id, clients: [{ ...NOTES, disabledAt: 5 }] },
    { label: "an unknown client", clientId: UNKNOWN_CLIENT_ID, clients: [NOTES] },
  ])("links nowhere for $label, after the one read that judged it", async ({ clientId, clients }) => {
    expect(await returnFor(clientId, { clients })).toEqual({ returnTo: null, reads: [clientId] });
  });

  it("links nowhere for an id that is no UUID", async () => {
    expect((await returnFor("notes")).returnTo).toBeNull();
  });

  it("links nowhere when the client store cannot be read, logging the failed read once", async () => {
    const logs = captureLogs();

    expect({ ...(await returnFor(NOTES.id, { failing: "clients", logger: logs.logger })), records: logs.records }).toEqual({
      returnTo: null,
      reads: [NOTES.id],
      records: [
        expect.objectContaining({
          level: "error",
          message: "auth issuer journey client read failed",
          data: { code: "unavailable", operation: "clients.findById" },
        }),
      ],
    });
  });
});
