import { readFileSync } from "node:fs";

import type { TestHarness } from "wrangler";

import { Forge } from "../../src/app/forge-app";
import { hashClientSecret } from "../../src/auth/clients/secret";
import { createAuthClientStore } from "../../src/auth/issuer/stores/clients";
import { createAuthClientGrantStore } from "../../src/auth/issuer/stores/grants";
import { createFactorStore } from "../../src/auth/stores/factors";
import { createAuthSessionStore } from "../../src/auth/stores/sessions";
import { createUserStore } from "../../src/auth/stores/users";
import { signedInSession } from "../../src/auth/web/web.fixture";
import { createD1Client } from "../../src/storage/db/client";
import type { D1Database } from "../../src/storage/db/types";
import { generateUuidv7 } from "../../src/storage/db/uuid";
import { nullLogger } from "../../src/testing/context";
import { applyTestMigrations } from "../../src/testing/d1/migrations";
import type { ServedWorker } from "../../src/testing/harness";
import { mapHandler } from "../../src/testing/route";
import { issuerSession } from "../fixtures/auth-central/issuer/app";
import type { IssuerEnv } from "../fixtures/auth-central/issuer/app";

const fixture = new URL("../fixtures/auth-central/", import.meta.url);

/** The `__Host-session` cookie pair of a browser signed in to the auth host as `userId`, stepped up at `stepUpAt` where given, its session written through the auth host's own store and session middleware. */
export async function issuerSessionCookie(env: IssuerEnv, origin: string, userId: string, stepUpAt?: number): Promise<string> {
  const seeder = new Forge<IssuerEnv>(nullLogger);
  seeder.use("*", issuerSession);
  mapHandler(seeder, "GET", "/seed", {
    middleware: [signedInSession(createAuthSessionStore(createD1Client(env.DB)), userId, stepUpAt)],
    handler: () => new Response(null, { status: 204 }),
  });
  const res = await seeder.request(`${origin}/seed`, {}, env);
  const pair = res.headers
    .getSetCookie()
    .find((set) => set.startsWith("__Host-session="))
    ?.split(";")[0];
  if (res.status !== 204 || pair === undefined) throw new Error(`issuerSessionCookie: the seed answered ${res.status} with no session cookie`);
  return pair;
}

/** One browser across the fleet: each host's cookies kept apart, every request dispatched to the Worker serving that host. */
export function fleetBrowser(harness: TestHarness, hosts: Readonly<Record<string, string>>) {
  const jars = new Map<string, Map<string, string>>();
  const jar = (host: string): Map<string, string> => {
    const held = jars.get(host) ?? new Map<string, string>();
    jars.set(host, held);
    return held;
  };

  async function send(url: string, init: RequestInit = {}): Promise<Response> {
    const { host } = new URL(url);
    const worker = hosts[host];
    if (worker === undefined) throw new Error(`fleetBrowser: no Worker serves ${host}`);
    const cookies = jar(host);
    const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const headers = new Headers(init.headers);
    headers.set("cf-connecting-ip", "203.0.113.7");
    if (cookie !== "") headers.set("cookie", cookie);
    const res = (await harness.getWorker(worker).fetch(url, { ...init, headers, redirect: "manual" } as never)) as unknown as Response;
    for (const set of res.headers.getSetCookie()) {
      const [pair = ""] = set.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (value === "" || /max-age=0\b/i.test(set)) cookies.delete(name);
      else cookies.set(name, value);
    }
    return res;
  }

  async function follow(url: string): Promise<{ readonly res: Response; readonly visited: readonly string[] }> {
    const visited = [url];
    let res = await send(url);
    while (res.status >= 300 && res.status < 400 && visited.length < 10) {
      const next = new URL(res.headers.get("location") ?? "", visited.at(-1)).href;
      visited.push(next);
      res = await send(next);
    }
    return { res, visited };
  }

  function post(url: string, fields: Record<string, string>): Promise<Response> {
    return send(url, {
      method: "POST",
      headers: { origin: new URL(url).origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });
  }

  return { send, follow, post, jar };
}

/** An app the fleet registers on the auth host: the Worker serving it, its origin and its client secret. */
export interface AuthCentralApp {
  readonly worker: string;
  readonly origin: string;
  readonly secret: string;
  /** Bound over the app's vars with its client id, in the same reload. */
  readonly vars?: Readonly<Record<string, string>>;
}

function schema(path: string): { name: string; sql: string } {
  const url = new URL(path, fixture);
  return { name: url.pathname, sql: readFileSync(url, "utf-8") };
}

/** Migrates the auth host and every app, registers each app as a client and binds its id and `issuerVars`, and answers the auth host's env and a maker of granted accounts, enrolled unless told otherwise. */
export async function seedAuthCentralFleet(
  served: ServedWorker,
  issuerWorker: string,
  apps: readonly AuthCentralApp[],
  issuerVars?: Readonly<Record<string, string>>,
) {
  const issuerDb = async () => (await served.harness.getWorker<IssuerEnv>(issuerWorker).getEnv()).DB as D1Database;
  await applyTestMigrations(
    await issuerDb(),
    [schema("../../../src/auth/schema.sql"), schema("../../../src/auth/issuer/schema.sql")],
    "auth-central",
  );
  const clients: Record<string, string> = {};
  for (const app of apps) {
    const { DB } = await served.harness.getWorker<{ DB: D1Database }>(app.worker).getEnv();
    await applyTestMigrations(DB, [schema("../../../src/auth/relying/schema.sql"), schema("app/schema.sql")], "auth-central");
    const created = await createAuthClientStore(createD1Client(await issuerDb())).create(
      {
        slug: app.worker,
        name: app.worker,
        redirectUris: [`${app.origin}/auth/callback`],
        postLogoutUris: [`${app.origin}/`],
        secretHash: await hashClientSecret(app.secret),
        access: { policy: "invite" },
      },
      { at: Date.now(), adminId: null },
    );
    if (!created.ok) throw created.error;
    clients[app.worker] = created.data.id;
  }
  const appVars = apps.map((app) => [app.worker, { ...app.vars, AUTH_CLIENT_ID: clients[app.worker] ?? "" }]);
  await served.setVars(Object.fromEntries(issuerVars === undefined ? appVars : [...appVars, [issuerWorker, issuerVars]]));
  // A reload poisons every binding stub read before it, so the env is read again, over the storage the reload kept.
  const issuerEnv = await served.harness.getWorker<IssuerEnv>(issuerWorker).getEnv();
  const db = createD1Client(issuerEnv.DB as D1Database);

  async function account(grants: Readonly<Record<string, string>>, { enrolled = true }: { enrolled?: boolean } = {}): Promise<string> {
    const email = `${generateUuidv7()}@example.com`;
    const created = await createUserStore(db).create({ email, emailKey: email, emailVerifiedAt: Date.now(), isAdmin: false }, Date.now());
    if (!created.ok) throw created.error;
    for (const [worker, role] of Object.entries(grants)) {
      const granted = await createAuthClientGrantStore(db).put({ userId: created.data.id, clientId: clients[worker] ?? "" }, role, {
        at: Date.now(),
        adminId: null,
      });
      if (!granted.ok) throw granted.error;
    }
    if (!enrolled) return created.data.id;
    const app = await createFactorStore(db).enroll(
      { userId: created.data.id, kind: "totp-app", secret: new Uint8Array([9]), confirmedAt: Date.now() },
      Date.now(),
    );
    if (!app.ok) throw app.error;
    return created.data.id;
  }

  return { issuerEnv, clients, account };
}
