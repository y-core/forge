import type { TestHarness } from "wrangler";

import { Forge } from "../../src/app/forge-app";
import { createAuthSessionStore } from "../../src/auth/stores/sessions";
import { signedInSession } from "../../src/auth/web/web.fixture";
import { createD1Client } from "../../src/storage/db/client";
import { nullLogger } from "../../src/testing/context";
import { mapHandler } from "../../src/testing/route";
import { issuerSession } from "../fixtures/auth-central/issuer/app";
import type { IssuerEnv } from "../fixtures/auth-central/issuer/app";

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
