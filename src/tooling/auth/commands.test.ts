import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { verifyClientSecret } from "../../auth/clients/secret";
import type { TestD1 } from "../../testing/d1/bun";
import { cfRefusal, REMOTE_ENV } from "../db/db.fixture";
import {
  authHostRoot,
  authIo,
  clientSlots,
  everythingPrinted,
  localSecret,
  openIssuerD1,
  relyingAppRoot,
  removeAuthRoots,
  runAuth,
} from "./auth.fixture";
import { createAuthCommands } from "./commands";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/;
const REDIRECT = "https://notes.devbox.test:8443/auth/callback";
const SIGNED_OUT = "https://notes.devbox.test:8443/";

let d1: TestD1;

beforeAll(async () => {
  d1 = await openIssuerD1();
});

afterAll(async () => {
  await d1.dispose();
  removeAuthRoots();
});

afterEach(() => d1.reset());

function addArgv(host: string, app: string, ...extra: string[]): string[] {
  return [
    "client",
    "add",
    "notes",
    "--root",
    host,
    "--app",
    app,
    "--name",
    "Notes",
    "--redirect-uri",
    REDIRECT,
    "--post-logout-uri",
    SIGNED_OUT,
    ...extra,
  ];
}

function sentSecret(io: ReturnType<typeof authIo>): { script: string; value: string } | undefined {
  const call = io.restCalls.find((recorded) => recorded.method === "PATCH" && recorded.url.includes("/workers/scripts/"));
  if (call === undefined) return undefined;
  const script = /\/workers\/scripts\/([^/]+)\//.exec(call.url)?.[1] ?? "";
  const match = /"AUTH_CLIENT_SECRET"[^}]*?"text"\s*:\s*"([^"]+)"|"name"\s*:\s*"AUTH_CLIENT_SECRET"[^}]*?"text"\s*:\s*"([^"]+)"/.exec(
    call.body ?? "",
  );
  return { script, value: match?.[1] ?? match?.[2] ?? "" };
}

describe("createAuthCommands()", () => {
  it("mounts add, rotate and disable under client", () => {
    const client = createAuthCommands().commands.find((command) => command.name === "client");
    expect(client?.commands.map((command) => command.name)).toEqual(["add", "rotate", "disable"]);
  });
});

describe("forge auth client add", () => {
  it("registers the client locally, sets its secret in the app's provided.json and prints the id, never the secret", async () => {
    const io = authIo(d1);
    const app = relyingAppRoot();

    const cli = await runAuth(io, addArgv(authHostRoot(), app));

    expect(cli.code).toBeNull();
    const secret = localSecret(app) ?? "";
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await verifyClientSecret(secret, await clientSlots(d1, "notes"))).ok).toBe(true);
    const printed = everythingPrinted(io, cli);
    expect(printed).not.toContain(secret);
    const [row] = await d1.rows<{ id: number[] }>("SELECT id FROM auth_clients");
    const id = cli.out.join("\n").match(UUID)?.[0];
    expect(id).toBeDefined();
    expect((row?.id ?? []).map((byte) => byte.toString(16).padStart(2, "0")).join("")).toBe((id ?? "").replaceAll("-", ""));
    expect(printed).toContain("set AUTH_CLIENT_SECRET in .forge/secrets/provided.json");
    expect(printed).toContain(`clientId: "${id}"`);
  });

  it("prints one JSON document under --json, naming the client and the secret's name only", async () => {
    const io = authIo(d1);
    const app = relyingAppRoot();

    const cli = await runAuth(io, addArgv(authHostRoot(), app, "--json"));

    expect(cli.out).toHaveLength(1);
    const report = JSON.parse(cli.out[0] ?? "") as { target: string; added: { id: string; slug: string; redirectUris: string[] }; secret: string };
    expect(report).toMatchObject({ target: "local", added: { slug: "notes", redirectUris: [REDIRECT] }, secret: "AUTH_CLIENT_SECRET" });
    expect(report.added.id).toMatch(UUID);
    expect(cli.out[0]).not.toContain(localSecret(app) ?? "unset");
  });

  for (const [what, uri, reason] of [
    ["an http redirect URI", "http://notes.devbox.test:8443/auth/callback", "is not https"],
    ["a localhost http redirect URI", "http://localhost:8787/auth/callback", "is not https"],
    ["a redirect URI with a fragment", `${REDIRECT}#x`, "without a fragment"],
  ] as const) {
    it(`refuses ${what} before anything is written`, async () => {
      const io = authIo(d1);
      const app = relyingAppRoot();

      const cli = await runAuth(io, ["client", "add", "notes", "--root", authHostRoot(), "--app", app, "--name", "Notes", "--redirect-uri", uri]);

      expect(cli.code).toBe(1);
      expect(cli.err.join("\n")).toContain(reason);
      expect(await d1.rows("SELECT slug FROM auth_clients")).toEqual([]);
      expect(existsSync(join(app, ".forge", "secrets", "provided.json"))).toBe(false);
    });
  }

  it("refuses an app that declares no AUTH_CLIENT_SECRET, before the auth host's database is touched", async () => {
    const io = authIo(d1);

    const cli = await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(false)));

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("declares no provided secret AUTH_CLIENT_SECRET");
    expect(await d1.rows("SELECT slug FROM auth_clients")).toEqual([]);
  });

  it("refuses a slug already registered, leaving the app's secret as it was", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    await runAuth(io, addArgv(host, app));
    const first = localSecret(app);

    const cli = await runAuth(io, addArgv(host, app));

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("already holds client notes");
    expect(localSecret(app)).toBe(first);
  });

  it("refuses the standby database, which has no app secret to pair with", async () => {
    const cli = await runAuth(authIo(d1), addArgv(authHostRoot(), relyingAppRoot(), "--target", "standby"));

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("standby has no app secret to pair it with");
  });

  it("registers on the deployed database over the D1 REST API and sets the secret on the app's Worker, never printing it", async () => {
    const io = authIo(d1);

    const cli = await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(), "--target", "remote"));

    expect(cli.code).toBeNull();
    const sent = sentSecret(io);
    expect(sent?.script).toBe("notes");
    const secret = sent?.value ?? "";
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await verifyClientSecret(secret, await clientSlots(d1, "notes"))).ok).toBe(true);
    expect(everythingPrinted(io, cli)).not.toContain(secret);
    expect(cli.out.join("\n")).toContain("set AUTH_CLIENT_SECRET on notes");
  });

  it("sets the secret on the named environment's Worker under --app-env", async () => {
    const io = authIo(d1);

    await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(), "--target", "remote", "--app-env", "staging"));

    expect(sentSecret(io)?.script).toBe("notes-staging");
  });

  it("refuses a deployed target inside a workspace before the database is touched", async () => {
    const io = authIo(d1, { ...REMOTE_ENV, IS_SANDBOX: "1" });

    const cli = await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(), "--target", "remote"));

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("never from a workspace");
    expect(io.restCalls).toEqual([]);
  });
});

describe("forge auth client rotate", () => {
  it("prints a client name read from D1 with its control characters spelled out, so an admin-set name cannot drive the operator's terminal", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    await runAuth(io, addArgv(host, app));
    await d1.binding.prepare("UPDATE auth_clients SET name = ? WHERE slug = 'notes'").bind("Notes\u001B]52;c;b3duZWQ=\u0007").run();

    const cli = await runAuth(io, ["client", "rotate", "notes", "--root", host, "--app", app]);

    expect(cli.code).toBeNull();
    expect(cli.out.join("\n")).not.toContain("\u001B");
    expect(cli.out.join("\n")).toContain("\nclient notes (Notes\\u001b]52;c;b3duZWQ=\\u0007)\n");
  });

  it("keeps the previous secret valid beside the new one, and sets the new one on the app without printing either", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    await runAuth(io, addArgv(host, app));
    const before = localSecret(app) ?? "";

    const cli = await runAuth(io, ["client", "rotate", "notes", "--root", host, "--app", app]);

    expect(cli.code).toBeNull();
    const after = localSecret(app) ?? "";
    expect(after).not.toBe(before);
    const slots = await clientSlots(d1, "notes");
    expect(await verifyClientSecret(after, slots)).toMatchObject({ ok: true, data: "current" });
    expect(await verifyClientSecret(before, slots)).toMatchObject({ ok: true, data: "previous" });
    const printed = everythingPrinted(io, cli);
    expect(printed).not.toContain(after);
    expect(printed).not.toContain(before);
    expect(printed).toContain("forge auth client rotate notes --retire-previous");
  });

  it("refuses a second rotation while the previous secret is still accepted", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    await runAuth(io, addArgv(host, app));
    await runAuth(io, ["client", "rotate", "notes", "--root", host, "--app", app]);
    const held = localSecret(app);

    const cli = await runAuth(io, ["client", "rotate", "notes", "--root", host, "--app", app]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("still accepts its previous secret");
    expect(localSecret(app)).toBe(held);
  });

  it("stops accepting the previous secret under --retire-previous, setting nothing on the app", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    await runAuth(io, addArgv(host, app));
    const before = localSecret(app) ?? "";
    await runAuth(io, ["client", "rotate", "notes", "--root", host, "--app", app]);
    const after = localSecret(app) ?? "";

    const cli = await runAuth(io, ["client", "rotate", "notes", "--root", host, "--retire-previous", "--yes"]);

    expect(cli.code).toBeNull();
    const slots = await clientSlots(d1, "notes");
    expect(slots.previousSecretHash).toBeNull();
    expect(await verifyClientSecret(before, slots)).toMatchObject({ ok: false, error: "mismatch" });
    expect(await verifyClientSecret(after, slots)).toMatchObject({ ok: true, data: "current" });
    expect(localSecret(app)).toBe(after);
  });

  it("names the recovery when the new secret cannot be set after the rotation, the app's secret staying valid", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    await runAuth(io, addArgv(host, app, "--target", "remote"));
    const held = sentSecret(io)?.value ?? "";
    io.restRules.unshift({ match: (url) => url.includes("/workers/scripts/"), reply: () => cfRefusal(10000, "Authentication error", 403) });

    const cli = await runAuth(io, ["client", "rotate", "notes", "--root", host, "--app", app, "--target", "remote"]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("was rotated on app-db (remote), but its new secret was not set on the app");
    expect(await verifyClientSecret(held, await clientSlots(d1, "notes"))).toMatchObject({ ok: true, data: "previous" });
  });

  it("refuses a client the database does not hold", async () => {
    const cli = await runAuth(authIo(d1), ["client", "rotate", "ghost", "--root", authHostRoot(), "--app", relyingAppRoot()]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("holds no client ghost");
  });
});

describe("forge auth client disable", () => {
  it("stamps disabled_at with the run's clock and reports the client disabled", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    await runAuth(io, addArgv(host, relyingAppRoot()));

    const cli = await runAuth(io, ["client", "disable", "notes", "--root", host, "--yes"]);

    expect(cli.code).toBeNull();
    expect((await clientSlots(d1, "notes")).disabledAt).toBe(io.now().getTime());
    expect(cli.out.join("\n")).toContain("client notes (Notes), disabled");
  });

  it("asks first, refusing with no terminal to confirm at and leaving the client enabled", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    await runAuth(io, addArgv(host, relyingAppRoot()));

    const cli = await runAuth(io, ["client", "disable", "notes", "--root", host]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("Refusing to disable notes on app-db (local) without a terminal to confirm at");
    expect((await clientSlots(d1, "notes")).disabledAt).toBeNull();
  });
});
