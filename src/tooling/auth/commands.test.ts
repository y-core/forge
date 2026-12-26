import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";

import { hashClientSecret, verifyClientSecret } from "../../auth/clients/secret";
import { convertBytesToUuid } from "../../storage/db/uuid";
import type { TestD1 } from "../../testing/d1/bun";
import { deriveRecoveryCodes } from "../../testing/totp";
import { cfEnvelope, cfRefusal, REMOTE_ENV } from "../db/db.fixture";
import type { FakeRestCall } from "../db/db.fixture";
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
  testsAuthHostRoot,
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

function secretWrites(io: ReturnType<typeof authIo>): FakeRestCall[] {
  return io.restCalls.filter((call) => call.method !== "GET" && call.url.includes("/workers/scripts/"));
}

function d1Queries(io: ReturnType<typeof authIo>): FakeRestCall[] {
  return io.restCalls.filter((call) => call.url.includes("/d1/database/"));
}

function holding(...names: string[]): () => Response {
  return () => cfEnvelope(names.map((name) => ({ name, type: "secret_text" })));
}

function answerSecretNames(io: ReturnType<typeof authIo>, worker: string, answer: () => Response): void {
  io.restRules.unshift({
    match: (url, init) => (init?.method ?? "GET") === "GET" && new URL(url).pathname.endsWith(`/workers/scripts/${worker}/secrets`),
    reply: answer,
  });
}

describe("createAuthCommands()", () => {
  it("mounts add, update, grant, rotate and disable under client, and add under user", () => {
    const groups = createAuthCommands().commands.map((group) => [group.name, group.commands.map((command) => command.name)]);
    expect(groups).toEqual([
      ["client", ["add", "update", "grant", "rotate", "disable"]],
      ["user", ["add"]],
    ]);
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
    expect(cli.out.join("\n")).toContain(
      ["configure the app, in its createAuthRelying options:", `  clientId: "${id}"`, "  clientSecret: (env) => env.AUTH_CLIENT_SECRET"].join("\n"),
    );
    expect(cli.out.join("\n").split("\n")[0]).toBe("added notes on app-db (local)");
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
    ["a redirect URI with a fragment", `${REDIRECT}#x`, "with no fragment"],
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

  it.each([
    {
      name: "with no policy flag, as invite only",
      extra: [],
      columns: [{ access_policy: "invite", default_role: null }],
      line: "  access: invite only",
    },
    {
      name: "as open under --policy open --default-role member",
      extra: ["--policy", "open", "--default-role", "member"],
      columns: [{ access_policy: "open", default_role: "member" }],
      line: "  access: open, granting member on first sign-in",
    },
  ])("registers the client $name, printing who may sign in", async ({ extra, columns, line }) => {
    const io = authIo(d1);
    const cli = await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(), ...extra));
    expect([
      cli.code,
      await d1.rows("SELECT access_policy, default_role FROM auth_clients"),
      cli.out.join("\n").split("\n").includes(line),
    ]).toEqual([null, columns, true]);
  });

  it("reports an open client's access under --json", async () => {
    const cli = await runAuth(authIo(d1), addArgv(authHostRoot(), relyingAppRoot(), "--policy", "open", "--default-role", "member", "--json"));
    const report = JSON.parse(cli.out[0] ?? "") as { added: { access: unknown } };
    expect(report.added.access).toEqual({ policy: "open", defaultRole: "member" });
  });

  it.each([
    ["--policy open with no --default-role", ["--policy", "open"], "--policy open needs --default-role"],
    ["--default-role beside the default invite policy", ["--default-role", "member"], "--default-role is granted only by an open client"],
    [
      "--default-role beside --policy invite",
      ["--policy", "invite", "--default-role", "member"],
      "--default-role is granted only by an open client",
    ],
    ["an uppercase --default-role", ["--policy", "open", "--default-role", "Admin"], '--default-role "Admin" is not a role'],
    ["a --policy neither open nor invite", ["--policy", "public"], '--policy "public" is neither open nor invite'],
  ])("refuses %s before anything is written", async (_name, extra, reason) => {
    const io = authIo(d1);
    const app = relyingAppRoot();
    const cli = await runAuth(io, addArgv(authHostRoot(), app, ...extra));
    expect([
      cli.code,
      cli.err.join("\n").includes(reason),
      await d1.rows("SELECT slug FROM auth_clients"),
      existsSync(join(app, ".forge", "secrets", "provided.json")),
    ]).toEqual([1, true, [], false]);
  });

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

    await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(), "--target", "remote", "--env", "staging", "--app-env", "staging"));

    expect(sentSecret(io)?.script).toBe("notes-staging");
  });

  it.each([
    { flags: ["--env", "staging"], refusal: "--env staging registers the client on the auth host's staging database, and without --app-env" },
    { flags: ["--app-env", "staging"], refusal: "--app-env staging sets the secret on the app's staging Worker, and without --env" },
  ])("refuses --target remote with only $flags, before any request is sent", async ({ flags, refusal }) => {
    const io = authIo(d1);

    const cli = await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(), "--target", "remote", ...flags));

    expect([cli.code, cli.err.join("\n").includes(refusal), io.restCalls, await d1.rows("SELECT slug FROM auth_clients")]).toEqual([
      1,
      true,
      [],
      [],
    ]);
  });

  it("registers with --env and no --app-env under --target local, which sets no deployed Worker's secret", async () => {
    const io = authIo(d1);
    const app = relyingAppRoot();

    const cli = await runAuth(io, addArgv(authHostRoot(), app, "--env", "staging"));

    expect(cli.code).toBeNull();
    expect((await verifyClientSecret(localSecret(app) ?? "", await clientSlots(d1, "notes"))).ok).toBe(true);
    expect(io.restCalls).toEqual([]);
  });

  it("refuses --app-env under --target local, registering nothing", async () => {
    const io = authIo(d1);
    const app = relyingAppRoot();

    const cli = await runAuth(io, addArgv(authHostRoot(), app, "--env", "staging", "--app-env", "staging"));

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("--app-env names a deployed Worker, so it needs --target remote");
    expect(await d1.rows("SELECT slug FROM auth_clients")).toEqual([]);
    expect(existsSync(join(app, ".forge", "secrets", "provided.json"))).toBe(false);
  });

  it.each([
    { appEnv: "stagign", refusal: "--app-env stagign is not an environment" },
    { appEnv: "dev", refusal: "--app-env dev is served only by `forge cf dev` and never deployed" },
    { appEnv: "test", refusal: "--app-env test is served only by `forge cf dev --tests` and never deployed" },
  ])("refuses --app-env $appEnv, which names no deployed Worker of the app, before any request is sent", async ({ appEnv, refusal }) => {
    const io = authIo(d1);

    const cli = await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(), "--target", "remote", "--env", "staging", "--app-env", appEnv));

    expect([cli.code, cli.err.join("\n").includes(refusal), io.restCalls, await d1.rows("SELECT slug FROM auth_clients")]).toEqual([
      1,
      true,
      [],
      [],
    ]);
  });

  it.each([
    {
      what: "the app's Worker holds the secret",
      flags: [],
      worker: "notes",
      answer: holding("AUTH_CLIENT_SECRET"),
      refusal: "notes already holds AUTH_CLIENT_SECRET",
    },
    {
      what: "the app's staging Worker holds the secret",
      flags: ["--env", "staging", "--app-env", "staging"],
      worker: "notes-staging",
      answer: holding("AUTH_CLIENT_SECRET"),
      refusal: "notes-staging already holds AUTH_CLIENT_SECRET",
    },
    {
      what: "reading the Worker's secret names fails",
      flags: [],
      worker: "notes",
      answer: () => cfRefusal(10000, "Authentication error", 403),
      refusal: "reading the secret names of notes failed",
    },
  ])("refuses a remote add when $what, registering nothing and setting nothing", async ({ flags, worker, answer, refusal }) => {
    const io = authIo(d1);
    answerSecretNames(io, worker, answer);

    const cli = await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(), "--target", "remote", ...flags));

    expect([
      cli.code,
      cli.err.join("\n").includes(refusal),
      secretWrites(io),
      d1Queries(io),
      await d1.rows("SELECT slug FROM auth_clients"),
    ]).toEqual([1, true, [], [], []]);
  });

  it.each([
    { what: "the app's Worker holds only other secrets", flags: [], worker: "notes", answer: holding("OTHER_KEY"), written: "notes" },
    {
      what: "the app's Worker is not deployed yet",
      flags: [],
      worker: "notes",
      answer: () => cfRefusal(10007, "workers.api.error.script_not_found", 404),
      written: "notes",
    },
    {
      what: "only the app's top-level Worker holds the secret, under --app-env staging",
      flags: ["--env", "staging", "--app-env", "staging"],
      worker: "notes",
      answer: holding("AUTH_CLIENT_SECRET"),
      written: "notes-staging",
    },
  ])("registers on a remote add when $what, setting the secret once", async ({ flags, worker, answer, written }) => {
    const io = authIo(d1);
    answerSecretNames(io, worker, answer);

    const cli = await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(), "--target", "remote", ...flags));

    expect(cli.code).toBeNull();
    expect(secretWrites(io).map((call) => /\/workers\/scripts\/([^/]+)\//.exec(call.url)?.[1])).toEqual([written]);
    expect((await verifyClientSecret(sentSecret(io)?.value ?? "", await clientSlots(d1, "notes"))).ok).toBe(true);
  });

  it("names deleting the Worker's secret as the recovery when registering fails after a remote add set it", async () => {
    const io = authIo(d1);
    io.restRules.unshift({
      match: (url, init) => new URL(url).pathname.endsWith("/query") && String(init?.body).includes("INSERT INTO auth_clients"),
      reply: () => cfRefusal(7500, "internal error", 500),
    });

    const cli = await runAuth(io, addArgv(authHostRoot(), relyingAppRoot(), "--target", "remote"));

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(
      "The same add refuses while notes holds AUTH_CLIENT_SECRET: delete it there in the Cloudflare dashboard, then run the add again",
    );
    expect(sentSecret(io)?.script).toBe("notes");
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
    expect(cli.out.join("\n").split("\n")[0]).toBe("rotated notes on app-db (local); its previous secret stays valid");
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

  it("refuses --app-env naming no environment of the app before the database is touched, the client keeping its secret", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    await runAuth(io, addArgv(host, app, "--target", "remote", "--env", "staging", "--app-env", "staging"));
    const held = sentSecret(io)?.value ?? "";
    const sentBefore = io.restCalls.length;

    const cli = await runAuth(io, [
      "client",
      "rotate",
      "notes",
      "--root",
      host,
      "--app",
      app,
      "--target",
      "remote",
      "--env",
      "staging",
      "--app-env",
      "stagign",
    ]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("--app-env stagign is not an environment");
    expect(io.restCalls.slice(sentBefore)).toEqual([]);
    const slots = await clientSlots(d1, "notes");
    expect([await verifyClientSecret(held, slots), slots.previousSecretHash]).toEqual([{ ok: true, data: "current" }, null]);
  });

  it("refuses a remote rotate with --env and no --app-env before any request is sent, the client keeping its secret", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    await runAuth(io, addArgv(host, app, "--target", "remote", "--env", "staging", "--app-env", "staging"));
    const held = sentSecret(io)?.value ?? "";
    const sentBefore = io.restCalls.length;

    const cli = await runAuth(io, ["client", "rotate", "notes", "--root", host, "--app", app, "--target", "remote", "--env", "staging"]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("without --app-env its secret would be set on the app's top-level Worker");
    expect(io.restCalls.slice(sentBefore)).toEqual([]);
    expect(await verifyClientSecret(held, await clientSlots(d1, "notes"))).toEqual({ ok: true, data: "current" });
  });

  it("asks before retiring, refusing with no terminal to confirm at and keeping both secrets valid", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    await runAuth(io, addArgv(host, app));
    const before = localSecret(app) ?? "";
    await runAuth(io, ["client", "rotate", "notes", "--root", host, "--app", app]);

    const cli = await runAuth(io, ["client", "rotate", "notes", "--root", host, "--retire-previous"]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("without a terminal to confirm at");
    expect(await verifyClientSecret(before, await clientSlots(d1, "notes"))).toMatchObject({ ok: true, data: "previous" });
  });

  it("says in its help that only --retire-previous asks first", () => {
    const rotate = createAuthCommands()
      .commands.find((group) => group.name === "client")
      ?.commands.find((command) => command.name === "rotate");
    expect(rotate?.description).toEndWith("With --retire-previous, stop accepting the previous secret instead, asking first");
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

describe("forge auth client update", () => {
  const MOVED = "https://notes.localhost:8787/auth/callback";
  const MOVED_OUT = "https://notes.localhost:8787/";
  const ROW = "SELECT redirect_uris, post_logout_uris, access_policy, default_role FROM auth_clients";

  async function registered(): Promise<{ io: ReturnType<typeof authIo>; host: string; app: string; id: string }> {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    const added = await runAuth(io, addArgv(host, app));
    return { io, host, app, id: added.out.join("\n").match(UUID)?.[0] ?? "" };
  }

  const update = (io: ReturnType<typeof authIo>, host: string, ...argv: string[]) => runAuth(io, ["client", "update", ...argv, "--root", host]);
  const stored = (uris: { redirect: string[]; out: string[] }, access: { policy: string; role: string | null }) => [
    {
      redirect_uris: JSON.stringify(uris.redirect),
      post_logout_uris: JSON.stringify(uris.out),
      access_policy: access.policy,
      default_role: access.role,
    },
  ];
  const printed = (id: string, redirect: string, out: string, access: string, disabled = "", roles = "any") => [
    "updated notes on app-db (local)",
    `client notes (Notes)${disabled}`,
    `  client id: ${id}`,
    `  redirect URIs: ${redirect}`,
    `  post-logout URIs: ${out}`,
    `  access: ${access}`,
    `  roles: ${roles}`,
  ];

  it("replaces both URI lists, keeping the id bytes, the secret and the app's provided.json, and prints the new URIs and no secret", async () => {
    const { io, host, app, id } = await registered();
    const provided = join(app, ".forge", "secrets", "provided.json");
    const [{ id: bytes } = { id: [] }] = await d1.rows<{ id: number[] }>("SELECT id FROM auth_clients");
    const file = readFileSync(provided);
    const secret = localSecret(app) ?? "";

    const cli = await update(io, host, "notes", "--redirect-uri", MOVED, "--post-logout-uri", MOVED_OUT);

    expect(cli.code).toBeNull();
    expect(await d1.rows(ROW)).toEqual(stored({ redirect: [MOVED], out: [MOVED_OUT] }, { policy: "invite", role: null }));
    expect((await d1.rows<{ id: number[] }>("SELECT id FROM auth_clients"))[0]?.id).toEqual(bytes);
    expect(await verifyClientSecret(secret, await clientSlots(d1, "notes"))).toMatchObject({ ok: true, data: "current" });
    expect(readFileSync(provided).equals(file)).toBe(true);
    expect(cli.out.join("\n").split("\n")).toEqual(printed(id, MOVED, MOVED_OUT, "invite only"));
    expect(everythingPrinted(io, cli)).not.toContain(secret);
  });

  it("clears the post-logout list when only --redirect-uri is named, as add takes the lists whole", async () => {
    const { io, host, id } = await registered();

    const cli = await update(io, host, "notes", "--redirect-uri", MOVED);

    expect([cli.code, await d1.rows(ROW), cli.out.join("\n").split("\n")]).toEqual([
      null,
      stored({ redirect: [MOVED], out: [] }, { policy: "invite", role: null }),
      printed(id, MOVED, "none", "invite only"),
    ]);
  });

  it("replaces only the access when no URI is named, and --policy invite clears the default role", async () => {
    const { io, host, id } = await registered();
    const kept = { redirect: [REDIRECT], out: [SIGNED_OUT] };

    const opened = await update(io, host, "notes", "--policy", "open", "--default-role", "member");
    const openRow = await d1.rows(ROW);
    const invited = await update(io, host, "notes", "--policy", "invite");

    expect([opened.code, openRow, opened.out.join("\n").split("\n")]).toEqual([
      null,
      stored(kept, { policy: "open", role: "member" }),
      printed(id, REDIRECT, SIGNED_OUT, "open, granting member on first sign-in"),
    ]);
    expect([invited.code, await d1.rows(ROW), invited.out.join("\n").split("\n")]).toEqual([
      null,
      stored(kept, { policy: "invite", role: null }),
      printed(id, REDIRECT, SIGNED_OUT, "invite only"),
    ]);
  });

  it("replaces the URIs and the access in one call", async () => {
    const { io, host, id } = await registered();

    const cli = await update(
      io,
      host,
      "notes",
      "--redirect-uri",
      MOVED,
      "--post-logout-uri",
      MOVED_OUT,
      "--policy",
      "open",
      "--default-role",
      "member",
    );

    expect([cli.code, await d1.rows(ROW), cli.out.join("\n").split("\n")]).toEqual([
      null,
      stored({ redirect: [MOVED], out: [MOVED_OUT] }, { policy: "open", role: "member" }),
      printed(id, MOVED, MOVED_OUT, "open, granting member on first sign-in"),
    ]);
  });

  it("prints one JSON document under --json, naming the target, the database and the updated client", async () => {
    const { io, host, id } = await registered();

    const cli = await update(io, host, "notes", "--redirect-uri", MOVED, "--json");

    expect(cli.out.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        target: "local",
        database: "app-db",
        updated: {
          id,
          slug: "notes",
          name: "Notes",
          redirectUris: [MOVED],
          postLogoutUris: [],
          disabled: false,
          previousSecretValid: false,
          access: { policy: "invite" },
          roles: [],
        },
      },
    ]);
  });

  it("updates a disabled client, leaving it disabled and saying so", async () => {
    const { io, host, id } = await registered();
    await runAuth(io, ["client", "disable", "notes", "--root", host, "--yes"]);
    const { disabledAt } = await clientSlots(d1, "notes");

    const cli = await update(io, host, "notes", "--redirect-uri", MOVED);

    expect([cli.code, (await clientSlots(d1, "notes")).disabledAt, cli.out.join("\n").split("\n")]).toEqual([
      null,
      disabledAt,
      printed(id, MOVED, "none", "invite only", ", disabled"),
    ]);
  });

  const ELEVEN = Array.from({ length: 11 }, (_, i) => ["--redirect-uri", `https://notes.localhost:8787/cb/${i}`]).flat();

  it.each([
    {
      name: "an http redirect URI",
      argv: ["notes", "--redirect-uri", "http://notes.localhost:8787/auth/callback"],
      reason: "--redirect-uri http://notes.localhost:8787/auth/callback is not https",
    },
    {
      name: "a redirect URI with a fragment",
      argv: ["notes", "--redirect-uri", `${MOVED}#x`],
      reason: `--redirect-uri ${MOVED}#x is not written as https://host/path with no fragment, userinfo, space or backslash`,
    },
    {
      name: "a post-logout URI with userinfo",
      argv: ["notes", "--redirect-uri", MOVED, "--post-logout-uri", "https://op@notes.localhost:8787/"],
      reason:
        "--post-logout-uri https://op@notes.localhost:8787/ is not written as https://host/path with no fragment, userinfo, space or backslash",
    },
    {
      name: "a redirect URI named twice",
      argv: ["notes", "--redirect-uri", MOVED, "--redirect-uri", MOVED],
      reason: `--redirect-uri ${MOVED} is named twice`,
    },
    { name: "eleven redirect URIs", argv: ["notes", ...ELEVEN], reason: "name at most 10 --redirect-uris; 11 were named" },
    { name: "--post-logout-uri alone", argv: ["notes", "--post-logout-uri", MOVED_OUT], reason: "name at least one --redirect-uri" },
    { name: "no flag at all", argv: ["notes"], reason: "`forge auth client update notes` changes nothing without one" },
    {
      name: "--default-role without --policy",
      argv: ["notes", "--redirect-uri", MOVED, "--default-role", "member"],
      reason: "--default-role is granted only by an open client; pass it with --policy open",
    },
    { name: "--policy open without a role", argv: ["notes", "--policy", "open"], reason: "--policy open needs --default-role" },
    {
      name: "--policy invite with a role",
      argv: ["notes", "--policy", "invite", "--default-role", "member"],
      reason: "--default-role is granted only by an open client; drop it, or pass --policy open",
    },
    { name: "a policy neither open nor invite", argv: ["notes", "--policy", "public"], reason: '--policy "public" is neither open nor invite' },
    { name: "an uppercase role", argv: ["notes", "--policy", "open", "--default-role", "Admin"], reason: '--default-role "Admin" is not a role' },
    { name: "an uppercase --role", argv: ["notes", "--role", "Admin"], reason: '--role "Admin" is not a role: 1 to 32 lowercase letters' },
    { name: "a role named twice", argv: ["notes", "--role", "admin", "--role", "admin"], reason: '--role "admin" is named twice' },
    {
      name: "more roles than a client lists",
      argv: ["notes", ...Array.from({ length: 21 }, (_, i) => ["--role", `role-${i}`]).flat()],
      reason: "name at most 20 --roles; 21 were named",
    },
    {
      name: "--any-role beside --role",
      argv: ["notes", "--any-role", "--role", "admin"],
      reason: "--any-role empties the list of roles; drop it, or drop --role",
    },
    {
      name: "a default role the new list leaves out",
      argv: ["notes", "--role", "admin", "--policy", "open", "--default-role", "member"],
      reason: '--default-role "member" is not a role the client lists: admin',
    },
    { name: "a slug that is not one", argv: ["Notes", "--redirect-uri", MOVED], reason: '"Notes" is not a client slug' },
    {
      name: "a slug the database does not hold",
      argv: ["ghost", "--redirect-uri", MOVED],
      reason: "app-db (local) holds no client ghost; register it with `forge auth client add ghost`",
    },
  ])("refuses $name, leaving the client row as it was", async ({ argv, reason }) => {
    const { io, host } = await registered();
    const before = await d1.rows("SELECT * FROM auth_clients");

    const cli = await update(io, host, ...argv);

    expect([cli.code, cli.err.join("\n").includes(reason), await d1.rows("SELECT * FROM auth_clients")]).toEqual([1, true, before]);
  });

  const ROLES = "SELECT default_role, roles FROM auth_clients";

  it("sets the roles the client knows, printing them, and --any-role empties the list", async () => {
    const { io, host, id } = await registered();
    const set = await update(io, host, "notes", "--role", "admin", "--role", "member");
    const listed = await d1.rows(ROLES);
    const emptied = await update(io, host, "notes", "--any-role");
    expect([set.code, listed, set.out.join("\n").split("\n")]).toEqual([
      null,
      [{ default_role: null, roles: '["admin","member"]' }],
      printed(id, REDIRECT, SIGNED_OUT, "invite only", "", "admin, member"),
    ]);
    expect([emptied.code, await d1.rows(ROLES)]).toEqual([null, [{ default_role: null, roles: "[]" }]]);
  });

  it.each([
    { name: "a list first where only the new one holds the default role", held: ["reader"], roles: ["editor", "reader"], role: "editor" },
    { name: "a default role first where only it frees the one left out", held: ["editor", "reader"], roles: ["reader"], role: "reader" },
  ])("replaces the roles and the default role in one call, $name", async ({ held, roles, role }) => {
    const { io, host } = await registered();
    const named = (list: readonly string[]) => list.flatMap((each) => ["--role", each]);
    const from = held[0] ?? "";
    expect((await update(io, host, "notes", ...named(held), "--policy", "open", "--default-role", from)).code).toBeNull();
    const cli = await update(io, host, "notes", ...named(roles), "--policy", "open", "--default-role", role);
    expect([cli.code, await d1.rows(ROLES)]).toEqual([null, [{ default_role: role, roles: JSON.stringify(roles) }]]);
  });

  it("refuses swapping the default role and a list holding neither, writing nothing, and the route it names does it", async () => {
    const { io, host } = await registered();
    await update(io, host, "notes", "--role", "reader", "--policy", "open", "--default-role", "reader");
    const before = await d1.rows("SELECT * FROM auth_clients");
    const swap = ["notes", "--redirect-uri", MOVED, "--role", "editor", "--policy", "open", "--default-role", "editor"];
    const refused = await update(io, host, ...swap);
    expect([refused.code, refused.err, await d1.rows("SELECT * FROM auth_clients")]).toEqual([
      1,
      ["Error: notes cannot swap its default role and every role it lists at once; add --role reader to this update, then run it again without"],
      before,
    ]);
    const codes = [(await update(io, host, ...swap, "--role", "reader")).code, (await update(io, host, ...swap)).code];
    expect([codes, await d1.rows(ROLES)]).toEqual([[null, null], [{ default_role: "editor", roles: '["editor"]' }]]);
  });

  it("refuses a list leaving out the default role, naming it and keeping the list", async () => {
    const { io, host } = await registered();
    await update(io, host, "notes", "--policy", "open", "--default-role", "member");
    const cli = await update(io, host, "notes", "--role", "admin");
    expect([cli.code, cli.err, await d1.rows(ROLES)]).toEqual([
      1,
      ["Error: notes still holds member in a grant, a pending invitation or its default role; name each with --role, or change who holds it first"],
      [{ default_role: "member", roles: "[]" }],
    ]);
  });

  it("says the URIs were replaced when the roles are then refused", async () => {
    const { io, host } = await registered();
    await update(io, host, "notes", "--policy", "open", "--default-role", "member");
    const cli = await update(io, host, "notes", "--redirect-uri", MOVED, "--role", "admin");
    expect([cli.code, cli.err]).toEqual([
      1,
      [
        "Error: notes's URIs were replaced on app-db (local), but notes still holds member in a grant, a pending invitation or its default role; name each with --role, or change who holds it first",
      ],
    ]);
  });

  it("refuses a default role the client's own list leaves out, writing nothing", async () => {
    const { io, host } = await registered();
    await update(io, host, "notes", "--role", "admin");
    const before = await d1.rows("SELECT * FROM auth_clients");
    const cli = await update(io, host, "notes", "--redirect-uri", MOVED, "--policy", "open", "--default-role", "member");
    expect([cli.code, cli.err, await d1.rows("SELECT * FROM auth_clients")]).toEqual([
      1,
      ['Error: --default-role "member" is not a role the client lists: admin'],
      before,
    ]);
  });

  it("names the replaced URIs and the rerun when setting the access fails after them", async () => {
    const { io, host } = await registered();
    await d1.binding
      .prepare("CREATE TRIGGER refuse_access BEFORE UPDATE OF access_policy ON auth_clients BEGIN SELECT RAISE(ABORT, 'refused'); END")
      .run();

    const cli = await update(
      io,
      host,
      "notes",
      "--redirect-uri",
      MOVED,
      "--post-logout-uri",
      MOVED_OUT,
      "--policy",
      "open",
      "--default-role",
      "member",
    );

    const err = cli.err.join("\n");
    expect([cli.code, await d1.rows(ROW)]).toEqual([1, stored({ redirect: [MOVED], out: [MOVED_OUT] }, { policy: "invite", role: null })]);
    expect([
      err.includes("notes's URIs were replaced on app-db (local), but setting its access failed: "),
      err.includes("refused"),
      err.includes(". Run the same update again"),
    ]).toEqual([true, true, true]);
  });
});

describe("the client events forge auth client records", () => {
  const MOVED = "https://notes.localhost:8787/auth/callback";
  const EVENTS = "SELECT action, admin_id FROM auth_client_events ORDER BY action";
  const system = (...actions: string[]) => actions.map((action) => ({ action, admin_id: null }));

  async function afterAdd(...runs: readonly (readonly string[])[]): Promise<unknown[]> {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    for (const argv of [addArgv(host, app), ...runs.map((extra) => [...extra, "--root", host, ...(extra[1] === "rotate" ? ["--app", app] : [])])]) {
      const cli = await runAuth(io, argv);
      expect(cli.code).toBeNull();
    }
    return d1.rows(EVENTS);
  }

  it.each([
    { name: "add records client-created", runs: [], events: system("client-created") },
    {
      name: "update with URIs records client-updated",
      runs: [["client", "update", "notes", "--redirect-uri", MOVED]],
      events: system("client-created", "client-updated"),
    },
    {
      name: "update with roles records client-roles-changed",
      runs: [["client", "update", "notes", "--role", "admin"]],
      events: system("client-created", "client-roles-changed"),
    },
    {
      name: "update with an access records client-access-changed",
      runs: [["client", "update", "notes", "--policy", "open", "--default-role", "member"]],
      events: system("client-access-changed", "client-created"),
    },
    { name: "rotate records secret-rotated", runs: [["client", "rotate", "notes"]], events: system("client-created", "secret-rotated") },
    {
      name: "rotate --retire-previous records secret-retired",
      runs: [
        ["client", "rotate", "notes"],
        ["client", "rotate", "notes", "--retire-previous", "--yes"],
      ],
      events: system("client-created", "secret-retired", "secret-rotated"),
    },
    {
      name: "disable records client-disabled",
      runs: [["client", "disable", "notes", "--yes"]],
      events: system("client-created", "client-disabled"),
    },
  ])("$name, once, with no administrator", async ({ runs, events }) => {
    expect(await afterAdd(...runs)).toEqual(events);
  });

  it("records nothing and keeps updated_at for an update naming the URIs and access the client holds, printing the client as any update does", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    await runAuth(io, addArgv(host, relyingAppRoot()));
    const before = await d1.rows("SELECT updated_at FROM auth_clients");
    await io.sleep(60_000);

    const cli = await runAuth(io, [
      "client",
      "update",
      "notes",
      "--redirect-uri",
      REDIRECT,
      "--post-logout-uri",
      SIGNED_OUT,
      "--policy",
      "invite",
      "--root",
      host,
    ]);

    expect([cli.code, cli.out.join("\n").split("\n")[0], await d1.rows("SELECT updated_at FROM auth_clients"), await d1.rows(EVENTS)]).toEqual([
      null,
      "updated notes on app-db (local)",
      before,
      system("client-created"),
    ]);
  });

  it("writes only the access, recording one event, for an update naming the URIs the client holds and a new access", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    await runAuth(io, addArgv(host, relyingAppRoot()));
    const argv = ["client", "update", "notes", "--redirect-uri", REDIRECT, "--post-logout-uri", SIGNED_OUT, "--policy", "open"];

    const cli = await runAuth(io, [...argv, "--default-role", "member", "--root", host]);

    expect([cli.code, await d1.rows(EVENTS)]).toEqual([null, system("client-access-changed", "client-created")]);
  });

  it("records nothing for a rotation refused while the previous secret is still accepted", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const app = relyingAppRoot();
    await runAuth(io, addArgv(host, app));
    await runAuth(io, ["client", "rotate", "notes", "--root", host, "--app", app]);
    const refused = await runAuth(io, ["client", "rotate", "notes", "--root", host, "--app", app]);
    expect([refused.code, await d1.rows(EVENTS)]).toEqual([1, system("client-created", "secret-rotated")]);
  });
});

const NOTES_ID = "0190a5c2-7b1e-7c3d-8e4f-5a6b7c8d9e01";
// The unpadded base64url of the 32 bytes "notes-fixture-client-secret-32by".
const PIPED_SECRET = "bm90ZXMtZml4dHVyZS1jbGllbnQtc2VjcmV0LTMyYnk";
// RFC 4648 §6: the base32 of "Hello!" then 0xDEADBEEF.
const TOTP_BASE32 = "JBSWY3DPEHPK3PXP";

function testsAddArgv(host: string, ...extra: string[]): string[] {
  return [
    "client",
    "add",
    "notes",
    "--tests",
    "--root",
    host,
    "--name",
    "Notes",
    "--redirect-uri",
    REDIRECT,
    "--post-logout-uri",
    SIGNED_OUT,
    ...extra,
  ];
}

const homesOpened = (io: ReturnType<typeof authIo>) => [...new Set(io.bindingCalls.map((call) => call.home))];

describe("forge auth client add --tests", () => {
  it("registers the client on the tests state under the piped secret, setting it nowhere and printing it nowhere", async () => {
    const io = authIo(d1);
    const host = authHostRoot();

    const cli = await runAuth(io, testsAddArgv(host), `${PIPED_SECRET}\n`);

    const slots = await clientSlots(d1, "notes");
    const id = cli.out.join("\n").match(UUID)?.[0] ?? "";
    expect([cli.code, homesOpened(io), io.restCalls, existsSync(join(host, ".forge", "secrets"))]).toEqual([null, ["tests"], [], false]);
    expect(slots.secretHash).toEqual(await hashClientSecret(PIPED_SECRET));
    expect(await verifyClientSecret(PIPED_SECRET, slots)).toMatchObject({ ok: true, data: "current" });
    expect(cli.out.join("\n").split("\n")).toEqual([
      "added notes on app-db (tests)",
      "client notes (Notes)",
      `  client id: ${id}`,
      `  redirect URIs: ${REDIRECT}`,
      `  post-logout URIs: ${SIGNED_OUT}`,
      "  access: invite only",
      "  roles: any",
    ]);
    expect(everythingPrinted(io, cli)).not.toContain(PIPED_SECRET);
  });

  it("registers under the --id given, and reports it under --json", async () => {
    const io = authIo(d1);

    const cli = await runAuth(io, testsAddArgv(authHostRoot(), "--id", NOTES_ID, "--json"), PIPED_SECRET);

    const [row] = await d1.rows<{ id: number[] }>("SELECT id FROM auth_clients");
    expect([cli.code, convertBytesToUuid(new Uint8Array(row?.id ?? []))]).toEqual([null, NOTES_ID]);
    expect(cli.out.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        target: "local",
        database: "app-db",
        added: {
          id: NOTES_ID,
          slug: "notes",
          name: "Notes",
          redirectUris: [REDIRECT],
          postLogoutUris: [SIGNED_OUT],
          disabled: false,
          previousSecretValid: false,
          access: { policy: "invite" },
          roles: [],
        },
      },
    ]);
  });

  it("registers the roles named, the default among them, and refuses a default they leave out", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    const roles = ["--role", "admin", "--role", "member", "--policy", "open", "--default-role"];
    const refused = await runAuth(io, testsAddArgv(host, ...roles, "editor"), PIPED_SECRET);
    const none = await d1.rows("SELECT slug FROM auth_clients");
    const added = await runAuth(io, testsAddArgv(host, ...roles, "member"), PIPED_SECRET);
    expect([refused.code, refused.err, none, added.code, await d1.rows("SELECT default_role, roles FROM auth_clients")]).toEqual([
      1,
      ['Error: --default-role "editor" is not a role the client lists: admin, member'],
      [],
      null,
      [{ default_role: "member", roles: '["admin","member"]' }],
    ]);
  });

  it.each([
    {
      name: "--id without --tests",
      argv: (host: string) => [...addArgv(host, relyingAppRoot()), "--id", NOTES_ID],
      message: "--id fixes a client id only for a test fixture; pass --tests, or drop --id",
    },
    {
      name: "--tests with --app",
      argv: (host: string) => testsAddArgv(host, "--app", relyingAppRoot()),
      message: "--tests registers a client whose secret is piped in and set nowhere; drop --app",
    },
    {
      name: "--tests with --app-env and --secret-name",
      argv: (host: string) => testsAddArgv(host, "--app-env", "staging", "--secret-name", "OTHER_KEY"),
      message: "--tests registers a client whose secret is piped in and set nowhere; drop --app-env, --secret-name",
    },
    {
      name: "a malformed --id",
      argv: (host: string) => testsAddArgv(host, "--id", "notes-1"),
      message: '--id "notes-1" is not a UUID such as 0190a5c2-7b1e-7c3d-8e4f-5a6b7c8d9e0f',
    },
    {
      name: "--tests with --target standby",
      argv: (host: string) => testsAddArgv(host, "--target", "standby"),
      message: "--tests names the local database `forge cf dev --tests` serves; drop --target standby",
    },
    {
      name: "--tests with --target remote",
      argv: (host: string) => testsAddArgv(host, "--target", "remote"),
      message: "--tests names the local database `forge cf dev --tests` serves; drop --target remote",
    },
  ])("refuses $name, writing nothing", async ({ argv, message }) => {
    const io = authIo(d1);
    const host = authHostRoot();

    const cli = await runAuth(io, argv(host), PIPED_SECRET);

    expect([cli.code, cli.err, await d1.rows("SELECT slug FROM auth_clients"), io.restCalls]).toEqual([1, [`Error: ${message}`], [], []]);
  });

  it.each([
    ["an empty stdin", ""],
    ["a secret one character short", PIPED_SECRET.slice(0, -1)],
    ["a padded secret", `${PIPED_SECRET}=`],
    ["a secret whose last character carries bits past 32 bytes", `${PIPED_SECRET.slice(0, -1)}l`],
    ["standard base64 in place of base64url", "bm90ZXMtZml4dHVyZS1jbGllbnQtc2VjcmV0LTMyYn+"],
  ])("refuses %s on stdin, writing nothing and echoing nothing of it", async (_name, piped) => {
    const io = authIo(d1);

    const cli = await runAuth(io, testsAddArgv(authHostRoot()), piped);

    expect([cli.code, cli.err, await d1.rows("SELECT slug FROM auth_clients")]).toEqual([
      1,
      ["Error: the client secret piped in is not the unpadded base64url of 32 bytes"],
      [],
    ]);
  });

  it("refuses a slug the tests state already holds, keeping its secret", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    await runAuth(io, testsAddArgv(host, "--id", NOTES_ID), PIPED_SECRET);

    const cli = await runAuth(io, testsAddArgv(host), "c2Vjb25kLXNlY3JldC1vZi10aGlydHktdHdvLWJ5dGU");

    expect([cli.code, cli.err]).toEqual([
      1,
      [`Error: app-db (tests) already holds client notes (${NOTES_ID}); \`forge auth client rotate\` gives it a new secret`],
    ]);
    expect(await verifyClientSecret(PIPED_SECRET, await clientSlots(d1, "notes"))).toMatchObject({ ok: true, data: "current" });
  });

  it("names a duplicate --id as the store's conflict, registering nothing more", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    await runAuth(io, testsAddArgv(host, "--id", NOTES_ID), PIPED_SECRET);

    const cli = await runAuth(
      io,
      ["client", "add", "books", "--tests", "--root", host, "--id", NOTES_ID, "--name", "Books", "--redirect-uri", REDIRECT],
      PIPED_SECRET,
    );

    expect([
      cli.code,
      cli.err.join("\n").startsWith('Error: registering books on app-db (tests) failed: auth store conflict during "clients.create"'),
    ]).toEqual([1, true]);
    expect(await d1.rows("SELECT slug FROM auth_clients")).toEqual([{ slug: "notes" }]);
  });
});

describe("forge auth client update --tests", () => {
  it("replaces the URIs on the tests state, naming it", async () => {
    const io = authIo(d1);
    const host = authHostRoot();
    await runAuth(io, testsAddArgv(host, "--id", NOTES_ID), PIPED_SECRET);
    const moved = "https://notes.localhost:8787/auth/callback";

    const cli = await runAuth(io, ["client", "update", "notes", "--tests", "--root", host, "--redirect-uri", moved]);

    expect([cli.code, cli.out.join("\n").split("\n")[0], homesOpened(io), await d1.rows("SELECT redirect_uris FROM auth_clients")]).toEqual([
      null,
      "updated notes on app-db (tests)",
      ["tests"],
      [{ redirect_uris: JSON.stringify([moved]) }],
    ]);
  });
});

describe("forge auth user add", () => {
  const USERS = "SELECT email, email_key, is_admin FROM auth_users";
  const userArgv = (host: string, ...extra: string[]) => ["user", "add", "ada@example.test", "--root", host, ...extra];

  it("refuses without --tests, opening no database", async () => {
    const io = authIo(d1);

    const cli = await runAuth(io, userArgv(testsAuthHostRoot()));

    expect([cli.code, cli.err, io.bindingCalls, await d1.rows(USERS)]).toEqual([
      1,
      ["Error: forge auth user add writes only the tests state: an account made without its email round trip is a fixture"],
      [],
      [],
    ]);
  });

  it("creates the account on the tests state with --tests, printing its id", async () => {
    const io = authIo(d1);

    const cli = await runAuth(io, userArgv(testsAuthHostRoot(), "--tests"));

    const [row] = await d1.rows<{ id: number[] }>("SELECT id FROM auth_users");
    const id = convertBytesToUuid(new Uint8Array(row?.id ?? []));
    expect([cli.code, homesOpened(io), await d1.rows(USERS), cli.out]).toEqual([
      null,
      ["tests"],
      [{ email: "ada@example.test", email_key: "ada@example.test", is_admin: 0 }],
      [`added user ada@example.test (${id}) on app-db (tests)`],
    ]);
  });

  it("reads the authenticator secret from stdin under --totp, enrolling it and printing nothing of it", async () => {
    const io = authIo(d1);

    const cli = await runAuth(io, userArgv(testsAuthHostRoot(), "--tests", "--totp", "--admin"), `${TOTP_BASE32}\n`);

    const id = cli.out.join("\n").match(UUID)?.[0];
    const kinds = await d1.rows("SELECT kind FROM auth_factors ORDER BY kind");
    expect([cli.code, cli.out, kinds, await d1.rows("SELECT is_admin FROM auth_users")]).toEqual([
      null,
      [`added user ada@example.test (${id}) on app-db (tests)\n  admin\n  authenticator app enrolled`],
      [{ kind: "recovery-code" }, { kind: "totp-app" }],
      [{ is_admin: 1 }],
    ]);
    const printed = everythingPrinted(io, cli);
    expect([TOTP_BASE32, ...(await deriveRecoveryCodes(TOTP_BASE32))].filter((secret) => printed.includes(secret))).toEqual([]);
  });

  it("refuses a piped secret that is not base32, echoing nothing of it and writing no account", async () => {
    const io = authIo(d1);
    const piped = "SENTINEL-4417!";

    const cli = await runAuth(io, userArgv(testsAuthHostRoot(), "--tests", "--totp"), piped);

    expect([cli.code, cli.err, await d1.rows(USERS)]).toEqual([1, ["Error: the authenticator secret piped in is not base32"], []]);
    expect(everythingPrinted(io, cli)).not.toContain("SENTINEL");
  });

  it("seals under the declaration --secrets names, at a path other than the default", async () => {
    const host = testsAuthHostRoot();
    mkdirSync(join(host, "config"));
    renameSync(join(host, "src", "app", "secrets.ts"), join(host, "config", "secrets.ts"));
    renameSync(join(host, "src", "app", "secrets.fixtures.ts"), join(host, "config", "secrets.fixtures.ts"));

    const defaulted = await runAuth(authIo(d1), userArgv(host, "--tests", "--totp"), TOTP_BASE32);
    const unwritten = await d1.rows(USERS);
    const named = await runAuth(authIo(d1), userArgv(host, "--tests", "--totp", "--secrets", "config/secrets.ts"), TOTP_BASE32);

    expect([defaulted.code, unwritten]).toEqual([1, []]);
    expect([named.code, await d1.rows("SELECT kind FROM auth_factors ORDER BY kind")]).toEqual([
      null,
      [{ kind: "recovery-code" }, { kind: "totp-app" }],
    ]);
  });

  it("prints one JSON document under --json naming the target, the database and the account added", async () => {
    const cli = await runAuth(authIo(d1), userArgv(testsAuthHostRoot(), "--tests", "--json"));

    const [row] = await d1.rows<{ id: number[] }>("SELECT id FROM auth_users");
    expect(cli.out.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        target: "local",
        database: "app-db",
        added: { id: convertBytesToUuid(new Uint8Array(row?.id ?? [])), email: "ada@example.test", admin: false, totp: false },
      },
    ]);
  });
});

describe("forge auth client grant", () => {
  const EVENTS = "SELECT action, admin_id, user_id IS NOT NULL AS names_user FROM auth_client_events WHERE action LIKE 'grant-%' ORDER BY rowid";
  const GRANTS = "SELECT role FROM auth_client_grants";

  async function provisioned(): Promise<{ io: ReturnType<typeof authIo>; host: string }> {
    const io = authIo(d1);
    const host = testsAuthHostRoot();
    await runAuth(io, testsAddArgv(host, "--id", NOTES_ID), PIPED_SECRET);
    await runAuth(io, ["user", "add", "ada@example.test", "--tests", "--root", host]);
    return { io, host };
  }

  const grant = (io: ReturnType<typeof authIo>, host: string, ...argv: string[]) =>
    runAuth(io, ["client", "grant", ...argv, "--tests", "--root", host]);

  it("grants the role and records grant-added with no administrator", async () => {
    const { io, host } = await provisioned();

    const cli = await grant(io, host, "notes", "ada@example.test", "--role", "member");

    expect([cli.code, cli.out, await d1.rows(GRANTS), await d1.rows(EVENTS)]).toEqual([
      null,
      ["granted ada@example.test the role member on notes on app-db (tests)"],
      [{ role: "member" }],
      [{ action: "grant-added", admin_id: null, names_user: 1 }],
    ]);
  });

  it("finds the account by its address in any case", async () => {
    const { io, host } = await provisioned();

    const cli = await grant(io, host, "notes", "Ada@Example.TEST", "--role", "member");

    expect([cli.code, await d1.rows(GRANTS)]).toEqual([null, [{ role: "member" }]]);
  });

  it("changes the role on a second grant, recording grant-role-changed, and records nothing for a grant of the role held", async () => {
    const { io, host } = await provisioned();
    await grant(io, host, "notes", "ada@example.test", "--role", "member");

    const changed = await grant(io, host, "notes", "ada@example.test", "--role", "admin");
    const repeated = await grant(io, host, "notes", "ada@example.test", "--role", "admin");

    expect([changed.code, repeated.code, await d1.rows(GRANTS), await d1.rows(EVENTS)]).toEqual([
      null,
      null,
      [{ role: "admin" }],
      [
        { action: "grant-added", admin_id: null, names_user: 1 },
        { action: "grant-role-changed", admin_id: null, names_user: 1 },
      ],
    ]);
  });

  it("invites an account whose address is unverified, and says so", async () => {
    const { io, host } = await provisioned();
    await d1.binding.prepare("UPDATE auth_users SET email_verified_at = NULL").run();

    const cli = await grant(io, host, "notes", "ada@example.test", "--role", "member");
    const json = await grant(io, host, "notes", "ada@example.test", "--role", "member", "--json");

    expect([cli.code, cli.out, JSON.parse(json.out[0] ?? ""), await d1.rows(GRANTS)]).toEqual([
      null,
      [
        "invited ada@example.test to the role member on notes on app-db (tests): the account has not verified its address, so it gets access at its first sign-in there. A new invitation lasts 30 days, and one already pending in the same role keeps its end date",
      ],
      { target: "local", database: "app-db", invited: { slug: "notes", email: "ada@example.test", role: "member" } },
      [],
    ]);
  });

  it("prints one JSON document under --json", async () => {
    const { io, host } = await provisioned();

    const cli = await grant(io, host, "notes", "ada@example.test", "--role", "member", "--json");

    expect(cli.out.map((line) => JSON.parse(line) as unknown)).toEqual([
      { target: "local", database: "app-db", granted: { slug: "notes", email: "ada@example.test", role: "member" } },
    ]);
  });

  it.each([
    {
      name: "a slug the database does not hold",
      argv: ["ghost", "ada@example.test", "--role", "member"],
      message: "app-db (tests) holds no client ghost; register it with `forge auth client add ghost`",
    },
    {
      name: "an address no account holds",
      argv: ["notes", "grace@example.test", "--role", "member"],
      message: "app-db (tests) holds no account for grace@example.test; create it with `forge auth user add`",
    },
    {
      name: "an uppercase role",
      argv: ["notes", "ada@example.test", "--role", "Admin"],
      message: '--role "Admin" is not a role: 1 to 32 lowercase letters, digits, dashes and underscores, starting with a letter',
    },
    {
      name: "a role past 32 characters",
      argv: ["notes", "ada@example.test", "--role", "r".repeat(33)],
      message: `--role "${"r".repeat(33)}" is not a role: 1 to 32 lowercase letters, digits, dashes and underscores, starting with a letter`,
    },
    { name: "a slug that is not one", argv: ["Notes", "ada@example.test", "--role", "member"], message: '"Notes" is not a client slug' },
  ])("refuses $name, granting nothing", async ({ argv, message }) => {
    const { io, host } = await provisioned();

    const cli = await grant(io, host, ...argv);

    expect([cli.code, cli.err.join("\n").startsWith(`Error: ${message}`), await d1.rows(GRANTS), await d1.rows(EVENTS)]).toEqual([1, true, [], []]);
  });
});
