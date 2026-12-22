import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import type { D1Database } from "../../src/storage/db/types";
import { serveWorker } from "../../src/testing/harness";
import { expect, test } from "./harness.fixture";

const configUrl = new URL("../fixtures/workers-form/wrangler.jsonc", import.meta.url).pathname;
const d1Config = new URL("../fixtures/auth-d1/wrangler.jsonc", import.meta.url).pathname;
const entryUrl = new URL("../fixtures/harness-entry/worker.ts", import.meta.url).pathname;
const relaxUrl = new URL("../fixtures/dev-relax/worker.ts", import.meta.url).pathname;
const RELAX_VARS = { FORGE_DEV_ORIGINS: " https://preview.example , http://localhost:8787 " };
const ARMED = {
  absentLimiter: true,
  missingFetchMetadata: true,
  extraOrigins: ["https://preview.example", "http://localhost:8787"],
  testingSecrets: [true, true, true],
  disclosed: "refused",
};
const STRICT = {
  absentLimiter: false,
  missingFetchMetadata: false,
  extraOrigins: [],
  testingSecrets: ["thrown", "thrown", "thrown"],
  disclosed: null,
};

function ownWorkerd(): string[] {
  return readdirSync("/proc")
    .filter((entry) => /^\d+$/.test(entry))
    .filter((pid) => {
      try {
        // `pid (comm) state ppid …`, where `comm` may itself hold spaces, so the fields are read after its closing paren.
        const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
        const [, ppid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        return ppid === String(process.pid) && stat.includes("(workerd)");
      } catch {
        return false;
      }
    });
}

test("starts two harnesses in one test, each answering on a port of its own, and leaves no workerd once both close", async () => {
  const served = await Promise.all([serveWorker({ config: configUrl }), serveWorker({ config: configUrl })]);
  try {
    const [first, second] = served;
    const answers = await Promise.all(served.map(({ origin }) => fetch(`${origin}/api/contact`).then((res) => res.status)));

    expect(new URL(first?.origin ?? "").port).not.toBe(new URL(second?.origin ?? "").port);
    expect(answers).toEqual([200, 200]);
    expect(ownWorkerd().length).toBeGreaterThan(0);
  } finally {
    await Promise.all(served.map(({ harness }) => harness.close()));
  }
  expect(ownWorkerd()).toEqual([]);
});

test("serves a copy of the config from a temp directory of its own, with relative paths made absolute, and close deletes it", async () => {
  const own = mkdtempSync(join(tmpdir(), "forge-harness-scratch-"));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = own;
  const copies = () => readdirSync(own).filter((entry) => entry.startsWith("forge-harness-"));
  try {
    const { harness } = await serveWorker({ config: configUrl });
    let served: { copies: string[]; main: unknown };
    try {
      const [copy = ""] = copies();
      served = { copies: copies(), main: (JSON.parse(readFileSync(join(own, copy, "wrangler.json"), "utf-8")) as { main?: unknown }).main };
    } finally {
      await harness.close();
    }

    expect({ served, closed: copies() }).toEqual({
      served: { copies: [expect.stringMatching(/^forge-harness-/)], main: join(configUrl, "..", "worker.ts") },
      closed: [],
    });
  } finally {
    process.env.TMPDIR = previous;
    rmSync(own, { recursive: true, force: true });
  }
});

test("hands a secret holding a double quote, a backslash and a literal \\n to the Worker byte for byte", async () => {
  const tricky = 'say "hi", back\\slash, literal \\n';
  const { harness } = await serveWorker({ config: configUrl, secrets: { TRICKY: tricky } });
  try {
    expect((await harness.getWorker<{ TRICKY: string }>().getEnv()).TRICKY).toBe(tricky);
  } finally {
    await harness.close();
  }
});

test("starts each harness on empty storage, so a table one harness wrote is gone from the next on the same config", async () => {
  const tables = async (env: { DB: D1Database }): Promise<string[]> =>
    (await env.DB.prepare("SELECT name FROM sqlite_master WHERE name = 'left_by_first'").all<{ name: string }>()).results.map((row) => row.name);

  const first = await serveWorker({ config: d1Config });
  try {
    const env = await first.harness.getWorker<{ DB: D1Database }>().getEnv();
    await env.DB.prepare("CREATE TABLE left_by_first (id INTEGER)").run();
    expect(await tables(env)).toEqual(["left_by_first"]);
  } finally {
    await first.harness.close();
  }

  const second = await serveWorker({ config: d1Config });
  try {
    expect(await tables(await second.harness.getWorker<{ DB: D1Database }>().getEnv())).toEqual([]);
  } finally {
    await second.harness.close();
  }
});

test("serves an entry in place of the config's main, under the config's own D1 binding and the caller's vars", async () => {
  const { harness, origin } = await serveWorker({ config: d1Config, entry: entryUrl, vars: { MODE: "entry" } });
  try {
    expect(await (await fetch(origin)).json()).toEqual({ answer: "from-entry", siteOrigin: origin, mode: "entry" });
  } finally {
    await harness.close();
  }
});

test("tells the Worker its served origin as SITE_ORIGIN over a caller's own, on the host siteHost names", async () => {
  const { harness, origin } = await serveWorker({ config: configUrl, siteHost: "localhost", vars: { SITE_ORIGIN: "https://stale.test" } });
  try {
    expect(new URL(origin).hostname).toBe("localhost");
    expect((await harness.getWorker<{ SITE_ORIGIN: string }>().getEnv()).SITE_ORIGIN).toBe(origin);
  } finally {
    await harness.close();
  }
});

test("serves https under protocol https, on a certificate node's fetch refuses, and reaches the Worker through harness.fetch", async () => {
  const { harness, origin } = await serveWorker({ config: d1Config, entry: entryUrl, siteHost: "localhost", protocol: "https" });
  try {
    expect(new URL(origin).protocol).toBe("https:");
    const refused = await fetch(origin).then(
      () => null,
      (error: unknown) => (error as { cause?: { code?: string } }).cause?.code ?? null,
    );
    expect(refused).toBe("DEPTH_ZERO_SELF_SIGNED_CERT");
    expect(await (await harness.fetch("/")).json()).toEqual({ answer: "from-entry", siteOrigin: origin, mode: null });
  } finally {
    await harness.close();
  }
});

test("applies the config's D1 migrations under an entry, reading migrations_dir from the config's directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "forge-harness-migrations-"));
  try {
    mkdirSync(join(root, "migrations"));
    writeFileSync(join(root, "migrations", "0001_init.sql"), "CREATE TABLE migrated (id INTEGER);\n");
    writeFileSync(
      join(root, "wrangler.jsonc"),
      JSON.stringify({
        name: "harness-migrations",
        main: "missing.ts",
        compatibility_date: "2026-01-01",
        d1_databases: [{ binding: "DB", database_name: "harness-migrations", database_id: "harness-migrations-local" }],
      }),
    );
    const { harness } = await serveWorker({ config: join(root, "wrangler.jsonc"), entry: entryUrl });
    try {
      const worker = harness.getWorker<{ DB: D1Database }>();
      // wrangler matches the binding against its own `D1Database`, which forge's structural type does not satisfy.
      await harness.getWorker().applyD1Migrations("DB");
      const env = await worker.getEnv();
      expect((await env.DB.prepare("SELECT name FROM sqlite_master WHERE name = 'migrated'").all()).results).toEqual([{ name: "migrated" }]);
    } finally {
      await harness.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const FIXTURE_A = "0123456789abcdef".repeat(4);
const FIXTURE_B = "fedcba9876543210".repeat(4);
const DEV_VARS_A = "a1b2c3d4e5f60718".repeat(4);
const SHELL_B = "5a5a5a5a0f0f0f0f".repeat(4);

function fixtureApp(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-harness-fixtures-"));
  writeFileSync(
    join(root, "wrangler.jsonc"),
    JSON.stringify({
      name: "harness-fixtures",
      main: entryUrl,
      compatibility_date: "2026-01-01",
      d1_databases: [{ binding: "DB", database_name: "harness-fixtures", database_id: "harness-fixtures-local" }],
      secrets: { required: ["APP_KEY_A", "APP_KEY_B"] },
      vars: { APP_KEY_ACTIVE: "A", MODE: "config" },
      dev: { local_protocol: "https" },
    }),
  );
  // An app is an ES module package, as every fleet app is; without it Node would load the fixtures module as CommonJS.
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "harness-fixtures", type: "module" }));
  mkdirSync(join(root, "src", "app"), { recursive: true });
  writeFileSync(
    join(root, "src", "app", "secrets.fixtures.ts"),
    `export const fixtures = ${JSON.stringify({ APP_KEY_A: FIXTURE_A, APP_KEY_B: FIXTURE_B })};\n`,
  );
  writeFileSync(join(root, ".dev.vars"), `APP_KEY_A=${DEV_VARS_A}\nMODE=dev-vars\nSITE_ORIGIN=https://dev-vars.test\nDEV_VARS_ONLY=dev-vars\n`);
  return root;
}

const SHELL = { APP_KEY_B: SHELL_B, MODE: "shell", DEV_VARS_ONLY: "shell" };

async function withShell<T>(body: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(SHELL).map((name) => [name, process.env[name]]));
  Object.assign(process.env, SHELL);
  try {
    return await body();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

interface FixtureEnv {
  APP_KEY_A: string;
  APP_KEY_B: string;
  APP_KEY_ACTIVE: string;
  MODE: string;
  SITE_ORIGIN: string;
  DEV_VARS_ONLY?: string;
}

for (const entry of [undefined, entryUrl]) {
  const mode = entry === undefined ? "the config's own main" : "an entry";

  test(`serves ${mode} each secret as its fixture and each var as the config's, though a .dev.vars and the shell set the same names`, async () => {
    const root = fixtureApp();
    try {
      await withShell(async () => {
        const { harness, origin } = await serveWorker({ config: join(root, "wrangler.jsonc"), ...(entry ? { entry } : {}) });
        try {
          const env = await harness.getWorker<FixtureEnv>().getEnv();
          const answer = await fetch(origin);
          expect([
            new URL(origin).protocol,
            answer.status,
            await answer.json(),
            {
              APP_KEY_A: env.APP_KEY_A,
              APP_KEY_B: env.APP_KEY_B,
              APP_KEY_ACTIVE: env.APP_KEY_ACTIVE,
              MODE: env.MODE,
              SITE_ORIGIN: env.SITE_ORIGIN,
              DEV_VARS_ONLY: env.DEV_VARS_ONLY ?? null,
            },
          ]).toEqual([
            "http:",
            200,
            { answer: "from-entry", siteOrigin: origin, mode: "config" },
            { APP_KEY_A: FIXTURE_A, APP_KEY_B: FIXTURE_B, APP_KEY_ACTIVE: "A", MODE: "config", SITE_ORIGIN: origin, DEV_VARS_ONLY: null },
          ]);
        } finally {
          await harness.close();
        }
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("binds a caller's secret over the fixture of the same name", async () => {
  const root = fixtureApp();
  try {
    const { harness } = await serveWorker({ config: join(root, "wrangler.jsonc"), secrets: { APP_KEY_B: SHELL_B } });
    try {
      const env = await harness.getWorker<FixtureEnv>().getEnv();
      expect([env.APP_KEY_A, env.APP_KEY_B]).toEqual([FIXTURE_A, SHELL_B]);
    } finally {
      await harness.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("refuses, naming the key and no value, a required secret no fixture or caller supplies, before starting anything", async () => {
  const root = fixtureApp();
  try {
    writeFileSync(join(root, "src", "app", "secrets.fixtures.ts"), `export const fixtures = ${JSON.stringify({ APP_KEY_A: FIXTURE_A })};\n`);
    await expect(serveWorker({ config: join(root, "wrangler.jsonc") })).rejects.toThrow(
      new Error("serveWorker: `APP_KEY_B` is in `secrets.required`, and neither `secrets.fixtures.ts` nor the `secrets` option supplies it"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function inOwnTmp<T>(body: (tmp: string) => Promise<T>): Promise<T> {
  const saved = process.env.TMPDIR;
  const tmp = mkdtempSync(join(tmpdir(), "forge-harness-own-tmp-"));
  process.env.TMPDIR = tmp;
  try {
    return await body(tmp);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    rmSync(tmp, { recursive: true, force: true });
  }
}

const harnessDirs = (tmp: string): string[] => readdirSync(tmp).filter((name) => name.startsWith("forge-harness-"));

test("serves the derived config from a directory of its own with no .dev.vars, and removes that directory on close", async () => {
  const root = fixtureApp();
  try {
    const [running, after] = await inOwnTmp(async (tmp) => {
      const { harness } = await serveWorker({ config: join(root, "wrangler.jsonc") });
      const held = harnessDirs(tmp).map((dir) => {
        const names = readdirSync(join(tmp, dir));
        return { config: names.includes("wrangler.json"), devVars: names.some((name) => name.startsWith(".dev.vars")) };
      });
      await harness.close();
      return [held, harnessDirs(tmp)];
    });
    expect([running, after, readdirSync(root).filter((name) => name.startsWith(".wrangler-harness-"))]).toEqual([
      [{ config: true, devVars: false }],
      [],
      [],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("serves every relaxation armed under dev, as `forge cf dev` builds the Worker", async () => {
  const { harness, origin } = await serveWorker({ config: configUrl, entry: relaxUrl, vars: RELAX_VARS, dev: true });
  try {
    expect(await (await fetch(origin)).json()).toEqual(ARMED);
  } finally {
    await harness.close();
  }
});

test("keeps every relaxation armed after an update rebuilds a dev Worker", async () => {
  const { harness, origin } = await serveWorker({ config: configUrl, entry: relaxUrl, vars: RELAX_VARS, dev: true });
  try {
    await harness.update((current) => ({
      ...current,
      workers: current.workers.map((worker, i) =>
        i === 0 && !("config" in worker) ? { ...worker, vars: { ...worker.vars, FORGE_DEV_ORIGINS: "https://updated.example" } } : worker,
      ),
    }));
    expect(await (await fetch(origin)).json()).toEqual({ ...ARMED, extraOrigins: ["https://updated.example"] });
  } finally {
    await harness.close();
  }
});

test("serves every relaxation strict without dev, and leaves no forge-dev condition behind a dev start", async () => {
  const before = process.env.WRANGLER_BUILD_CONDITIONS;
  const { harness, origin } = await serveWorker({ config: configUrl, entry: relaxUrl, vars: RELAX_VARS });
  try {
    expect([await (await fetch(origin)).json(), process.env.WRANGLER_BUILD_CONDITIONS]).toEqual([STRICT, before]);
  } finally {
    await harness.close();
  }
});

test("answers armed and strict from dev and plain harnesses started together, and leaves the build conditions as it found them", async () => {
  const before = process.env.WRANGLER_BUILD_CONDITIONS;
  const served = await Promise.all([
    serveWorker({ config: configUrl, entry: relaxUrl, vars: RELAX_VARS, dev: true }),
    serveWorker({ config: configUrl, entry: relaxUrl, vars: RELAX_VARS }),
    serveWorker({ config: configUrl, entry: relaxUrl, vars: RELAX_VARS, dev: true }),
  ]);
  try {
    const answers = await Promise.all(served.map(({ origin }) => fetch(origin).then((res) => res.json())));
    expect([answers, process.env.WRANGLER_BUILD_CONDITIONS]).toEqual([[ARMED, STRICT, ARMED], before]);
  } finally {
    await Promise.all(served.map(({ harness }) => harness.close()));
  }
});

test("removes the derived config's directory when the Worker fails to start", async () => {
  const root = fixtureApp();
  try {
    const left = await inOwnTmp(async (tmp) => {
      const started = serveWorker({ config: join(root, "wrangler.jsonc"), entry: join(root, "missing.ts") });
      // Wrangler's own refusal of the missing entry, so the start got past the derived config's directory being made.
      await expect(started).rejects.toThrow(/missing\.ts/);
      return harnessDirs(tmp);
    });
    expect(left).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const SCHEME_WORKER = "export default { fetch: (request, env) => Response.json({ worker: env.NAME, protocol: new URL(request.url).protocol }) };\n";

function schemeFleet(): { root: string; primary: string; companion: string } {
  const root = mkdtempSync(join(tmpdir(), "forge-harness-scheme-"));
  writeFileSync(join(root, "worker.js"), SCHEME_WORKER);
  const config = (name: string, extra: Record<string, unknown>): string => {
    const path = join(root, `${name}.jsonc`);
    writeFileSync(path, JSON.stringify({ name, main: "worker.js", compatibility_date: "2026-01-01", vars: { NAME: name }, ...extra }));
    return path;
  };
  // The companion answers the harness's port as `127.0.0.1`, and the primary as `localhost`: one port, two hosts.
  return { root, primary: config("scheme-primary", {}), companion: config("scheme-companion", { routes: ["127.0.0.1/*"] }) };
}

test("tells the primary and a companion of an https harness `https:` on every request, across reloads of the companion", async () => {
  const { root, primary, companion } = schemeFleet();
  try {
    const served = await serveWorker({ config: primary, siteHost: "localhost", protocol: "https", with: [{ config: companion }] });
    try {
      const companionOrigin = Object.assign(new URL(served.origin), { hostname: "127.0.0.1" }).origin;
      const seen: unknown[] = [];
      for (const round of ["1", "2", "3", "4"]) {
        await served.setVars({ "scheme-companion": { ROUND: round } });
        for (const origin of [served.origin, companionOrigin]) seen.push(await (await served.harness.fetch(`${origin}/`)).json());
      }
      expect(seen).toEqual(
        Array.from({ length: 4 }, () => [
          { worker: "scheme-primary", protocol: "https:" },
          { worker: "scheme-companion", protocol: "https:" },
        ]).flat(),
      );
    } finally {
      await served.harness.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stamps the primary and a companion with one generation at the start and one higher on each setVars, and refuses a setVars setting it", async () => {
  const { root, primary, companion } = schemeFleet();
  try {
    const served = await serveWorker({ config: primary, with: [{ config: companion }] });
    try {
      const read = async (): Promise<unknown[]> =>
        Promise.all(
          ["scheme-primary", "scheme-companion"].map(async (name) => {
            const env = await served.harness.getWorker<Record<string, unknown>>(name).getEnv();
            return [env.FORGE_HARNESS_GENERATION, env.SITE_ORIGIN ?? null, env.ROUND ?? null];
          }),
        );
      const started = await read();
      const generation = Number((started[0] as unknown[])[0]);
      await served.setVars({ "scheme-companion": { ROUND: "1" } });
      const first = await read();
      await served.setVars({ "scheme-primary": { ROUND: "2" } });
      const second = await read();
      const refused = await served.setVars({ "scheme-companion": { ROUND: "3", FORGE_HARNESS_GENERATION: "0" } }).catch((error: unknown) => error);
      const after = await read();

      expect({ started, first, second, refused, after }).toEqual({
        started: [
          [String(generation), served.origin, null],
          [String(generation), null, null],
        ],
        first: [
          [String(generation + 1), served.origin, null],
          [String(generation + 1), null, "1"],
        ],
        second: [
          [String(generation + 2), served.origin, "2"],
          [String(generation + 2), null, "1"],
        ],
        refused: new Error("serveWorker: `setVars` for `scheme-companion` sets `FORGE_HARNESS_GENERATION`, a var the harness reserves for itself"),
        after: [
          [String(generation + 2), served.origin, "2"],
          [String(generation + 2), null, "1"],
        ],
      });
      expect(Number.isInteger(generation) && generation > 0).toBe(true);
    } finally {
      await served.harness.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dispatches fetchWorker over https to the named Worker whatever host the URL names, a path resolved against origin, and refuses a Worker it does not serve", async () => {
  const { root, primary, companion } = schemeFleet();
  try {
    const served = await serveWorker({ config: primary, siteHost: "localhost", protocol: "https", with: [{ config: companion }] });
    try {
      const companionRes = await served.fetchWorker("scheme-companion", "/");
      const companionBody: unknown = await companionRes.json();
      const primaryBody: unknown = await (await served.fetchWorker("scheme-primary", new URL("/", served.origin))).json();
      const refused = await served.fetchWorker("absent", "/").catch((error: unknown) => error);

      expect({ status: companionRes.status, companionBody, primaryBody, refused }).toEqual({
        status: 200,
        companionBody: { worker: "scheme-companion", protocol: "https:" },
        primaryBody: { worker: "scheme-primary", protocol: "https:" },
        refused: new Error("serveWorker: `fetchWorker` names `absent`, which is not a Worker this harness serves"),
      });
    } finally {
      await served.harness.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const BULK_BYTES = 4 * 1024 * 1024;

async function collectGarbage(rounds: number): Promise<void> {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  for (let round = 0; round < rounds; round += 1) {
    gc();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("keeps a fetchWorker body readable across garbage collections before it is read", async () => {
  const root = mkdtempSync(join(tmpdir(), "forge-harness-bulk-"));
  try {
    writeFileSync(join(root, "worker.js"), `export default { fetch: () => new Response("x".repeat(${BULK_BYTES})) };\n`);
    writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify({ name: "bulk", main: "worker.js", compatibility_date: "2026-01-01" }));
    const served = await serveWorker({ config: join(root, "wrangler.jsonc") });
    try {
      const res = await served.fetchWorker("bulk", "/");
      await collectGarbage(5);
      const body = await res.text();

      expect([body.length, body === "x".repeat(BULK_BYTES)]).toEqual([BULK_BYTES, true]);
    } finally {
      await served.harness.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
