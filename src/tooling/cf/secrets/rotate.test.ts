import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assessSecretValues } from "../../../config/secrets";
import type { RootSecretDefinition } from "../../../config/types";
import { CliError } from "../../cli/errors";
import { execute } from "../../cli/execute";
import type { CliContext, CliIO } from "../../cli/types";
import { gitWorkTree } from "../../cli/worktree.fixture";
import { stylePlain } from "../../term/color";
import { createSecretCommand } from "./commands";
import { assessRootGuards, computeRootAge, runSecretRotate, findSelectorFlip } from "./rotate";
import type { SecretCommandDeps, SelectorFlip } from "./types";

const secretsSource = join(import.meta.dir, "../../../config/secrets.ts");
const validationSource = join(import.meta.dir, "../../../validation/validation.ts");

const TOKEN = "edit-token-v4";
const EDIT_ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: TOKEN };
const SCRIPTS = "/client/v4/accounts/acc/workers/scripts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const YEAR_MS = 365 * DAY_MS;

const FIRST_AT = "2027-02-01T00:00:00Z";
const FLIP_AT = "2027-03-01T00:00:00Z";
const LATEST_AT = "2027-03-10T00:00:00Z";
const flipMs = Date.parse(FLIP_AT);
const SETTLED = flipMs + 30 * DAY_MS;

const LOCAL_A = "0123456789abcdef".repeat(4);
const LOCAL_B = "fedcba9876543210".repeat(4);

const HEX_SECRET = /^[0-9a-f]{64}$/;

const SANDBOX_REFUSAL =
  "Error: a deployed Worker's key is rotated on the host or in its pipeline, never in a workspace (IS_SANDBOX=1); here only the local `forge cf secret rotate ROOT` runs";

const TTL_ROOT = `APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [60_000, 3_600_000] }] },`;

function declarationSource(roots: string): string {
  return `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};

export const secrets = defineSecrets({
  ${roots}
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});
`;
}

type Vars = Readonly<Record<string, string>>;

interface Blocks {
  readonly top: Vars;
  readonly dev: Vars;
  readonly staging: Vars;
}

const APP_SLOTS = ["APP_KEY_A", "APP_KEY_B", "API_KEY"];

function wranglerSource(blocks: Blocks, required: readonly string[] = APP_SLOTS): string {
  const secrets = JSON.stringify({ required });
  return `// the app's Worker; every comment here survives a rotation
{
  "name": "app",
  "compatibility_date": "2026-01-01",
  "vars": ${JSON.stringify(blocks.top)}, // the top level's selector
  "secrets": ${secrets},
  "env": {
    "dev": { "vars": ${JSON.stringify(blocks.dev)}, "secrets": ${secrets} },
    /* staging serves the team */
    "staging": { "vars": ${JSON.stringify(blocks.staging)}, "secrets": ${secrets} }
  }
}
`;
}

function selectors(top: string | null, dev: string | null, staging: string | null): Blocks {
  const vars = (slot: string | null): Vars => (slot === null ? {} : { APP_KEY_ACTIVE: slot });
  return { top: vars(top), dev: vars(dev), staging: vars(staging) };
}

const apps: string[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) {
    chmodSync(app, 0o755);
    const secrets = join(app, ".forge", "secrets");
    if (existsSync(secrets)) chmodSync(secrets, 0o700);
    rmSync(app, { recursive: true, force: true });
  }
});

function freshApp(options: { roots?: string; wrangler?: string; declared?: boolean } = {}): string {
  const app = mkdtempSync(join(tmpdir(), "forge-secret-rotate-"));
  apps.push(app);
  writeFileSync(join(app, "wrangler.jsonc"), options.wrangler ?? wranglerSource(selectors("A", "A", "A")));
  if (options.declared ?? true) {
    mkdirSync(join(app, "src", "app"), { recursive: true });
    writeFileSync(join(app, "src", "app", "secrets.ts"), declarationSource(options.roots ?? TTL_ROOT));
  }
  return app;
}

const wranglerOf = (app: string) => readFileSync(join(app, "wrangler.jsonc"), "utf-8");

function tree(dir: string): string[] {
  return readdirSync(dir, { recursive: true }).map(String).sort();
}

const envelope = (result: unknown) => Response.json({ success: true, errors: [], messages: [], result });
const failure = (code: number, status = 400, message = `cloudflare error ${code}`) =>
  Response.json({ success: false, errors: [{ code, message }], messages: [], result: null }, { status });

type Binding = { type: "plain_text"; name: string; text: string } | { type: "secret_text"; name: string };

function version(vars: Vars, secrets: readonly string[] = ["APP_KEY_A", "APP_KEY_B", "API_KEY"]): Binding[] {
  return [
    ...Object.entries(vars).map(([name, text]): Binding => ({ type: "plain_text", name, text })),
    ...secrets.map((name): Binding => ({ type: "secret_text", name })),
  ];
}

const bound = (slot: string) => version({ APP_KEY_ACTIVE: slot, LOG_LEVEL: "info" });

interface Deployment {
  readonly at: string;
  readonly versions: readonly (readonly [string, number])[];
}

interface FakeWorker {
  readonly deployments: readonly Deployment[] | (() => Response);
  readonly versions: Readonly<Record<string, readonly Binding[] | (() => Response)>>;
  readonly patch?: (body: string) => Response;
}

const deployment = (at: string, ...versions: (readonly [string, number])[]): Deployment => ({ at, versions });

function listing(deployments: readonly Deployment[]): Response {
  return envelope({
    deployments: deployments.map((d, index) => ({
      id: `d${index}`,
      created_on: d.at,
      source: "wrangler",
      strategy: "percentage",
      versions: d.versions.map(([version_id, percentage]) => ({ version_id, percentage })),
    })),
  });
}

const HISTORY: readonly Deployment[] = [deployment(LATEST_AT, ["v3", 100]), deployment(FLIP_AT, ["v2", 100]), deployment(FIRST_AT, ["v1", 100])];

const DEPLOYED_A: FakeWorker = { deployments: HISTORY, versions: { v3: bound("A"), v2: bound("A"), v1: bound("B") } };

const DEPLOYED_B: FakeWorker = { deployments: HISTORY, versions: { v3: bound("B"), v2: bound("B"), v1: bound("A") } };

interface Sent {
  method: string;
  path: string;
  body: string;
}

function cloudflare(worker: FakeWorker): { fetch: typeof globalThis.fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : "";
    sent.push({ method, path: `${url.pathname}${url.search}`, body });
    if (method === "GET" && url.pathname.endsWith("/deployments")) {
      const { deployments } = worker;
      return typeof deployments === "function" ? deployments() : listing(deployments);
    }
    const versionId = /\/versions\/([^/]+)$/.exec(url.pathname)?.[1];
    if (method === "GET" && versionId !== undefined) {
      const answer = worker.versions[decodeURIComponent(versionId)];
      if (answer === undefined) return failure(9999);
      if (typeof answer === "function") return answer();
      return envelope({ id: versionId, number: 1, metadata: { created_on: FIRST_AT }, resources: { bindings: answer } });
    }
    if (method === "PATCH" && url.pathname.endsWith("/secrets-bulk")) return worker.patch?.(body) ?? envelope(null);
    return failure(9999);
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const requests = (sent: readonly Sent[]) => sent.map((s) => `${s.method} ${s.path}`);
const patches = (sent: readonly Sent[]) => sent.filter((s) => s.method === "PATCH");

function written(sent: readonly Sent[]): { slots: string[]; value: string | undefined } {
  const bodies = patches(sent).map((s) => JSON.parse(s.body) as { secrets: Record<string, { name: string; text: string; type: string }> });
  const entries = bodies.flatMap((b) => Object.entries(b.secrets));
  return { slots: entries.map(([slot]) => slot), value: entries[0]?.[1].text };
}

class ExitSignal extends Error {}

interface Run {
  exits: number[];
  out: string[];
  err: string[];
}

async function runRotate(app: string, argv: string[], deps: Omit<SecretCommandDeps, "cwd">): Promise<Run> {
  const run: Run = { exits: [], out: [], err: [] };
  let exited = false;
  const io: CliIO = {
    stdout: (message) => {
      if (!exited) run.out.push(message);
    },
    stderr: (message) => {
      if (!exited) run.err.push(message);
    },
    exit: (code) => {
      if (!exited) run.exits.push(code);
      exited = true;
      throw new ExitSignal();
    },
  };
  try {
    await execute(createSecretCommand({ cwd: app, ...deps }), ["rotate", ...argv], io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return run;
}

async function rotateStaging(app: string, worker: FakeWorker, now: number, extra: string[] = []) {
  const { fetch, sent } = cloudflare(worker);
  const run = await runRotate(app, ["APP_KEY", "--env", "staging", ...extra], { fetch, env: EDIT_ENV, now: () => now });
  return { ...run, sent };
}

const ROTATED_STAGING_OUT = [
  "wrote a fresh APP_KEY_B to app-staging in one write; it verifies and opens now, and signs once the flip deploys",
  'flipped APP_KEY_ACTIVE to "B" for env.staging in wrangler.jsonc: commit it; the Workers Builds deploy of that commit activates it',
];

const STAGING_READS = [
  `GET ${SCRIPTS}/app-staging/deployments?per_page=100&page=1`,
  `GET ${SCRIPTS}/app-staging/versions/v3`,
  `GET ${SCRIPTS}/app-staging/versions/v2`,
  `GET ${SCRIPTS}/app-staging/versions/v1`,
];

const STAGING_RECHECK = [`GET ${SCRIPTS}/app-staging/deployments?per_page=100&page=1`, `GET ${SCRIPTS}/app-staging/versions/v3`];

describe("forge cf secret rotate --env — the slot it writes", () => {
  it("writes a fresh value to the slot the deployed selector does not name, in one bulk call, and flips only that environment's selector", async () => {
    const app = freshApp();
    const run = await rotateStaging(app, DEPLOYED_A, SETTLED);
    const patch = patches(run.sent)[0];
    const body = JSON.parse(patch?.body ?? "{}") as { secrets: Record<string, { name: string; text: string; type: string }> };
    const value = body.secrets.APP_KEY_B?.text ?? "";
    expect([
      run.exits,
      run.out,
      run.err,
      requests(run.sent),
      Object.keys(body.secrets),
      body.secrets.APP_KEY_B?.name,
      body.secrets.APP_KEY_B?.type,
      HEX_SECRET.test(value),
      wranglerOf(app),
    ]).toEqual([
      [],
      ROTATED_STAGING_OUT,
      [],
      [...STAGING_READS, ...STAGING_RECHECK, `PATCH ${SCRIPTS}/app-staging/secrets-bulk`],
      ["APP_KEY_B"],
      "APP_KEY_B",
      "secret_text",
      true,
      wranglerSource(selectors("A", "A", "B")),
    ]);
  });

  it("shows the value it wrote nowhere but the PATCH body: not in any output, other request or the config", async () => {
    const app = freshApp();
    const run = await rotateStaging(app, DEPLOYED_A, SETTLED);
    const { value } = written(run.sent);
    const elsewhere = [...run.out, ...run.err, ...run.sent.filter((s) => s.method !== "PATCH").flatMap((s) => [s.path, s.body]), wranglerOf(app)];
    expect([HEX_SECRET.test(value ?? ""), elsewhere.filter((text) => value !== undefined && text.includes(value))]).toEqual([true, []]);
  });

  it("writes a fresh value each run, never one it read", async () => {
    const first = written((await rotateStaging(freshApp(), DEPLOYED_A, SETTLED)).sent).value;
    const second = written((await rotateStaging(freshApp(), DEPLOYED_A, SETTLED)).sent).value;
    expect([HEX_SECRET.test(first ?? ""), HEX_SECRET.test(second ?? ""), first === second]).toEqual([true, true, false]);
  });

  it('writes APP_KEY_A and flips to "A" when the deployed selector is "B"', async () => {
    const app = freshApp({ wrangler: wranglerSource(selectors("A", "A", "B")) });
    const run = await rotateStaging(app, DEPLOYED_B, SETTLED);
    expect([run.exits, written(run.sent).slots, run.out, wranglerOf(app)]).toEqual([
      [],
      ["APP_KEY_A"],
      [
        "wrote a fresh APP_KEY_A to app-staging in one write; it verifies and opens now, and signs once the flip deploys",
        'flipped APP_KEY_ACTIVE to "A" for env.staging in wrangler.jsonc: commit it; the Workers Builds deploy of that commit activates it',
      ],
      wranglerSource(selectors("A", "A", "A")),
    ]);
  });

  it("rotates the top-level Worker under --remote, flipping only the top-level selector", async () => {
    const app = freshApp();
    const { fetch, sent } = cloudflare(DEPLOYED_A);
    const run = await runRotate(app, ["APP_KEY", "--remote"], { fetch, env: EDIT_ENV, now: () => SETTLED });
    expect([run.exits, run.out, requests(sent), written(sent).slots, wranglerOf(app)]).toEqual([
      [],
      [
        "wrote a fresh APP_KEY_B to app in one write; it verifies and opens now, and signs once the flip deploys",
        'flipped APP_KEY_ACTIVE to "B" for the top level in wrangler.jsonc: commit it; the Workers Builds deploy of that commit activates it',
      ],
      [
        `GET ${SCRIPTS}/app/deployments?per_page=100&page=1`,
        `GET ${SCRIPTS}/app/versions/v3`,
        `GET ${SCRIPTS}/app/versions/v2`,
        `GET ${SCRIPTS}/app/versions/v1`,
        `GET ${SCRIPTS}/app/deployments?per_page=100&page=1`,
        `GET ${SCRIPTS}/app/versions/v3`,
        `PATCH ${SCRIPTS}/app/secrets-bulk`,
      ],
      ["APP_KEY_B"],
      wranglerSource(selectors("B", "A", "A")),
    ]);
  });

  it("reads the serving deployment by its creation time, whatever order the listing gives", async () => {
    const shuffled: FakeWorker = {
      ...DEPLOYED_A,
      deployments: [deployment(FIRST_AT, ["v1", 100]), deployment(LATEST_AT, ["v3", 100]), deployment(FLIP_AT, ["v2", 100])],
    };
    const run = await rotateStaging(freshApp(), shuffled, SETTLED);
    expect([run.exits, written(run.sent).slots]).toEqual([[], ["APP_KEY_B"]]);
  });

  it("reads each version once while judging the history, even where the serving version is also the newest in it", async () => {
    const run = await rotateStaging(freshApp(), DEPLOYED_A, SETTLED);
    expect(requests(run.sent).slice(0, STAGING_READS.length)).toEqual(STAGING_READS);
  });

  it("refuses, writing nothing, when the serving selector has moved by the time it writes", async () => {
    const app = freshApp();
    const before = wranglerOf(app);
    let listings = 0;
    const flipped = deployment("2027-03-20T00:00:00Z", ["v4", 100]);
    const worker: FakeWorker = {
      deployments: () => listing([...(listings++ === 0 ? [] : [flipped]), ...HISTORY]),
      versions: { ...DEPLOYED_A.versions, v4: bound("B") },
    };
    const run = await rotateStaging(app, worker, SETTLED);
    expect([run.exits, run.err, patches(run.sent), wranglerOf(app)]).toEqual([
      [1],
      [
        'Error: app-staging\'s deployed APP_KEY_ACTIVE now names "B" before APP_KEY_B was written, so a deploy may have landed; nothing was written. Re-run the rotation',
      ],
      [],
      before,
    ]);
  });

  for (const { name, second } of [
    { name: "a gradual deployment started", second: () => listing([deployment("2027-03-20T00:00:00Z", ["v3", 90], ["v4", 10]), ...HISTORY]) },
    { name: "the listing failed", second: () => failure(10000, 403) },
  ]) {
    it(`refuses, writing nothing, when ${name} between its two reads`, async () => {
      const app = freshApp();
      const before = wranglerOf(app);
      let listings = 0;
      const worker: FakeWorker = {
        deployments: () => (listings++ === 0 ? listing(HISTORY) : second()),
        versions: { ...DEPLOYED_A.versions, v4: bound("B") },
      };
      const run = await rotateStaging(app, worker, SETTLED);
      expect([listings, run.exits, run.err, patches(run.sent), wranglerOf(app)]).toEqual([
        2,
        [1],
        [
          "Error: app-staging's deployed APP_KEY_ACTIVE could not be read again before APP_KEY_B was written, so a deploy may have landed; nothing was written. Re-run the rotation",
        ],
        [],
        before,
      ]);
    });
  }

  it("stops reading the history once the flip is found", async () => {
    const longer: FakeWorker = {
      deployments: [...HISTORY, deployment("2027-01-01T00:00:00Z", ["v0", 100])],
      versions: { ...DEPLOYED_A.versions, v0: bound("A") },
    };
    const run = await rotateStaging(freshApp(), longer, SETTLED);
    expect(requests(run.sent)).toEqual([...STAGING_READS, ...STAGING_RECHECK, `PATCH ${SCRIPTS}/app-staging/secrets-bulk`]);
  });
});

describe("forge cf secret rotate --env — the secret is written before the config", () => {
  it("leaves wrangler.jsonc unchanged when the write is refused, without the upstream message, which can echo the value", async () => {
    const app = freshApp();
    const before = wranglerOf(app);
    const echoing: FakeWorker = { ...DEPLOYED_A, patch: (body) => failure(10021, 400, `rejected ${body}`) };
    const run = await rotateStaging(app, echoing, SETTLED);
    const { value } = written(run.sent);
    expect([run.exits, run.out, run.err, wranglerOf(app), [...run.out, ...run.err].filter((line) => line.includes(value ?? "-"))]).toEqual([
      [1],
      [],
      [
        "Error: APP_KEY_B was not written to app-staging; wrangler.jsonc is unchanged: writing the secrets failed: request failed — Cloudflare error 10021 — HTTP 400 (message withheld: it can echo the request body)",
      ],
      before,
      [],
    ]);
  });

  const MAY_HAVE_LANDED =
    "Error: APP_KEY_B may have been written to app-staging; wrangler.jsonc is unchanged: writing the secrets failed: network error. Re-run the rotation: it writes APP_KEY_B afresh and flips the selector";
  const NOT_WRITTEN = "Error: APP_KEY_B was not written to app-staging; wrangler.jsonc is unchanged: writing the secrets failed: ";

  for (const { name, reported, patch, expected } of [
    {
      name: "a connection reset during the write",
      reported: "possibly written, naming the re-run",
      patch: (): Response => {
        throw new TypeError("connection reset by peer");
      },
      expected: MAY_HAVE_LANDED,
    },
    {
      name: "a timeout during the write",
      reported: "possibly written, naming the re-run",
      patch: (): Response => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
      expected: MAY_HAVE_LANDED,
    },
    {
      name: "a 502 from Cloudflare's edge during the write",
      reported: "possibly written, naming the re-run",
      patch: () => failure(10013, 502),
      expected:
        "Error: APP_KEY_B may have been written to app-staging; wrangler.jsonc is unchanged: writing the secrets failed: request failed — Cloudflare error 10013 — HTTP 502 (message withheld: it can echo the request body). Re-run the rotation: it writes APP_KEY_B afresh and flips the selector",
    },
    {
      name: "a 500 during the write",
      reported: "possibly written, naming the re-run",
      patch: () => failure(10013, 500),
      expected:
        "Error: APP_KEY_B may have been written to app-staging; wrangler.jsonc is unchanged: writing the secrets failed: request failed — Cloudflare error 10013 — HTTP 500 (message withheld: it can echo the request body). Re-run the rotation: it writes APP_KEY_B afresh and flips the selector",
    },
    {
      name: "a write refused with a 403",
      reported: "not written",
      patch: () => failure(10021, 403),
      expected: `${NOT_WRITTEN}auth failed — CLOUDFLARE_API_TOKEN is rejected or lacks "Workers Scripts" (Read to report, Edit to change) · code 10021`,
    },
    {
      name: "a write Cloudflare answered with a refusal",
      reported: "not written",
      patch: () => failure(10021),
      expected: `${NOT_WRITTEN}request failed — Cloudflare error 10021 — HTTP 400 (message withheld: it can echo the request body)`,
    },
  ]) {
    it(`reports ${name} as ${reported}, the config unchanged`, async () => {
      const app = freshApp();
      const before = wranglerOf(app);
      const run = await rotateStaging(app, { ...DEPLOYED_A, patch }, SETTLED);
      expect([run.exits, run.out, run.err, patches(run.sent).length, wranglerOf(app)]).toEqual([[1], [], [expected], 1, before]);
    });
  }

  it("never drafts a Worker that vanished before the write: one PATCH, no upload, the config unchanged", async () => {
    const app = freshApp();
    const before = wranglerOf(app);
    const run = await rotateStaging(app, { ...DEPLOYED_A, patch: () => failure(10007, 404) }, SETTLED);
    expect([run.exits, requests(run.sent), wranglerOf(app)]).toEqual([
      [1],
      [...STAGING_READS, ...STAGING_RECHECK, `PATCH ${SCRIPTS}/app-staging/secrets-bulk`],
      before,
    ]);
  });

  it("refuses over a version not fully deployed, naming how to settle it, the config unchanged", async () => {
    const app = freshApp();
    const before = wranglerOf(app);
    const run = await rotateStaging(app, { ...DEPLOYED_A, patch: () => failure(10215) }, SETTLED);
    expect([run.exits, run.err, wranglerOf(app)]).toEqual([
      [1],
      [
        "Error: APP_KEY_B was not written to app-staging; wrangler.jsonc is unchanged: app-staging's latest uploaded version is not the one deployed (Cloudflare error 10215): it may be a preview build's upload, and promoting the latest upload would put it in production. Nothing was written; deploy the production commit: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard, then run again",
      ],
      before,
    ]);
  });

  it("names the selector edit to make by hand when the key was written but the config could not be", async () => {
    const app = freshApp();
    const before = wranglerOf(app);
    chmodSync(app, 0o555);
    const run = await rotateStaging(app, DEPLOYED_A, SETTLED);
    chmodSync(app, 0o755);
    expect([run.exits, run.out, run.err, patches(run.sent).length, wranglerOf(app)]).toEqual([
      [1],
      [],
      ['Error: the key was written, but wrangler.jsonc was not: set `env.staging.vars.APP_KEY_ACTIVE` to "B" in wrangler.jsonc by hand'],
      1,
      before,
    ]);
  });

  it("keeps an edit saved to the config while the key was being written, and names the selector edit to make by hand", async () => {
    const app = freshApp();
    const edited = wranglerOf(app).replace("{", "{ // saved meanwhile");
    const patch = () => {
      writeFileSync(join(app, "wrangler.jsonc"), edited);
      return envelope(null);
    };
    const run = await rotateStaging(app, { ...DEPLOYED_A, patch }, SETTLED);
    expect([run.exits, run.out, run.err, wranglerOf(app)]).toEqual([
      [1],
      [],
      ['Error: the key was written, but wrangler.jsonc was not: set `env.staging.vars.APP_KEY_ACTIVE` to "B" in wrangler.jsonc by hand'],
      edited,
    ]);
  });
});

describe("forge cf secret rotate --env — one pending rotation at most", () => {
  const PENDING =
    'Error: a rotation of APP_KEY is waiting for a deploy: wrangler.jsonc names "B", the deployed Worker "A". Deploy it, or revert the selector';

  for (const extra of [[], ["--force"]]) {
    it(`refuses while the committed selector differs from the deployed one${extra.length > 0 ? ", --force included" : ""}`, async () => {
      const app = freshApp({ wrangler: wranglerSource(selectors("A", "A", "B")) });
      const before = tree(app);
      const run = await rotateStaging(app, DEPLOYED_A, SETTLED, extra);
      expect([run.exits, run.out, run.err, patches(run.sent), tree(app), wranglerOf(app)]).toEqual([
        [1],
        [],
        [PENDING],
        [],
        before,
        wranglerSource(selectors("A", "A", "B")),
      ]);
    });
  }

  it("refuses a second rotation before the first is deployed, having written once", async () => {
    const app = freshApp();
    const { fetch, sent } = cloudflare(DEPLOYED_A);
    const deps = { fetch, env: EDIT_ENV, now: () => SETTLED };
    const first = await runRotate(app, ["APP_KEY", "--env", "staging"], deps);
    const second = await runRotate(app, ["APP_KEY", "--env", "staging", "--force"], deps);
    expect([first.exits, second.exits, second.err, written(sent).slots, wranglerOf(app)]).toEqual([
      [],
      [1],
      [PENDING],
      ["APP_KEY_B"],
      wranglerSource(selectors("A", "A", "B")),
    ]);
  });
});

describe("forge cf secret rotate --env — the ttl guard", () => {
  const ttlRefusal = (left: string) =>
    [
      "Error: APP_KEY cannot be rotated yet; nothing was written:",
      `  ttl: ${left} left of 0d 1h 0m since the flip deployed at ${FLIP_AT}`,
      "`--force` overrides the ttl guard only, for leak recovery",
    ].join("\n");

  it("refuses before the longest TTL has passed since the deployed flip, naming what is left and --force", async () => {
    const app = freshApp();
    const run = await rotateStaging(app, DEPLOYED_A, flipMs + 30 * MINUTE_MS);
    expect([run.exits, run.err, patches(run.sent), wranglerOf(app)]).toEqual([
      [1],
      [ttlRefusal("0d 0h 30m")],
      [],
      wranglerSource(selectors("A", "A", "A")),
    ]);
  });

  it("waits for the longest TTL, not the shortest", async () => {
    const run = await rotateStaging(freshApp(), DEPLOYED_A, flipMs + 2 * MINUTE_MS);
    expect([run.exits, run.err]).toEqual([[1], [ttlRefusal("0d 0h 58m")]]);
  });

  it("rotates once exactly the longest TTL has passed", async () => {
    const run = await rotateStaging(freshApp(), DEPLOYED_A, flipMs + HOUR_MS);
    expect([run.exits, written(run.sent).slots]).toEqual([[], ["APP_KEY_B"]]);
  });

  it("measures from the deployment that flipped the selector, not the latest deployment", async () => {
    const run = await rotateStaging(freshApp(), DEPLOYED_A, Date.parse(LATEST_AT) + 30 * MINUTE_MS);
    expect([run.exits, written(run.sent).slots]).toEqual([[], ["APP_KEY_B"]]);
  });

  it("waives an unmet ttl guard under --force, saying tokens under the overwritten key die", async () => {
    const app = freshApp();
    const run = await rotateStaging(app, DEPLOYED_A, flipMs + 30 * MINUTE_MS, ["--force"]);
    expect([run.exits, run.out, run.err, written(run.sent).slots, wranglerOf(app)]).toEqual([
      [],
      ROTATED_STAGING_OUT,
      ["--force waived the ttl guard: every token still in flight under the key APP_KEY_B held dies now"],
      ["APP_KEY_B"],
      wranglerSource(selectors("A", "A", "B")),
    ]);
  });

  it("says nothing about waiving when --force had no unmet ttl guard to waive", async () => {
    const run = await rotateStaging(freshApp(), DEPLOYED_A, SETTLED, ["--force"]);
    expect([run.exits, run.err]).toEqual([[], []]);
  });
});

describe("forge cf secret rotate --env — the at-rest and pseudonym guards", () => {
  const SWEPT_AFTER = "2027-03-05T12:00:00Z";
  const BEFORE_FLIP = "2027-02-20T00:00:00Z";
  const FUTURE = "2027-04-01T00:00:00Z";

  const cases: { case: string; guard: string; domain?: string; force: boolean; detail: string | null }[] = [];
  for (const force of [false, true]) {
    cases.push(
      {
        case: "an at-rest guard with no sweep recorded for this Worker",
        guard: `{ kind: "at-rest", swept: { "app": ${JSON.stringify(SWEPT_AFTER)} } }`,
        force,
        detail:
          'at-rest: no swept instant recorded for app-staging; set `swept: { "app-staging": "<ISO instant>" }` once the app\'s `deriveAtRestKeyId` sweep finds no row under the inactive key in that Worker',
      },
      {
        case: "an auth root's at-rest guard with nothing swept, naming checkAuthKeysRetirable and purgeStaleTotpSecrets",
        guard: `{ kind: "at-rest" }`,
        domain: "auth",
        force,
        detail:
          'at-rest: no swept instant recorded for app-staging; set `swept: { "app-staging": "<ISO instant>" }` once `checkAuthKeysRetirable` answers true in that Worker; `purgeStaleTotpSecrets` bounds the wait',
      },
      {
        case: "an at-rest guard swept before the deployed flip",
        guard: `{ kind: "at-rest", swept: { "app-staging": ${JSON.stringify(BEFORE_FLIP)} } }`,
        force,
        detail: `at-rest: swept at ${BEFORE_FLIP}, before the flip deployed at ${FLIP_AT}`,
      },
      {
        case: "an at-rest guard swept in the future",
        guard: `{ kind: "at-rest", swept: { "app-staging": ${JSON.stringify(FUTURE)} } }`,
        force,
        detail: `at-rest: swept for app-staging is dated in the future, ${FUTURE}`,
      },
      {
        case: "a pseudonym guard with no re-index recorded",
        guard: `{ kind: "pseudonym" }`,
        force,
        detail:
          'pseudonym: no reindexed instant recorded for app-staging; set `reindexed: { "app-staging": "<ISO instant>" }` once every pseudonym in that Worker\'s store is under the active key',
      },
      {
        case: "a pseudonym guard re-indexed before the deployed flip",
        guard: `{ kind: "pseudonym", reindexed: { "app-staging": ${JSON.stringify(BEFORE_FLIP)} } }`,
        force,
        detail: `pseudonym: re-indexed at ${BEFORE_FLIP}, before the flip deployed at ${FLIP_AT}`,
      },
      {
        case: "a pseudonym guard re-indexed in the future",
        guard: `{ kind: "pseudonym", reindexed: { "app-staging": ${JSON.stringify(FUTURE)} } }`,
        force,
        detail: `pseudonym: reindexed for app-staging is dated in the future, ${FUTURE}`,
      },
      {
        case: "an at-rest guard swept after the deployed flip",
        guard: `{ kind: "at-rest", swept: { "app-staging": ${JSON.stringify(SWEPT_AFTER)} } }`,
        force,
        detail: null,
      },
      {
        case: "an at-rest guard swept at the very instant of the deployed flip",
        guard: `{ kind: "at-rest", swept: { "app-staging": ${JSON.stringify(FLIP_AT)} } }`,
        force,
        detail: null,
      },
      {
        case: "a pseudonym guard re-indexed after the deployed flip, in a zone offset",
        guard: `{ kind: "pseudonym", reindexed: { "app-staging": "2027-03-05T14:00:00.250+02:00" } }`,
        force,
        detail: null,
      },
    );
  }

  for (const { case: name, guard, domain, force, detail } of cases) {
    const verb = detail === null ? "rotates past" : "refuses";
    it(`${verb} ${name}${force ? " under --force" : ""}`, async () => {
      const app = freshApp({ roots: `APP_KEY: { kind: "root", domain: "${domain ?? "app"}", guards: [${guard}] },` });
      const run = await rotateStaging(app, DEPLOYED_A, SETTLED, force ? ["--force"] : []);
      if (detail === null) {
        expect([run.exits, run.err, written(run.sent).slots]).toEqual([[], [], ["APP_KEY_B"]]);
        return;
      }
      expect([run.exits, run.err, patches(run.sent), wranglerOf(app)]).toEqual([
        [1],
        [`Error: APP_KEY cannot be rotated yet; nothing was written:\n  ${detail}`],
        [],
        wranglerSource(selectors("A", "A", "A")),
      ]);
    });
  }

  it("lists every unmet guard in one refusal, and under --force still refuses on all but the ttl guard", async () => {
    const roots = `APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [3_600_000] }, { kind: "at-rest" }, { kind: "pseudonym" }] },`;
    const plain = await rotateStaging(freshApp({ roots }), DEPLOYED_A, flipMs + 30 * MINUTE_MS);
    const forced = await rotateStaging(freshApp({ roots }), DEPLOYED_A, flipMs + 30 * MINUTE_MS, ["--force"]);
    const atRest =
      '  at-rest: no swept instant recorded for app-staging; set `swept: { "app-staging": "<ISO instant>" }` once the app\'s `deriveAtRestKeyId` sweep finds no row under the inactive key in that Worker';
    const pseudonym =
      '  pseudonym: no reindexed instant recorded for app-staging; set `reindexed: { "app-staging": "<ISO instant>" }` once every pseudonym in that Worker\'s store is under the active key';
    expect([plain.err, forced.err, patches([...plain.sent, ...forced.sent])]).toEqual([
      [
        [
          "Error: APP_KEY cannot be rotated yet; nothing was written:",
          `  ttl: 0d 0h 30m left of 0d 1h 0m since the flip deployed at ${FLIP_AT}`,
          atRest,
          pseudonym,
          "`--force` overrides the ttl guard only, for leak recovery",
        ].join("\n"),
      ],
      [["Error: APP_KEY cannot be rotated yet; nothing was written:", atRest, pseudonym].join("\n")],
      [],
    ]);
  });
});

describe("forge cf secret rotate --env — reading the deployed flip from the history", () => {
  const ALL_GUARDS = `APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [3_600_000] }, { kind: "at-rest" }, { kind: "pseudonym" }] },`;

  const NEVER: FakeWorker = { deployments: HISTORY, versions: { v3: bound("A"), v2: bound("A"), v1: bound("A") } };
  const assertedRoots = (instant: string) =>
    `APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest", swept: { "app-staging": ${JSON.stringify(instant)} } }, { kind: "pseudonym", reindexed: { "app-staging": ${JSON.stringify(instant)} } }] },`;

  it("still needs both recorded instants when the readable history never changed the selector, since older history may be gone", async () => {
    const app = freshApp({ roots: ALL_GUARDS });
    const run = await rotateStaging(app, NEVER, SETTLED);
    expect([run.exits, run.err, patches(run.sent), wranglerOf(app)]).toEqual([
      [1],
      [
        [
          "Error: APP_KEY cannot be rotated yet; nothing was written:",
          '  at-rest: no swept instant recorded for app-staging; set `swept: { "app-staging": "<ISO instant>" }` once the app\'s `deriveAtRestKeyId` sweep finds no row under the inactive key in that Worker',
          '  pseudonym: no reindexed instant recorded for app-staging; set `reindexed: { "app-staging": "<ISO instant>" }` once every pseudonym in that Worker\'s store is under the active key',
        ].join("\n"),
      ],
      [],
      wranglerSource(selectors("A", "A", "A")),
    ]);
  });

  for (const [name, instant] of [
    ["at its oldest deployment", FIRST_AT],
    ["at now", new Date(SETTLED).toISOString()],
  ] as const) {
    it(`rotates a history that never changed the selector once both instants are recorded ${name}`, async () => {
      const run = await rotateStaging(freshApp({ roots: assertedRoots(instant) }), NEVER, SETTLED);
      expect([run.exits, run.err, written(run.sent).slots]).toEqual([[], [], ["APP_KEY_B"]]);
    });
  }

  it("refuses instants dated before the oldest readable deployment when the history never changed the selector, since they may predate the flip", async () => {
    const stale = "2027-01-31T23:59:59Z";
    const run = await rotateStaging(freshApp({ roots: assertedRoots(stale) }), NEVER, SETTLED);
    expect([run.exits, run.err, patches(run.sent)]).toEqual([
      [1],
      [
        [
          "Error: APP_KEY cannot be rotated yet; nothing was written:",
          `  at-rest: swept at ${stale}, before the flip deployed at or before ${FIRST_AT}`,
          `  pseudonym: re-indexed at ${stale}, before the flip deployed at or before ${FIRST_AT}`,
        ].join("\n"),
      ],
      [],
    ]);
  });

  it("refuses an instant dated in the future when the history never changed the selector", async () => {
    const future = new Date(SETTLED + MINUTE_MS).toISOString();
    const run = await rotateStaging(freshApp({ roots: assertedRoots(future) }), NEVER, SETTLED);
    expect([run.exits, run.err, patches(run.sent)]).toEqual([
      [1],
      [
        [
          "Error: APP_KEY cannot be rotated yet; nothing was written:",
          `  at-rest: swept for app-staging is dated in the future, ${future}`,
          `  pseudonym: reindexed for app-staging is dated in the future, ${future}`,
        ].join("\n"),
      ],
      [],
    ]);
  });

  it("judges the ttl of a history that never changed the selector as a lower bound from its oldest deployment", async () => {
    const run = await rotateStaging(freshApp(), NEVER, Date.parse(FIRST_AT) + 30 * MINUTE_MS);
    expect([run.exits, run.err, patches(run.sent)]).toEqual([
      [1],
      [
        [
          "Error: APP_KEY cannot be rotated yet; nothing was written:",
          `  ttl: at most 0d 0h 30m left of 0d 1h 0m since the flip deployed at or before ${FIRST_AT}`,
          "`--force` overrides the ttl guard only, for leak recovery",
        ].join("\n"),
      ],
      [],
    ]);
  });

  const deleted: { case: string; reply: () => Response }[] = [
    { case: "a 404", reply: () => failure(1234, 404) },
    { case: "a not-found code", reply: () => failure(10009, 400) },
  ];
  for (const { case: name, reply } of deleted) {
    it(`reads a deleted older version (${name}) as a lower bound: "at most" what is left, flipped "at or before" the oldest readable deploy`, async () => {
      const truncated: FakeWorker = { ...DEPLOYED_A, versions: { v3: bound("A"), v2: bound("A"), v1: reply } };
      const run = await rotateStaging(freshApp(), truncated, flipMs + 30 * MINUTE_MS);
      expect([run.exits, run.err, patches(run.sent)]).toEqual([
        [1],
        [
          [
            "Error: APP_KEY cannot be rotated yet; nothing was written:",
            `  ttl: at most 0d 0h 30m left of 0d 1h 0m since the flip deployed at or before ${FLIP_AT}`,
            "`--force` overrides the ttl guard only, for leak recovery",
          ].join("\n"),
        ],
        [],
      ]);
    });
  }

  it("refuses an assertion dated before the oldest readable deploy when older history is deleted", async () => {
    const truncated: FakeWorker = { ...DEPLOYED_A, versions: { v3: bound("A"), v2: bound("A"), v1: () => failure(10009, 404) } };
    const roots = `APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest", swept: { "app-staging": "2027-02-28T23:59:59Z" } }] },`;
    const run = await rotateStaging(freshApp({ roots }), truncated, SETTLED);
    expect([run.exits, run.err]).toEqual([
      [1],
      [
        `Error: APP_KEY cannot be rotated yet; nothing was written:\n  at-rest: swept at 2027-02-28T23:59:59Z, before the flip deployed at or before ${FLIP_AT}`,
      ],
    ]);
  });

  it("dates the flip at the later deployment when a gradual split across both slots sits in the history", async () => {
    const mixed: FakeWorker = {
      deployments: [deployment(LATEST_AT, ["v3", 100]), deployment(FLIP_AT, ["v2a", 50], ["v2b", 50]), deployment(FIRST_AT, ["v1", 100])],
      versions: { v3: bound("A"), v2a: bound("A"), v2b: bound("B"), v1: bound("B") },
    };
    const run = await rotateStaging(freshApp(), mixed, Date.parse(LATEST_AT) + 30 * MINUTE_MS);
    expect([run.exits, run.err]).toEqual([
      [1],
      [
        [
          "Error: APP_KEY cannot be rotated yet; nothing was written:",
          `  ttl: 0d 0h 30m left of 0d 1h 0m since the flip deployed at ${LATEST_AT}`,
          "`--force` overrides the ttl guard only, for leak recovery",
        ].join("\n"),
      ],
    ]);
  });

  it("dates the flip at the first deployment binding the selector when older versions bind none", async () => {
    const introduced: FakeWorker = { ...DEPLOYED_A, versions: { v3: bound("A"), v2: bound("A"), v1: version({ LOG_LEVEL: "info" }) } };
    const run = await rotateStaging(freshApp(), introduced, flipMs + 30 * MINUTE_MS);
    expect(run.err).toEqual([
      [
        "Error: APP_KEY cannot be rotated yet; nothing was written:",
        `  ttl: 0d 0h 30m left of 0d 1h 0m since the flip deployed at ${FLIP_AT}`,
        "`--force` overrides the ttl guard only, for leak recovery",
      ].join("\n"),
    ]);
  });
});

describe("forge cf secret rotate --env — refused before any write, in order", () => {
  const sandboxed: { case: string; argv: string[]; env: Record<string, string> }[] = [
    { case: "--env staging", argv: ["APP_KEY", "--env", "staging"], env: { ...EDIT_ENV, IS_SANDBOX: "1" } },
    { case: "--env dev", argv: ["APP_KEY", "--env", "dev"], env: { ...EDIT_ENV, IS_SANDBOX: "1" } },
    { case: "--remote", argv: ["APP_KEY", "--remote"], env: { ...EDIT_ENV, IS_SANDBOX: "1" } },
    { case: "--env staging --force", argv: ["APP_KEY", "--env", "staging", "--force"], env: { ...EDIT_ENV, IS_SANDBOX: "1" } },
    { case: "--env staging with no credential set", argv: ["APP_KEY", "--env", "staging"], env: { IS_SANDBOX: "1" } },
    { case: "an undeclared root on an undeclared environment", argv: ["NOPE", "--env", "nope"], env: { IS_SANDBOX: "1" } },
  ];
  for (const { case: name, argv, env } of sandboxed) {
    it(`refuses ${name} inside a workspace before reading config, credentials or Cloudflare`, async () => {
      const app = freshApp();
      const before = tree(app);
      const { fetch, sent } = cloudflare(DEPLOYED_A);
      const run = await runRotate(app, argv, { fetch, env, now: () => SETTLED });
      expect([run.exits, run.out, run.err, sent, tree(app), wranglerOf(app)]).toEqual([
        [1],
        [],
        [SANDBOX_REFUSAL],
        [],
        before,
        wranglerSource(selectors("A", "A", "A")),
      ]);
    });
  }

  const refusals: { case: string; argv: string[]; env?: Record<string, string>; app?: () => string; message: string }[] = [
    {
      case: "--env with --remote",
      argv: ["APP_KEY", "--env", "staging", "--remote"],
      message: "Error: --env names an environment's Worker and --remote the top level's; pass one",
    },
    { case: "no key root named", argv: ["--env", "staging"], message: "Error: name the key root to rotate" },
    {
      case: "two key roots named",
      argv: ["APP_KEY", "AUTH_KEY", "--env", "staging"],
      message: 'Error: Command "rotate" requires at most 1 argument(s), got 2',
    },
    {
      case: "an undeclared root",
      argv: ["NOPE", "--env", "staging"],
      message: "Error: NOPE is not a key root the declaration holds; it declares APP_KEY",
    },
    {
      case: "a provided secret's name",
      argv: ["API_KEY", "--env", "staging"],
      message: "Error: API_KEY is not a key root the declaration holds; it declares APP_KEY",
    },
    {
      case: "an app with no declaration",
      argv: ["APP_KEY", "--env", "staging"],
      app: () => freshApp({ declared: false }),
      message: "Error: no secrets declaration at src/app/secrets.ts beside the config, so no key root is declared",
    },
    {
      case: "an environment the config does not declare",
      argv: ["APP_KEY", "--env", "nope"],
      message: "Error: `nope` is not an environment the wrangler config declares",
    },
    {
      case: "a committed selector that is neither A nor B",
      argv: ["APP_KEY", "--env", "staging"],
      app: () => freshApp({ wrangler: wranglerSource(selectors("A", "A", "C")) }),
      message:
        'Error: `env.staging` does not set the var `APP_KEY_ACTIVE` to "A" or "B": set `env.staging`\'s var `APP_KEY_ACTIVE` to "A" or "B"; nothing was written',
    },
    {
      case: "a committed selector that is absent",
      argv: ["APP_KEY", "--env", "staging"],
      app: () => freshApp({ wrangler: wranglerSource(selectors("A", "A", null)) }),
      message:
        'Error: `env.staging` does not set the var `APP_KEY_ACTIVE` to "A" or "B": run `forge cf sync --commit`, which sets it; nothing was written',
    },
    {
      case: "a slot missing from secrets.required",
      argv: ["APP_KEY", "--env", "staging"],
      app: () => freshApp({ wrangler: wranglerSource(selectors("A", "A", "A"), ["APP_KEY_A", "API_KEY"]) }),
      message:
        "Error: `env.staging` does not list `APP_KEY_B`, a slot of the key root `APP_KEY`, in `secrets.required`: run `forge cf sync --commit`, which sets it; nothing was written",
    },
    {
      case: "the local test environment, before any credential read",
      argv: ["APP_KEY", "--env", "test"],
      env: {},
      message:
        "Error: `test` is served only by `forge cf dev --tests` and never deployed; name a deployed environment with --env, or drop it for the top level",
    },
    {
      case: "the local dev environment, before any credential read",
      argv: ["APP_KEY", "--env", "dev"],
      env: {},
      message:
        "Error: `dev` is served only by `forge cf dev` and never deployed; name a deployed environment with --env, or drop it for the top level",
    },
    {
      case: "unset credentials, naming the Workers Scripts Edit scope",
      argv: ["APP_KEY", "--env", "staging"],
      env: {},
      message:
        "Error: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Account → Workers Scripts → Edit. Make it at https://dash.cloudflare.com/profile/api-tokens",
    },
  ];
  for (const { case: name, argv, env, app: make, message } of refusals) {
    it(`refuses ${name} before any request`, async () => {
      const app = make?.() ?? freshApp();
      const before = tree(app);
      const source = wranglerOf(app);
      const { fetch, sent } = cloudflare(DEPLOYED_A);
      const run = await runRotate(app, argv, { fetch, env: env ?? EDIT_ENV, now: () => SETTLED });
      expect([run.exits, run.out, run.err, sent, tree(app), wranglerOf(app)]).toEqual([[1], [], [message], [], before, source]);
    });
  }

  it("refuses a problem in another block or about another name no more than sync would", async () => {
    const app = freshApp({ wrangler: wranglerSource({ ...selectors("C", "A", "A") }, [...APP_SLOTS, "LEFTOVER"]) });
    const run = await rotateStaging(app, DEPLOYED_A, SETTLED);
    expect([run.exits, written(run.sent).slots]).toEqual([[], ["APP_KEY_B"]]);
  });

  const deployed: { case: string; worker: FakeWorker; message: string }[] = [
    {
      case: "a Worker Cloudflare does not hold",
      worker: { deployments: () => failure(10007, 404), versions: {} },
      message:
        "Error: APP_KEY cannot be rotated on app-staging: it is not deployed; run `forge cf sync --env staging --commit`, then deploy it: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard",
    },
    {
      case: "a Worker with no deployment",
      worker: { deployments: [], versions: {} },
      message:
        "Error: APP_KEY cannot be rotated on app-staging: it is not deployed; run `forge cf sync --env staging --commit`, then deploy it: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard",
    },
    {
      case: "a gradual deployment in progress",
      worker: { ...DEPLOYED_A, deployments: [deployment(LATEST_AT, ["v3", 90], ["v2", 10]), deployment(FLIP_AT, ["v2", 100])] },
      message:
        "Error: APP_KEY cannot be rotated on app-staging: a gradual deployment is in progress across 2 versions; finish it in the dashboard by sending 100% of traffic to the version that should serve",
    },
    {
      case: "a serving version binding no selector",
      worker: { ...DEPLOYED_A, versions: { ...DEPLOYED_A.versions, v3: version({ LOG_LEVEL: "info" }) } },
      message:
        'Error: APP_KEY cannot be rotated on app-staging: its serving version does not bind APP_KEY_ACTIVE to "A" or "B"; deploy the selector first: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard',
    },
    {
      case: "a serving version binding a selector that is neither A nor B",
      worker: { ...DEPLOYED_A, versions: { ...DEPLOYED_A.versions, v3: bound("C") } },
      message:
        'Error: APP_KEY cannot be rotated on app-staging: its serving version does not bind APP_KEY_ACTIVE to "A" or "B"; deploy the selector first: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard',
    },
    {
      case: "a serving version holding the selector as a secret, not a var",
      worker: { ...DEPLOYED_A, versions: { ...DEPLOYED_A.versions, v3: version({}, ["APP_KEY_A", "APP_KEY_B", "APP_KEY_ACTIVE"]) } },
      message:
        'Error: APP_KEY cannot be rotated on app-staging: its serving version does not bind APP_KEY_ACTIVE to "A" or "B"; deploy the selector first: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard',
    },
    {
      case: "a serving version missing a slot",
      worker: { ...DEPLOYED_A, versions: { ...DEPLOYED_A.versions, v3: version({ APP_KEY_ACTIVE: "A" }, ["APP_KEY_A"]) } },
      message:
        "Error: APP_KEY cannot be rotated on app-staging: its serving version holds no secret APP_KEY_B; run `forge cf sync --env staging --commit`",
    },
    {
      case: "a serving version holding a slot as a plain var, not a secret",
      worker: { ...DEPLOYED_A, versions: { ...DEPLOYED_A.versions, v3: version({ APP_KEY_ACTIVE: "A", APP_KEY_B: "x" }, ["APP_KEY_A"]) } },
      message:
        "Error: APP_KEY cannot be rotated on app-staging: its serving version holds no secret APP_KEY_B; run `forge cf sync --env staging --commit`",
    },
    {
      case: "a token refused on the deployments listing",
      worker: { deployments: () => failure(10000, 403), versions: {} },
      message:
        'Error: APP_KEY cannot be rotated on app-staging: reading its deployments failed: auth failed — CLOUDFLARE_API_TOKEN is rejected or lacks "Workers Scripts" (Read to report, Edit to change) · code 10000',
    },
    {
      case: "a failed history read other than a deleted version, without the upstream message",
      worker: { ...DEPLOYED_A, versions: { ...DEPLOYED_A.versions, v1: () => failure(10021, 400, "upstream detail") } },
      message:
        "Error: APP_KEY cannot be rotated on app-staging: reading its deployments failed: request failed — Cloudflare error 10021 — HTTP 400 (message withheld: it can echo the request body)",
    },
  ];
  for (const { case: name, worker, message } of deployed) {
    it(`refuses ${name} before any write`, async () => {
      const app = freshApp();
      const run = await rotateStaging(app, worker, SETTLED);
      expect([run.exits, run.out, run.err, patches(run.sent), wranglerOf(app)]).toEqual([
        [1],
        [],
        [message],
        [],
        wranglerSource(selectors("A", "A", "A")),
      ]);
    });
  }

  const undatedRefusal = (id: string, createdOn: string) =>
    `Error: APP_KEY cannot be rotated on app-staging: Cloudflare lists its deployment ${JSON.stringify(id)} as created on ${JSON.stringify(createdOn)}, which is not a time, so no guard or age can be judged from its history`;

  const undated: { case: string; roots?: string; worker: FakeWorker; message: string }[] = [
    {
      case: "an undated serving deployment",
      worker: {
        ...DEPLOYED_A,
        deployments: [deployment("not-a-date", ["v3", 100]), deployment(FLIP_AT, ["v2", 100]), deployment(FIRST_AT, ["v1", 100])],
      },
      message: undatedRefusal("d0", "not-a-date"),
    },
    {
      case: "an undated deployment deep in the history, past where the walk to the flip stops",
      worker: { deployments: [...HISTORY, deployment("", ["v0", 100])], versions: { ...DEPLOYED_A.versions, v0: bound("A") } },
      message: undatedRefusal("d3", ""),
    },
    {
      case: "an undated flip under an at-rest guard swept before it, which would otherwise read as met",
      roots: `APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest", swept: { "app-staging": "2027-02-20T00:00:00Z" } }] },`,
      worker: {
        ...DEPLOYED_A,
        deployments: [deployment(LATEST_AT, ["v3", 100]), deployment("yesterday", ["v2", 100]), deployment(FIRST_AT, ["v1", 100])],
      },
      message: undatedRefusal("d1", "yesterday"),
    },
  ];
  for (const { case: name, roots, worker, message } of undated) {
    it(`refuses ${name}, reading no version and writing nothing`, async () => {
      const app = freshApp(roots === undefined ? {} : { roots });
      const run = await rotateStaging(app, worker, SETTLED);
      expect([run.exits, run.out, run.err, requests(run.sent), wranglerOf(app)]).toEqual([
        [1],
        [],
        [message],
        [STAGING_READS[0]],
        wranglerSource(selectors("A", "A", "A")),
      ]);
    });
  }

  it("refuses an undated deployment as an external failure, not a usage error", async () => {
    const app = freshApp();
    const { fetch } = cloudflare({ ...DEPLOYED_A, deployments: [deployment("not-a-date", ["v3", 100])] });
    const error = await runSecretRotate(
      ["APP_KEY"],
      { env: "staging", remote: false, force: false, check: false },
      { cwd: app, fetch, env: EDIT_ENV, now: () => SETTLED },
    ).catch((caught: unknown) => caught);
    expect([error instanceof CliError && error.kind, (error as Error).message]).toEqual([
      "external",
      undatedRefusal("d0", "not-a-date").slice("Error: ".length),
    ]);
  });
});

describe("forge cf secret rotate — local", () => {
  function seededApp(wrangler = wranglerSource(selectors("A", "A", "A")), mode = 0o600): string {
    const app = freshApp({ wrangler });
    const dir = join(app, ".forge", "secrets");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "generated.json"), `${JSON.stringify({ APP_KEY_A: LOCAL_A, APP_KEY_B: LOCAL_B }, null, 2)}\n`);
    chmodSync(join(dir, "generated.json"), mode);
    return app;
  }

  it("seeds slots the local store keeps as valid, so a rotation regenerates only the one it names", () => {
    const root: RootSecretDefinition = { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] };
    expect([...assessSecretValues({ APP_KEY: root }, { APP_KEY_A: LOCAL_A, APP_KEY_B: LOCAL_B }).values()]).toEqual(["ok", "ok"]);
  });

  const generatedOf = (app: string) =>
    JSON.parse(readFileSync(join(app, ".forge", "secrets", "generated.json"), "utf-8")) as Record<string, string>;

  it("regenerates the inactive slot, flips only env.dev's selector and says the guards were skipped, inside a workspace and with no request", async () => {
    const app = seededApp();
    const { fetch, sent } = cloudflare(DEPLOYED_A);
    const run = await runRotate(app, ["APP_KEY"], { fetch, env: { IS_SANDBOX: "1" } });
    const generated = generatedOf(app);
    const file = join(app, ".forge", "secrets", "generated.json");
    expect([
      run.exits,
      run.out,
      run.err,
      sent,
      generated.APP_KEY_A,
      HEX_SECRET.test(generated.APP_KEY_B ?? ""),
      generated.APP_KEY_B === LOCAL_B,
      statSync(file).mode & 0o777,
      wranglerOf(app),
      [...run.out, ...run.err].filter((line) => line.includes(generated.APP_KEY_B ?? "-") || line.includes(LOCAL_A)),
    ]).toEqual([
      [],
      [
        "regenerated APP_KEY_B in .forge/secrets/generated.json",
        'flipped APP_KEY_ACTIVE to "B" in env.dev in wrangler.jsonc',
        "guards skipped: local values are throwaway",
      ],
      [],
      [],
      LOCAL_A,
      true,
      false,
      0o600,
      wranglerSource(selectors("A", "B", "A")),
      [],
    ]);
  });

  it('regenerates APP_KEY_A and flips env.dev to "A" when env.dev names "B", leaving the top level as it was', async () => {
    const app = seededApp(wranglerSource(selectors("B", "B", "A")));
    const run = await runRotate(app, ["APP_KEY"], { env: { IS_SANDBOX: "1" } });
    const generated = generatedOf(app);
    expect([run.exits, generated.APP_KEY_B, HEX_SECRET.test(generated.APP_KEY_A ?? ""), generated.APP_KEY_A === LOCAL_A, wranglerOf(app)]).toEqual([
      [],
      LOCAL_B,
      true,
      false,
      wranglerSource(selectors("B", "A", "A")),
    ]);
  });

  it("reads the inactive slot from env.dev, not the top level", async () => {
    const app = seededApp(wranglerSource(selectors("B", "A", "A")));
    const run = await runRotate(app, ["APP_KEY"], { env: { IS_SANDBOX: "1" } });
    const generated = generatedOf(app);
    expect([run.exits, generated.APP_KEY_A, HEX_SECRET.test(generated.APP_KEY_B ?? ""), generated.APP_KEY_B === LOCAL_B]).toEqual([
      [],
      LOCAL_A,
      true,
      false,
    ]);
  });

  it("leaves a rotation waiting for its deploy in place, the top level still naming its committed slot", async () => {
    const app = seededApp(wranglerSource(selectors("B", "A", "A")));
    const run = await runRotate(app, ["APP_KEY"], { env: { IS_SANDBOX: "1" } });
    expect([run.exits, wranglerOf(app)]).toEqual([[], wranglerSource(selectors("B", "B", "A"))]);
  });

  it("rotates with no top-level selector, since it reads only env.dev", async () => {
    const app = seededApp(wranglerSource(selectors(null, "A", "A")));
    const run = await runRotate(app, ["APP_KEY"], { env: { IS_SANDBOX: "1" } });
    expect([run.exits, run.err, wranglerOf(app)]).toEqual([[], [], wranglerSource(selectors(null, "B", "A"))]);
  });

  it("generates both slots when generated.json does not exist yet", async () => {
    const app = freshApp();
    const run = await runRotate(app, ["APP_KEY"], { env: { IS_SANDBOX: "1" } });
    const generated = generatedOf(app);
    expect([
      run.exits,
      Object.keys(generated).sort(),
      HEX_SECRET.test(generated.APP_KEY_A ?? ""),
      HEX_SECRET.test(generated.APP_KEY_B ?? ""),
    ]).toEqual([[], ["APP_KEY_A", "APP_KEY_B"], true, true]);
  });

  it("refuses a generated.json readable beyond its owner, leaving it and wrangler.jsonc as they were", async () => {
    const app = seededApp(undefined, 0o644);
    const before = readFileSync(join(app, ".forge", "secrets", "generated.json"), "utf-8");
    const run = await runRotate(app, ["APP_KEY"], { env: { IS_SANDBOX: "1" } });
    expect([run.exits, run.err, readFileSync(join(app, ".forge", "secrets", "generated.json"), "utf-8"), wranglerOf(app)]).toEqual([
      [1],
      ["Error: nothing was written: .forge/secrets/generated.json: chmod 600 .forge/secrets/generated.json: it is 644, readable beyond its owner"],
      before,
      wranglerSource(selectors("A", "A", "A")),
    ]);
  });

  it("refuses in a work tree that does not ignore `.forge/`, leaving generated.json and wrangler.jsonc as they were", async () => {
    const app = seededApp();
    gitWorkTree(app, { ignore: "node_modules/\n" });
    const before = readFileSync(join(app, ".forge", "secrets", "generated.json"), "utf-8");
    const run = await runRotate(app, ["APP_KEY"], { env: { IS_SANDBOX: "1" } });
    expect([run.exits, run.out, run.err, readFileSync(join(app, ".forge", "secrets", "generated.json"), "utf-8"), wranglerOf(app)]).toEqual([
      [1],
      [],
      [
        "Error: nothing was written: .forge/secrets/generated.json: add `.forge/` to .gitignore: git would commit this file; .forge/secrets/provided.json: add `.forge/` to .gitignore: git would commit this file",
      ],
      before,
      wranglerSource(selectors("A", "A", "A")),
    ]);
  });

  it("refuses while git tracks generated.json, naming the untrack step, leaving it as it was", async () => {
    const app = seededApp();
    gitWorkTree(app, { ignore: ".forge/\n", track: [".forge/secrets/generated.json"] });
    const before = readFileSync(join(app, ".forge", "secrets", "generated.json"), "utf-8");
    const run = await runRotate(app, ["APP_KEY"], { env: { IS_SANDBOX: "1" } });
    expect([run.exits, run.err, readFileSync(join(app, ".forge", "secrets", "generated.json"), "utf-8"), wranglerOf(app)]).toEqual([
      [1],
      [
        "Error: nothing was written: .forge/secrets/generated.json: untrack it: `git rm --cached .forge/secrets/generated.json`; add `.forge/` to .gitignore; if a commit holds it, treat each value in it as leaked",
      ],
      before,
      wranglerSource(selectors("A", "A", "A")),
    ]);
  });

  it("rotates in a work tree that ignores `.forge/`", async () => {
    const app = seededApp();
    gitWorkTree(app, { ignore: ".forge/\n" });
    const run = await runRotate(app, ["APP_KEY"], { env: { IS_SANDBOX: "1" } });
    expect([run.exits, run.out[0], generatedOf(app).APP_KEY_B === LOCAL_B]).toEqual([
      [],
      "regenerated APP_KEY_B in .forge/secrets/generated.json",
      false,
    ]);
  });

  it("names the env.dev selector edit to make by hand when the slot was regenerated but the config could not be written", async () => {
    const app = seededApp();
    const before = wranglerOf(app);
    chmodSync(app, 0o555);
    const run = await runRotate(app, ["APP_KEY"], { env: { IS_SANDBOX: "1" } });
    chmodSync(app, 0o755);
    expect([run.exits, run.out, run.err, generatedOf(app).APP_KEY_B === LOCAL_B, wranglerOf(app)]).toEqual([
      [1],
      [],
      ['Error: APP_KEY_B was regenerated, but wrangler.jsonc was not written: set `env.dev.vars.APP_KEY_ACTIVE` to "B" in wrangler.jsonc by hand'],
      false,
      before,
    ]);
  });

  const UNSET_DEV_SELECTOR = 'Error: `env.dev` does not set the var `APP_KEY_ACTIVE` to "A" or "B"';
  const NO_DEV_BLOCK =
    "Error: wrangler.jsonc declares no `env.dev`, the block a local rotation flips: declare `env.dev` in wrangler.jsonc, then run `forge cf sync --commit` to set its `APP_KEY_ACTIVE`";
  const required = JSON.stringify({ required: APP_SLOTS });

  const refusals: { case: string; argv: string[]; wrangler?: string; message: string }[] = [
    {
      case: "--force, which means nothing without guards",
      argv: ["APP_KEY", "--force"],
      message: "Error: local rotation checks no guard; --force means something only for a deployed Worker",
    },
    {
      case: "--check with no deployed target",
      argv: ["APP_KEY", "--check"],
      message: "Error: --check judges a deployed Worker; pass --env X, or --remote for the top level",
    },
    { case: "an undeclared root", argv: ["NOPE"], message: "Error: NOPE is not a key root the declaration holds; it declares APP_KEY" },
    {
      case: "an env.dev with no selector",
      argv: ["APP_KEY"],
      wrangler: wranglerSource(selectors("A", null, "A")),
      message: `${UNSET_DEV_SELECTOR}: run \`forge cf sync --commit\`, which sets it; nothing was written`,
    },
    {
      case: "an env.dev selector that is neither A nor B",
      argv: ["APP_KEY"],
      wrangler: wranglerSource(selectors("A", "C", "A")),
      message: `${UNSET_DEV_SELECTOR}: set \`env.dev\`'s var \`APP_KEY_ACTIVE\` to "A" or "B"; nothing was written`,
    },
    {
      case: "a config with no env.dev block",
      argv: ["APP_KEY"],
      wrangler: `{
  "name": "app",
  "compatibility_date": "2026-01-01",
  "vars": {"APP_KEY_ACTIVE":"A"},
  "secrets": ${required},
  "env": {
    "staging": { "vars": {"APP_KEY_ACTIVE":"A"}, "secrets": ${required} }
  }
}
`,
      message: NO_DEV_BLOCK,
    },
    {
      case: "a config with no env block at all",
      argv: ["APP_KEY"],
      wrangler: `{
  "name": "app",
  "compatibility_date": "2026-01-01",
  "vars": {"APP_KEY_ACTIVE":"A"},
  "secrets": ${required}
}
`,
      message: NO_DEV_BLOCK,
    },
  ];
  for (const { case: name, argv, wrangler, message } of refusals) {
    it(`refuses ${name}, writing nothing`, async () => {
      const app = seededApp(wrangler);
      const before = tree(app);
      const source = wranglerOf(app);
      const run = await runRotate(app, argv, { env: { IS_SANDBOX: "1" } });
      expect([run.exits, run.out, run.err, tree(app), wranglerOf(app), generatedOf(app)]).toEqual([
        [1],
        [],
        [message],
        before,
        source,
        { APP_KEY_A: LOCAL_A, APP_KEY_B: LOCAL_B },
      ]);
    });
  }
  const SEEDED = `${JSON.stringify({ APP_KEY_A: LOCAL_A, APP_KEY_B: LOCAL_B }, null, 2)}\n`;

  function seed(path: string): void {
    mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(path, SEEDED, { encoding: "utf-8", mode: 0o600 });
  }

  const linked: { name: string; link: (app: string, elsewhere: string) => string; reason: string }[] = [
    {
      name: "`.forge`",
      link: (app, elsewhere) => {
        seed(join(elsewhere, "secrets", "generated.json"));
        symlinkSync(elsewhere, join(app, ".forge"));
        return join(app, ".forge");
      },
      reason: "is a symbolic link; forge keeps its local files in a real folder, so replace the link with a directory",
    },
    {
      name: "`.forge/secrets`",
      link: (app, elsewhere) => {
        seed(join(elsewhere, "generated.json"));
        mkdirSync(join(app, ".forge"), { mode: 0o700 });
        symlinkSync(elsewhere, join(app, ".forge", "secrets"));
        return join(app, ".forge", "secrets");
      },
      reason: "is a symbolic link; forge keeps its local files in a real folder, so replace the link with a directory",
    },
    {
      name: "generated.json",
      link: (app, elsewhere) => {
        seed(join(elsewhere, "generated.json"));
        mkdirSync(join(app, ".forge", "secrets"), { recursive: true, mode: 0o700 });
        symlinkSync(join(elsewhere, "generated.json"), join(app, ".forge", "secrets", "generated.json"));
        return join(app, ".forge", "secrets", "generated.json");
      },
      reason: "is a symbolic link; forge keeps its local files as real files, so replace the link with the file itself",
    },
  ];

  for (const { name, link, reason } of linked) {
    it(`refuses a linked ${name}, naming it, flipping no selector and leaving the link's target byte-identical`, async () => {
      const app = freshApp();
      const elsewhere = mkdtempSync(join(tmpdir(), "forge-secret-rotate-elsewhere-"));
      apps.push(elsewhere);
      const path = link(app, elsewhere);
      const before = tree(elsewhere).map((entry) => [entry, statSync(join(elsewhere, entry)).mode & 0o777]);
      const { fetch, sent } = cloudflare(DEPLOYED_A);
      const run = await runRotate(app, ["APP_KEY"], { fetch, env: { IS_SANDBOX: "1" } });
      const generated = name === "`.forge`" ? join(elsewhere, "secrets", "generated.json") : join(elsewhere, "generated.json");
      expect([
        run.exits,
        run.out,
        run.err,
        wranglerOf(app),
        tree(elsewhere).map((entry) => [entry, statSync(join(elsewhere, entry)).mode & 0o777]),
        readFileSync(generated, "utf-8"),
        sent,
        [...run.out, ...run.err].filter((line) => line.includes(LOCAL_A) || line.includes(LOCAL_B)),
      ]).toEqual([[1], [], [`Error: ${path} ${reason}`], wranglerSource(selectors("A", "A", "A")), before, SEEDED, [], []]);
    });
  }
});

describe("forge cf secret rotate --check", () => {
  const READ_ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "read-token" };

  function rows(out: readonly string[]): string[][] {
    return out
      .join("\n")
      .split("\n")
      .filter((line) => /[A-Za-z0-9≥]/.test(line))
      .map((line) =>
        line
          .split(/[│|]/)
          .map((cell) => cell.trim())
          .filter((cell) => cell !== ""),
      );
  }

  async function check(app: string, worker: FakeWorker, now: number, argv: string[] = ["APP_KEY", "--env", "staging"]) {
    const { fetch, sent } = cloudflare(worker);
    const run = await runRotate(app, ["--check", ...argv], { fetch, env: { ...READ_ENV, IS_SANDBOX: "1" }, now: () => now });
    return { ...run, sent, rows: rows(run.out) };
  }

  const HEADER = ["root", "deployed", "committed", "pending", "age", "max age", "state"];

  it("exits non-zero once a root has been live one millisecond past a year, its default max age", async () => {
    const run = await check(freshApp(), DEPLOYED_A, flipMs + YEAR_MS + 1);
    expect([run.exits, run.rows]).toEqual([[1], [HEADER, ["APP_KEY", "A", "A", "no", "365d 0h 0m", "365d 0h 0m", "overdue"]]]);
  });

  it("passes at exactly one year, reading only, inside a workspace", async () => {
    const run = await check(freshApp(), DEPLOYED_A, flipMs + YEAR_MS);
    expect([run.exits, run.rows, run.sent.filter((s) => s.method !== "GET")]).toEqual([
      [],
      [HEADER, ["APP_KEY", "A", "A", "no", "365d 0h 0m", "365d 0h 0m", "ok"]],
      [],
    ]);
  });

  it("holds a root to its declared maxAgeMs", async () => {
    const roots = `APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }], maxAgeMs: ${90 * DAY_MS} },`;
    const run = await check(freshApp({ roots }), DEPLOYED_A, flipMs + 91 * DAY_MS);
    expect([run.exits, run.rows]).toEqual([[1], [HEADER, ["APP_KEY", "A", "A", "no", "91d 0h 0m", "90d 0h 0m", "overdue"]]]);
  });

  const NEVER: FakeWorker = { deployments: HISTORY, versions: { v3: bound("A"), v2: bound("A"), v1: bound("A") } };
  const NEVER_NOTE = `(no flip since ${FIRST_AT}, the oldest readable deployment)`;

  it("measures a root that never flipped from its oldest deployment, which can be overdue", async () => {
    const run = await checkAtWidth(200, NEVER, Date.parse(FIRST_AT) + YEAR_MS + DAY_MS);
    expect([run.exits, rows([run.out])]).toEqual([
      [1],
      [HEADER, ["APP_KEY", "A", "A", "no", `≥ 366d 0h 0m ${NEVER_NOTE}`, "365d 0h 0m", "overdue"]],
    ]);
  });

  it("passes a root that never flipped under the max age, marking its age as at least that from the oldest readable deployment", async () => {
    const run = await checkAtWidth(200, NEVER, Date.parse(FIRST_AT) + 20 * DAY_MS);
    expect([run.exits, rows([run.out])]).toEqual([[], [HEADER, ["APP_KEY", "A", "A", "no", `≥ 20d 0h 0m ${NEVER_NOTE}`, "365d 0h 0m", "ok"]]]);
  });

  it("fails on a lower bound already past the max age when older history is deleted", async () => {
    const truncated: FakeWorker = { ...DEPLOYED_A, versions: { v3: bound("A"), v2: bound("A"), v1: () => failure(10009, 404) } };
    const run = await check(freshApp(), truncated, flipMs + YEAR_MS + DAY_MS);
    expect([run.exits, run.rows.find((row) => row[0] === "APP_KEY")?.at(-1)]).toEqual([[1], "overdue"]);
  });

  async function checkAtWidth(width: number, worker: FakeWorker, now: number) {
    const { fetch } = cloudflare(worker);
    const out: string[] = [];
    const exits: number[] = [];
    const ctx: CliContext = {
      io: { stdout: (message) => out.push(message), stderr: () => {}, exit: ((code: number) => exits.push(code)) as (code: number) => never },
      out: stylePlain,
      err: stylePlain,
      width,
    };
    const flags = { env: "staging", remote: false, force: false, check: true };
    await runSecretRotate(["APP_KEY"], flags, { cwd: freshApp(), fetch, env: READ_ENV, now: () => now }, ctx);
    return { exits, out: out.join("\n") };
  }

  const TRUNCATED: FakeWorker = { ...DEPLOYED_A, versions: { v3: bound("A"), v2: bound("A"), v1: () => failure(10009, 404) } };

  it("passes on a lower bound under the max age, marking the age as at least that and why", async () => {
    const run = await checkAtWidth(200, TRUNCATED, flipMs + 30 * DAY_MS);
    expect([run.exits, rows([run.out])]).toEqual([
      [],
      [HEADER, ["APP_KEY", "A", "A", "no", `≥ 30d 0h 0m (history before ${FLIP_AT} is deleted)`, "365d 0h 0m", "ok"]],
    ]);
  });

  const notes: { case: string; worker: FakeWorker; now: number; note: string }[] = [
    { case: "deleted-history", worker: TRUNCATED, now: flipMs + 30 * DAY_MS, note: `(history before ${FLIP_AT} is deleted)` },
    { case: "no-flip", worker: NEVER, now: Date.parse(FIRST_AT) + 20 * DAY_MS, note: NEVER_NOTE },
  ];
  for (const { case: name, worker, now, note } of notes) {
    it(`keeps the whole ${name} note at 80 columns, wrapping it rather than clipping it`, async () => {
      const run = await checkAtWidth(80, worker, now);
      const unwrapped = run.out.replace(/[\s│─┌┐└┘├┤┬┴┼]/g, "");
      expect([run.out.includes("…"), unwrapped.includes(note.replace(/\s/g, ""))]).toEqual([false, true]);
    });
  }

  it("shows a pending rotation without failing on it", async () => {
    const app = freshApp({ wrangler: wranglerSource(selectors("A", "A", "B")) });
    const run = await check(app, DEPLOYED_A, SETTLED);
    expect([run.exits, run.rows]).toEqual([[], [HEADER, ["APP_KEY", "A", "B", "yes", "30d 0h 0m", "365d 0h 0m", "pending"]]]);
  });

  it("reports a committed selector that is missing rather than refusing", async () => {
    const app = freshApp({ wrangler: wranglerSource(selectors("A", "A", null)) });
    const run = await check(app, DEPLOYED_A, SETTLED);
    expect([run.exits, run.rows]).toEqual([[], [HEADER, ["APP_KEY", "A", "unset", "yes", "30d 0h 0m", "365d 0h 0m", "pending"]]]);
  });

  it("checks every declared root when none is named, failing when any one is overdue", async () => {
    const roots = `${TTL_ROOT}\n  AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "ttl", ttlMs: [60_000] }], maxAgeMs: ${10 * DAY_MS} },`;
    const vars = { APP_KEY_ACTIVE: "A", AUTH_KEY_ACTIVE: "B" };
    const wrangler = wranglerSource({ top: vars, dev: vars, staging: vars }, [...APP_SLOTS, "AUTH_KEY_A", "AUTH_KEY_B"]);
    const both = (slot: string, auth: string) =>
      version({ APP_KEY_ACTIVE: slot, AUTH_KEY_ACTIVE: auth }, [...APP_SLOTS, "AUTH_KEY_A", "AUTH_KEY_B"]);
    const worker: FakeWorker = { deployments: HISTORY, versions: { v3: both("A", "B"), v2: both("A", "B"), v1: both("B", "A") } };
    const run = await check(freshApp({ roots, wrangler }), worker, SETTLED, ["--env", "staging"]);
    expect([run.exits, run.rows]).toEqual([
      [1],
      [HEADER, ["APP_KEY", "A", "A", "no", "30d 0h 0m", "365d 0h 0m", "ok"], ["AUTH_KEY", "B", "B", "no", "30d 0h 0m", "10d 0h 0m", "overdue"]],
    ]);
  });

  it("fails on a worker whose newest deployment is undated, printing no table", async () => {
    const worker: FakeWorker = {
      ...DEPLOYED_A,
      deployments: [deployment("not-a-date", ["v3", 100]), deployment(FLIP_AT, ["v2", 100]), deployment(FIRST_AT, ["v1", 100])],
    };
    const run = await check(freshApp(), worker, SETTLED);
    expect([run.exits, run.out, run.err]).toEqual([
      [1],
      [],
      [
        'Error: APP_KEY cannot be rotated on app-staging: Cloudflare lists its deployment "d0" as created on "not-a-date", which is not a time, so no guard or age can be judged from its history',
      ],
    ]);
  });

  const refusals: { case: string; argv: string[]; env: Record<string, string>; message: string }[] = [
    {
      case: "--force with --check",
      argv: ["--check", "--force", "APP_KEY", "--env", "staging"],
      env: READ_ENV,
      message: "Error: --check reads only, so --force means nothing with it",
    },
    {
      case: "unset credentials, naming the Workers Scripts Read scope",
      argv: ["--check", "APP_KEY", "--env", "staging"],
      env: {},
      message:
        "Error: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Account → Workers Scripts → Read. Make it at https://dash.cloudflare.com/profile/api-tokens",
    },
  ];
  for (const { case: name, argv, env, message } of refusals) {
    it(`refuses ${name} before any request`, async () => {
      const { fetch, sent } = cloudflare(DEPLOYED_A);
      const run = await runRotate(freshApp(), argv, { fetch, env, now: () => SETTLED });
      expect([run.exits, run.out, run.err, sent]).toEqual([[1], [], [message], []]);
    });
  }
});

describe("findSelectorFlip", () => {
  const cases: { case: string; samples: Parameters<typeof findSelectorFlip>[0]; expected: SelectorFlip }[] = [
    {
      case: "dates the flip at the oldest deployment of the newest unbroken run",
      samples: [
        { createdOn: LATEST_AT, selector: "B" },
        { createdOn: FLIP_AT, selector: "B" },
        { createdOn: FIRST_AT, selector: "A" },
      ],
      expected: { kind: "flipped", at: FLIP_AT },
    },
    {
      case: "ends the run at a gradual split across both slots",
      samples: [
        { createdOn: LATEST_AT, selector: "B" },
        { createdOn: FLIP_AT, selector: "mixed" },
      ],
      expected: { kind: "flipped", at: LATEST_AT },
    },
    {
      case: "ends the run at a deployment that bound no selector",
      samples: [
        { createdOn: LATEST_AT, selector: "A" },
        { createdOn: FLIP_AT, selector: "absent" },
      ],
      expected: { kind: "flipped", at: LATEST_AT },
    },
    {
      case: "answers never when the readable history never changed",
      samples: [
        { createdOn: LATEST_AT, selector: "A" },
        { createdOn: FIRST_AT, selector: "A" },
      ],
      expected: { kind: "never", since: FIRST_AT },
    },
    { case: "answers never for a lone deployment", samples: [{ createdOn: FLIP_AT, selector: "A" }], expected: { kind: "never", since: FLIP_AT } },
    {
      case: "answers a lower bound at the oldest readable deployment when a deleted version ends the history",
      samples: [
        { createdOn: LATEST_AT, selector: "A" },
        { createdOn: FLIP_AT, selector: "A" },
        { createdOn: FIRST_AT, selector: "deleted" },
      ],
      expected: { kind: "before", at: FLIP_AT },
    },
  ];
  for (const { case: name, samples, expected } of cases) {
    it(name, () => {
      expect(findSelectorFlip(samples)).toEqual(expected);
    });
  }
});

describe("computeRootAge", () => {
  const cases: { case: string; flip: SelectorFlip; expected: ReturnType<typeof computeRootAge> }[] = [
    { case: "measures from a known flip", flip: { kind: "flipped", at: FLIP_AT }, expected: { ms: DAY_MS, lowerBound: false } },
    {
      case: "marks a never-flipped root's age from its oldest deployment as a lower bound, since the history may be cut short",
      flip: { kind: "never", since: FLIP_AT },
      expected: { ms: DAY_MS, lowerBound: true },
    },
    {
      case: "marks an age measured past deleted history as a lower bound",
      flip: { kind: "before", at: FLIP_AT },
      expected: { ms: DAY_MS, lowerBound: true },
    },
  ];
  for (const { case: name, flip, expected } of cases) {
    it(name, () => {
      expect(computeRootAge(flip, flipMs + DAY_MS)).toEqual(expected);
    });
  }
});

describe("assessRootGuards", () => {
  const FLIPPED: SelectorFlip = { kind: "flipped", at: FLIP_AT };
  const ttlRoot: RootSecretDefinition = { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [60_000, 3_600_000] }] };
  const judgeTtl = (now: number, force: boolean, flip: SelectorFlip = FLIPPED) =>
    assessRootGuards({ root: "APP_KEY", definition: ttlRoot, scriptName: "app", flip, now, force });

  it("meets the ttl guard at exactly the longest TTL", () => {
    expect(judgeTtl(flipMs + HOUR_MS, false)).toEqual([
      { kind: "ttl", met: true, waived: false, detail: `the longest TTL, 0d 1h 0m, has passed since the flip deployed at ${FLIP_AT}` },
    ]);
  });

  it("leaves it unmet and forceable one millisecond before", () => {
    expect(judgeTtl(flipMs + HOUR_MS - 1, false)).toEqual([
      { kind: "ttl", met: false, forceable: true, detail: `0d 0h 0m left of 0d 1h 0m since the flip deployed at ${FLIP_AT}` },
    ]);
  });

  it("waives it under force, keeping what was left", () => {
    expect(judgeTtl(flipMs + 30 * MINUTE_MS, true)).toEqual([
      { kind: "ttl", met: true, waived: true, detail: `0d 0h 30m left of 0d 1h 0m since the flip deployed at ${FLIP_AT}` },
    ]);
  });

  it("judges a history showing no flip as a lower bound from its oldest deployment, which force still waives", () => {
    const never: SelectorFlip = { kind: "never", since: FLIP_AT };
    const detail = `at most 0d 0h 30m left of 0d 1h 0m since the flip deployed at or before ${FLIP_AT}`;
    expect([judgeTtl(flipMs + 30 * MINUTE_MS, false, never), judgeTtl(flipMs + 30 * MINUTE_MS, true, never)]).toEqual([
      [{ kind: "ttl", met: false, forceable: true, detail }],
      [{ kind: "ttl", met: true, waived: true, detail }],
    ]);
  });

  it("never waives an assertion guard under force", () => {
    const definition: RootSecretDefinition = {
      kind: "root",
      domain: "app",
      guards: [
        { kind: "pseudonym", reindexed: { app: "2027-02-01T00:00:00Z" } },
        { kind: "at-rest", swept: { app: "2027-02-01T00:00:00Z" } },
      ],
    };
    const verdicts = assessRootGuards({ root: "APP_KEY", definition, scriptName: "app", flip: FLIPPED, now: SETTLED, force: true });
    expect(verdicts.map((verdict) => [verdict.kind, verdict.met])).toEqual([
      ["pseudonym", false],
      ["at-rest", false],
    ]);
  });

  it("reads only the named Worker's assertion", () => {
    const definition: RootSecretDefinition = {
      kind: "root",
      domain: "app",
      guards: [{ kind: "at-rest", swept: { "app-staging": "2027-03-05T00:00:00Z", app: "2027-02-01T00:00:00Z" } }],
    };
    const judge = (scriptName: string) =>
      assessRootGuards({ root: "APP_KEY", definition, scriptName, flip: FLIPPED, now: SETTLED, force: false })[0]?.met;
    expect([judge("app-staging"), judge("app")]).toEqual([true, false]);
  });

  it("ignores an assertion reached only through the prototype", () => {
    const definition: RootSecretDefinition = { kind: "root", domain: "app", guards: [{ kind: "at-rest", swept: {} }] };
    const verdict = assessRootGuards({ root: "APP_KEY", definition, scriptName: "constructor", flip: FLIPPED, now: SETTLED, force: false })[0];
    expect(verdict?.met).toBe(false);
  });
});
