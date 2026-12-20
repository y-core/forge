import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import {
  deriveCompanionConfig,
  deriveHarnessConfig,
  createHarnessInput,
  resolveHarnessSecrets,
  enqueueStart,
  detachResponseBody,
  resolveConfigPaths,
  resolveWorkerRequest,
  serveWorker,
  withDevConditions,
  withSiteOrigin,
  withWorkerVars,
} from "./harness";

const RAW = {
  name: "app",
  main: "src/worker.ts",
  compatibility_date: "2026-01-01",
  vars: { MODE: "config" },
  secrets: { required: ["SITE_ORIGIN", "KEY"] },
  env: { staging: { vars: { MODE: "staging" } } },
};

describe("deriveHarnessConfig", () => {
  it("keeps the config whole, main included, when no entry replaces it", () => {
    expect(deriveHarnessConfig(RAW)).toEqual(RAW);
  });

  it("replaces main with the absolute entry and keeps the declared secrets, which a path input's secrets satisfy", () => {
    expect(deriveHarnessConfig(RAW, { entry: "/app/tests/entry.ts" })).toEqual({ ...RAW, main: "/app/tests/entry.ts" });
  });

  it("drops local_protocol and keeps every other dev key", () => {
    expect(deriveHarnessConfig({ ...RAW, dev: { local_protocol: "https", port: 8787 } }).dev).toEqual({ port: 8787 });
  });

  it("drops a dev block that held only local_protocol", () => {
    expect("dev" in deriveHarnessConfig({ ...RAW, dev: { local_protocol: "https" } })).toBe(false);
  });

  it("sets local_protocol https under protocol https, over the config's own, and keeps every other dev key", () => {
    expect(deriveHarnessConfig({ ...RAW, dev: { local_protocol: "http", port: 8787 } }, { protocol: "https" }).dev).toEqual({
      port: 8787,
      local_protocol: "https",
    });
  });

  it("adds a dev block holding only local_protocol https under protocol https", () => {
    expect(deriveHarnessConfig(RAW, { protocol: "https" }).dev).toEqual({ local_protocol: "https" });
  });

  it("drops local_protocol under protocol http", () => {
    expect("dev" in deriveHarnessConfig({ ...RAW, dev: { local_protocol: "https" } }, { protocol: "http" })).toBe(false);
  });

  it("defines __FORGE_DEV__ as true for an armed Worker, as `forge cf dev` does", () => {
    expect(deriveHarnessConfig(RAW, { dev: true })).toEqual({ ...RAW, define: { __FORGE_DEV__: "true" } });
  });

  it("adds no define for a strict Worker", () => {
    expect("define" in deriveHarnessConfig(RAW, { entry: "/app/tests/entry.ts" })).toBe(false);
  });

  it("keeps the config's own defines beside __FORGE_DEV__, and overrides a __FORGE_DEV__ it states", () => {
    expect(deriveHarnessConfig({ ...RAW, define: { VERSION: '"1"', __FORGE_DEV__: "false" } }, { dev: true }).define).toEqual({
      VERSION: '"1"',
      __FORGE_DEV__: "true",
    });
  });

  it("replaces the config's compatibility_flags with the ones given, as a wrangler env block does", () => {
    expect(
      deriveHarnessConfig({ ...RAW, compatibility_flags: ["nodejs_compat"] }, { compatibilityFlags: ["webcrypto_modern_algorithms"] })
        .compatibility_flags,
    ).toEqual(["webcrypto_modern_algorithms"]);
  });

  it("keeps the config's compatibility_flags when none are given", () => {
    expect(deriveHarnessConfig({ ...RAW, compatibility_flags: ["nodejs_compat"] }, {}).compatibility_flags).toEqual(["nodejs_compat"]);
  });

  it("runs the Worker under no compatibility flags when given an empty list", () => {
    expect(deriveHarnessConfig({ ...RAW, compatibility_flags: ["nodejs_compat"] }, { compatibilityFlags: [] }).compatibility_flags).toEqual([]);
  });

  it("adds no compatibility_flags to a config that states none", () => {
    expect("compatibility_flags" in deriveHarnessConfig(RAW)).toBe(false);
  });

  const TESTED = { ...RAW, env: { staging: { vars: { MODE: "staging" } }, test: { vars: { MODE: "test" }, define: { VERSION: '"t"' } } } };

  it("keeps a config that declares env.test whole when nothing replaces a key", () => {
    expect(deriveHarnessConfig(TESTED)).toEqual(TESTED);
  });

  it("carries entry, compatibilityFlags and the dev define into the served env.test block, which takes no top-level define", () => {
    const derived = deriveHarnessConfig(TESTED, { entry: "/app/tests/entry.ts", compatibilityFlags: ["nodejs_compat"], dev: true });

    expect([derived.env, derived["main"]]).toEqual([
      {
        staging: { vars: { MODE: "staging" } },
        test: {
          vars: { MODE: "test" },
          main: "/app/tests/entry.ts",
          compatibility_flags: ["nodejs_compat"],
          define: { VERSION: '"t"', __FORGE_DEV__: "true" },
        },
      },
      "/app/tests/entry.ts",
    ]);
  });
});

describe("deriveCompanionConfig", () => {
  it("serves a companion of an https harness over https, over the companion config's own local_protocol", () => {
    expect(deriveCompanionConfig({ ...RAW, dev: { local_protocol: "http", port: 8787 } }, { protocol: "https" }).dev).toEqual({
      port: 8787,
      local_protocol: "https",
    });
  });

  it("serves a companion of a plain harness over http, dropping the companion config's own local_protocol", () => {
    expect("dev" in deriveCompanionConfig({ ...RAW, dev: { local_protocol: "https" } }, {})).toBe(false);
  });

  it("keeps the companion's own main and flags, whatever entry, dev or flags the primary is served with", () => {
    const primary = { protocol: "https", entry: "/app/tests/entry.ts", dev: true, compatibilityFlags: [] } as const;
    expect(deriveCompanionConfig({ ...RAW, compatibility_flags: ["nodejs_compat"] }, primary)).toEqual({
      ...RAW,
      compatibility_flags: ["nodejs_compat"],
      dev: { local_protocol: "https" },
    });
  });
});

describe("withDevConditions", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.WRANGLER_BUILD_CONDITIONS;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.WRANGLER_BUILD_CONDITIONS;
    else process.env.WRANGLER_BUILD_CONDITIONS = saved;
  });

  const seen = async (): Promise<string | undefined> => process.env.WRANGLER_BUILD_CONDITIONS;

  it("starts under wrangler's default conditions plus forge-dev, and leaves the variable unset after, when none was set", async () => {
    delete process.env.WRANGLER_BUILD_CONDITIONS;

    expect(await withDevConditions(seen)).toBe("workerd,worker,browser,forge-dev");
    expect("WRANGLER_BUILD_CONDITIONS" in process.env).toBe(false);
  });

  it("starts under the caller's conditions plus forge-dev, and puts the caller's value back after", async () => {
    process.env.WRANGLER_BUILD_CONDITIONS = "workerd,custom";

    expect(await withDevConditions(seen)).toBe("workerd,custom,forge-dev");
    expect(process.env.WRANGLER_BUILD_CONDITIONS).toBe("workerd,custom");
  });

  it("puts the caller's value back when the start fails, and passes the failure on", async () => {
    process.env.WRANGLER_BUILD_CONDITIONS = "workerd,custom";

    await expect(withDevConditions(() => Promise.reject(new Error("no start")))).rejects.toThrow("no start");
    expect(process.env.WRANGLER_BUILD_CONDITIONS).toBe("workerd,custom");
  });

  it("leaves the variable unset when the start fails and none was set", async () => {
    delete process.env.WRANGLER_BUILD_CONDITIONS;

    await expect(withDevConditions(() => Promise.reject(new Error("no start")))).rejects.toThrow("no start");
    expect("WRANGLER_BUILD_CONDITIONS" in process.env).toBe(false);
  });
});

describe("enqueueStart", () => {
  it("runs a start only once the one queued before it has settled", async () => {
    const order: string[] = [];
    let release = (): void => {};
    const first = enqueueStart(async () => {
      order.push("first begins");
      await new Promise<void>((resolve) => (release = resolve));
      order.push("first ends");
    });
    const second = enqueueStart(async () => {
      order.push("second begins");
    });
    await Promise.resolve();
    release();
    await Promise.all([first, second]);

    expect(order).toEqual(["first begins", "first ends", "second begins"]);
  });

  it("lets a plain start behind two overlapping dev starts see neither's conditions, and leaves the variable as it found it", async () => {
    const saved = process.env.WRANGLER_BUILD_CONDITIONS;
    delete process.env.WRANGLER_BUILD_CONDITIONS;
    try {
      let release = (): void => {};
      const slow = (): Promise<string | undefined> => new Promise((resolve) => (release = () => resolve(process.env.WRANGLER_BUILD_CONDITIONS)));
      const first = enqueueStart(() => withDevConditions(slow));
      const second = enqueueStart(() => withDevConditions(async () => process.env.WRANGLER_BUILD_CONDITIONS));
      const plain = enqueueStart(async () => process.env.WRANGLER_BUILD_CONDITIONS);
      await Promise.resolve();
      release();

      expect([await first, await second, await plain, process.env.WRANGLER_BUILD_CONDITIONS]).toEqual([
        "workerd,worker,browser,forge-dev",
        "workerd,worker,browser,forge-dev",
        undefined,
        undefined,
      ]);
    } finally {
      if (saved !== undefined) process.env.WRANGLER_BUILD_CONDITIONS = saved;
    }
  });

  it("runs the next start after one that failed, and hands each caller its own outcome", async () => {
    const failed = enqueueStart(() => Promise.reject(new Error("no start")));
    const next = enqueueStart(async () => "started");

    await expect(failed).rejects.toThrow("no start");
    expect(await next).toBe("started");
  });
});

describe("createHarnessInput", () => {
  it("serves the derived config by path alone when the caller binds nothing", () => {
    expect(createHarnessInput({ config: "/app/wrangler.jsonc" }, "/app/.derived.json")).toEqual({
      workers: [{ configPath: "/app/.derived.json" }],
    });
  });

  it("binds vars and secrets on the path input, where they override .dev.vars, entry or not", () => {
    const options = { config: "/app/wrangler.jsonc", vars: { MODE: "test" }, secrets: { KEY: "k" } };

    expect([
      createHarnessInput(options, "/app/.derived.json"),
      createHarnessInput({ ...options, entry: "/app/entry.ts" }, "/app/.derived.json"),
    ]).toEqual([
      { workers: [{ configPath: "/app/.derived.json", vars: { MODE: "test" }, secrets: { KEY: "k" } }] },
      { workers: [{ configPath: "/app/.derived.json", vars: { MODE: "test" }, secrets: { KEY: "k" } }] },
    ]);
  });
});

describe("createHarnessInput with companions", () => {
  it("serves each companion after the primary, in the order given, its own vars and secrets bound on it alone", () => {
    const options = {
      config: "/app/wrangler.jsonc",
      vars: { MODE: "test" },
      with: [{ config: "/tmp/1.wrangler.json", secrets: { AUTH_KEY_A: "a" }, vars: { AUTH_KEY_ACTIVE: "A" } }, { config: "/tmp/2.wrangler.json" }],
    };

    expect(createHarnessInput(options, "/tmp/wrangler.json")).toEqual({
      workers: [
        { configPath: "/tmp/wrangler.json", vars: { MODE: "test" } },
        { configPath: "/tmp/1.wrangler.json", vars: { AUTH_KEY_ACTIVE: "A" }, secrets: { AUTH_KEY_A: "a" } },
        { configPath: "/tmp/2.wrangler.json" },
      ],
    });
  });

  it("serves each Worker from the env it names, and the top level from one that names none", () => {
    const options = {
      config: "/app/wrangler.jsonc",
      env: "test",
      with: [{ config: "/tmp/1.wrangler.json" }, { config: "/tmp/2.wrangler.json", env: "test" }],
    };

    expect(createHarnessInput(options, "/tmp/wrangler.json").workers).toEqual([
      { configPath: "/tmp/wrangler.json", env: "test" },
      { configPath: "/tmp/1.wrangler.json" },
      { configPath: "/tmp/2.wrangler.json", env: "test" },
    ]);
  });

  it("sets SITE_ORIGIN on the primary alone", () => {
    const input = createHarnessInput({ config: "/app/wrangler.jsonc", with: [{ config: "/tmp/1.wrangler.json" }] }, "/tmp/wrangler.json");

    expect(withSiteOrigin(input, "http://127.0.0.1:8787").workers).toEqual([
      { configPath: "/tmp/wrangler.json", vars: { SITE_ORIGIN: "http://127.0.0.1:8787" } },
      { configPath: "/tmp/1.wrangler.json" },
    ]);
  });
});

describe("withWorkerVars", () => {
  const INPUT = {
    workers: [
      { configPath: "/tmp/wrangler.json", vars: { SITE_ORIGIN: "http://127.0.0.1:1" } },
      { configPath: "/tmp/1.wrangler.json", vars: { MODE: "test", CLIENT_ID: "stale" } },
      { configPath: "/tmp/2.wrangler.json" },
    ],
  };
  const NAMES = ["issuer", "notes", "books"];

  it("binds each named Worker's vars over its current ones, matching names to Workers in input order", () => {
    expect(withWorkerVars(INPUT, NAMES, { notes: { CLIENT_ID: "n" }, books: { CLIENT_ID: "b" } }).workers).toEqual([
      INPUT.workers[0],
      { configPath: "/tmp/1.wrangler.json", vars: { MODE: "test", CLIENT_ID: "n" } },
      { configPath: "/tmp/2.wrangler.json", vars: { CLIENT_ID: "b" } },
    ]);
  });

  it("leaves a Worker no name in vars reaches as it was", () => {
    expect(withWorkerVars(INPUT, NAMES, { notes: { CLIENT_ID: "n" } }).workers[2]).toBe(INPUT.workers[2]);
  });

  it("throws naming a Worker the harness does not serve", () => {
    expect(() => withWorkerVars(INPUT, NAMES, { notes: { CLIENT_ID: "n" }, ledger: { CLIENT_ID: "l" } })).toThrow(
      "serveWorker: `setVars` names `ledger`, which is not a Worker this harness serves",
    );
  });
});

describe("resolveWorkerRequest", () => {
  const NAMES = ["app", "auth"];
  const ORIGIN = "https://localhost:9443";

  it("resolves a path against the origin", () => {
    expect(resolveWorkerRequest(NAMES, ORIGIN, "app", "/a?b=1").href).toBe("https://localhost:9443/a?b=1");
  });

  it("keeps an absolute URL string, host included", () => {
    expect(resolveWorkerRequest(NAMES, ORIGIN, "app", "https://auth.localhost:9/x").href).toBe("https://auth.localhost:9/x");
  });

  it("keeps a URL input", () => {
    expect(resolveWorkerRequest(NAMES, ORIGIN, "app", new URL("http://127.0.0.1:8/y")).href).toBe("http://127.0.0.1:8/y");
  });

  it("accepts a companion's name as well as the primary's", () => {
    expect(resolveWorkerRequest(NAMES, ORIGIN, "auth", "/").href).toBe("https://localhost:9443/");
  });

  it("throws naming a Worker the harness does not serve", () => {
    expect(() => resolveWorkerRequest(NAMES, ORIGIN, "ledger", "/")).toThrow(
      "serveWorker: `fetchWorker` names `ledger`, which is not a Worker this harness serves",
    );
  });
});

describe("detachResponseBody", () => {
  const ENCODER = new TextEncoder();

  function streamOf(chunks: readonly string[], onCancel: (reason: unknown) => void = () => {}): ReadableStream<Uint8Array> {
    const queue = [...chunks];
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = queue.shift();
        if (next === undefined) controller.close();
        else controller.enqueue(ENCODER.encode(next));
      },
      cancel: onCancel,
    });
  }

  async function readChunks(body: ReadableStream<Uint8Array>): Promise<string[]> {
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    for await (const chunk of body) chunks.push(decoder.decode(chunk));
    return chunks;
  }

  it("locks the source body before it returns", () => {
    const source = new Response(streamOf(["a"]));
    detachResponseBody(source);

    expect(source.body?.locked).toBe(true);
  });

  it("passes each chunk through in order, one at a time, under the source's status, status text and headers", async () => {
    const pinned = detachResponseBody(
      new Response(streamOf(["one", "two", "three"]), { status: 201, statusText: "Made", headers: { "x-a": "1" } }),
    );

    expect([pinned.status, pinned.statusText, pinned.headers.get("x-a"), await readChunks(pinned.body ?? streamOf([]))]).toEqual([
      201,
      "Made",
      "1",
      ["one", "two", "three"],
    ]);
  });

  it("hands a cancel and its reason on to the source", async () => {
    const reasons: unknown[] = [];
    const pinned = detachResponseBody(new Response(streamOf(["a"], (reason) => reasons.push(reason))));
    await pinned.body?.cancel("done reading");

    expect(reasons).toEqual(["done reading"]);
  });

  it("hands the consumer the chunks read before a source error, then that error", async () => {
    const boom = new Error("connection reset");
    let pulls = 0;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) controller.enqueue(ENCODER.encode("a"));
        else controller.error(boom);
      },
    });
    const reader = (detachResponseBody(new Response(source)).body ?? streamOf([])).getReader();
    const first = await reader.read();

    expect([new TextDecoder().decode(first.value), await reader.read().catch((error: unknown) => error)]).toEqual(["a", boom]);
  });

  it("pins an empty body that is not null, and reads it as empty", async () => {
    const source = new Response("");
    const pinned = detachResponseBody(source);

    expect([pinned === source, source.body?.locked, await pinned.text()]).toEqual([false, true, ""]);
  });

  it("reads a source that never ends chunk by chunk, and a cancel stops it", async () => {
    const reasons: unknown[] = [];
    let count = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(ENCODER.encode(String(count)));
        count += 1;
      },
      cancel(reason) {
        reasons.push(reason);
      },
    });
    const reader = (detachResponseBody(new Response(endless)).body ?? streamOf([])).getReader();
    const decoder = new TextDecoder();
    const read = [decoder.decode((await reader.read()).value), decoder.decode((await reader.read()).value)];
    await reader.cancel("enough");

    expect([read, reasons]).toEqual([["0", "1"], ["enough"]]);
  });

  it("returns a bodiless response as it is", () => {
    const source = new Response(null, { status: 204 });

    expect(detachResponseBody(source)).toBe(source);
  });
});

describe("withSiteOrigin", () => {
  it("sets SITE_ORIGIN over a caller's var of the same name", () => {
    const input = createHarnessInput(
      { config: "/app/wrangler.jsonc", vars: { SITE_ORIGIN: "https://stale.test", MODE: "test" } },
      "/app/.derived.json",
    );

    expect(withSiteOrigin(input, "http://127.0.0.1:8787")).toEqual({
      workers: [{ configPath: "/app/.derived.json", vars: { SITE_ORIGIN: "http://127.0.0.1:8787", MODE: "test" } }],
    });
  });

  it("leaves every Worker after the primary alone", () => {
    const second = { configPath: "/other/wrangler.jsonc" };
    const input = withSiteOrigin({ workers: [{ configPath: "/app/wrangler.jsonc" }, second] }, "http://127.0.0.1:1");

    expect(input.workers[1]).toBe(second);
  });
});

describe("resolveConfigPaths", () => {
  const FROM = "/apps/site";

  const cases: { name: string; raw: Record<string, unknown>; expected: Record<string, unknown> }[] = [
    { name: "main", raw: { main: "src/worker.ts" }, expected: { main: "/apps/site/src/worker.ts" } },
    { name: "a main written with ./", raw: { main: "./src/worker.ts" }, expected: { main: "/apps/site/src/worker.ts" } },
    { name: "a main above the config", raw: { main: "../shared/worker.ts" }, expected: { main: "/apps/shared/worker.ts" } },
    { name: "base_dir", raw: { base_dir: "src" }, expected: { base_dir: "/apps/site/src" } },
    { name: "tsconfig", raw: { tsconfig: "tsconfig.worker.json" }, expected: { tsconfig: "/apps/site/tsconfig.worker.json" } },
    {
      name: "assets.directory, keeping the block's other keys",
      raw: { assets: { directory: "public", binding: "ASSETS" } },
      expected: { assets: { directory: "/apps/site/public", binding: "ASSETS" } },
    },
    {
      name: "site.bucket",
      raw: { site: { bucket: "dist", include: ["*.html"] } },
      expected: { site: { bucket: "/apps/site/dist", include: ["*.html"] } },
    },
    {
      name: "build.cwd and build.watch_dir, keeping the command",
      raw: { build: { command: "bun run build", cwd: "web", watch_dir: "web/src" } },
      expected: { build: { command: "bun run build", cwd: "/apps/site/web", watch_dir: "/apps/site/web/src" } },
    },
    {
      name: "a build.watch_dir list, item by item",
      raw: { build: { watch_dir: ["src", "lib"] } },
      expected: { build: { watch_dir: ["/apps/site/src", "/apps/site/lib"] } },
    },
    {
      name: "relative alias values, leaving a package alias alone",
      raw: { alias: { "#app": "./src/app", "#up": "../lib", fs: "node:fs", react: "preact/compat" } },
      expected: { alias: { "#app": "/apps/site/src/app", "#up": "/apps/lib", fs: "node:fs", react: "preact/compat" } },
    },
    { name: "wasm_modules", raw: { wasm_modules: { MOD: "build/mod.wasm" } }, expected: { wasm_modules: { MOD: "/apps/site/build/mod.wasm" } } },
    { name: "text_blobs", raw: { text_blobs: { TXT: "data/a.txt" } }, expected: { text_blobs: { TXT: "/apps/site/data/a.txt" } } },
    { name: "data_blobs", raw: { data_blobs: { BIN: "data/a.bin" } }, expected: { data_blobs: { BIN: "/apps/site/data/a.bin" } } },
    {
      name: "each D1 database's migrations_dir",
      raw: { d1_databases: [{ binding: "DB", migrations_dir: "db/migrations" }] },
      expected: { d1_databases: [{ binding: "DB", migrations_dir: "/apps/site/db/migrations" }] },
    },
    {
      name: "a D1 database's default migrations folder, which is relative too",
      raw: { d1_databases: [{ binding: "DB" }, { binding: "LOGS", migrations_dir: "logs" }] },
      expected: {
        d1_databases: [
          { binding: "DB", migrations_dir: "/apps/site/migrations" },
          { binding: "LOGS", migrations_dir: "/apps/site/logs" },
        ],
      },
    },
    { name: "an absolute main, as it is", raw: { main: "/elsewhere/worker.ts" }, expected: { main: "/elsewhere/worker.ts" } },
  ];

  for (const { name, raw, expected } of cases) {
    it(`resolves ${name} against the config's directory`, () => {
      expect(resolveConfigPaths(raw, FROM)).toEqual(expected);
    });
  }

  it("leaves every key that names no path as it was, and adds none", () => {
    expect(resolveConfigPaths(RAW, FROM)).toEqual({ ...RAW, main: "/apps/site/src/worker.ts" });
  });

  it("resolves the paths in each env block as at the top level", () => {
    const raw = { main: "src/worker.ts", env: { test: { main: "tests/worker.ts", d1_databases: [{ binding: "DB" }] }, dev: {} } };

    expect(resolveConfigPaths(raw, FROM)).toEqual({
      main: "/apps/site/src/worker.ts",
      env: { test: { main: "/apps/site/tests/worker.ts", d1_databases: [{ binding: "DB", migrations_dir: "/apps/site/migrations" }] }, dev: {} },
    });
  });

  it("returns a new config and leaves the one it was given alone", () => {
    const raw = { main: "src/worker.ts", assets: { directory: "public" } };
    resolveConfigPaths(raw, FROM);
    expect(raw).toEqual({ main: "src/worker.ts", assets: { directory: "public" } });
  });
});

describe("resolveHarnessSecrets", () => {
  const SLOT_A = "0123456789abcdef".repeat(4);
  const SLOT_B = "fedcba9876543210".repeat(4);
  const GIVEN = "given-value-for-key";
  const FIXTURE = "fixture-value-for-key";
  const REQUIRED = { name: "app", secrets: { required: ["APP_KEY_A", "APP_KEY_B", "KEY"] } };
  const REQUIRED_FIXTURES = { APP_KEY_A: SLOT_A, APP_KEY_B: SLOT_B, KEY: FIXTURE };

  function thrownBy(run: () => unknown): string {
    try {
      run();
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("expected resolveHarnessSecrets to throw, and it returned");
  }

  it("binds every fixture", () => {
    expect(resolveHarnessSecrets(REQUIRED, { APP_KEY_A: SLOT_A, APP_KEY_B: SLOT_B, KEY: FIXTURE })).toEqual({
      APP_KEY_A: SLOT_A,
      APP_KEY_B: SLOT_B,
      KEY: FIXTURE,
    });
  });

  it("binds a given value over the fixture of the same name, key by key", () => {
    expect(resolveHarnessSecrets(REQUIRED, { APP_KEY_A: SLOT_A, APP_KEY_B: SLOT_B, KEY: FIXTURE }, { KEY: GIVEN })).toEqual({
      APP_KEY_A: SLOT_A,
      APP_KEY_B: SLOT_B,
      KEY: GIVEN,
    });
  });

  it("takes a required name the given secrets supply where no fixture does", () => {
    expect(resolveHarnessSecrets(REQUIRED, { APP_KEY_A: SLOT_A, APP_KEY_B: SLOT_B }, { KEY: GIVEN })).toEqual({
      APP_KEY_A: SLOT_A,
      APP_KEY_B: SLOT_B,
      KEY: GIVEN,
    });
  });

  it("binds only the given secrets for an app with no fixtures module", () => {
    expect(resolveHarnessSecrets({ name: "app" }, undefined, { TRICKY: GIVEN })).toEqual({ TRICKY: GIVEN });
  });

  it("demands what env.test's secrets.required lists where the config declares env.test, not the top level's", () => {
    const tested = { ...REQUIRED, env: { test: { secrets: { required: ["APP_KEY_A"] } } } };

    expect([
      resolveHarnessSecrets(tested, { APP_KEY_A: SLOT_A }),
      thrownBy(() => resolveHarnessSecrets({ ...REQUIRED, env: { test: { secrets: { required: ["TEST_ONLY"] } } } }, { ...REQUIRED_FIXTURES })),
    ]).toEqual([
      { APP_KEY_A: SLOT_A },
      "serveWorker: `TEST_ONLY` is in `secrets.required`, and neither `secrets.fixtures.ts` nor the `secrets` option supplies it",
    ]);
  });

  it("binds nothing for an app requiring nothing and given nothing", () => {
    expect(resolveHarnessSecrets({ name: "app" }, undefined)).toEqual({});
  });

  const unset: { name: string; fixtures: Record<string, string> | undefined; given?: Record<string, string>; key: string }[] = [
    { name: "a required slot no fixture or given secret supplies", fixtures: { APP_KEY_A: SLOT_A, KEY: FIXTURE }, key: "APP_KEY_B" },
    { name: "a required name with no fixtures module", fixtures: undefined, given: { APP_KEY_A: SLOT_A, APP_KEY_B: SLOT_B }, key: "KEY" },
    { name: "the first of several unset names", fixtures: undefined, key: "APP_KEY_A" },
  ];

  for (const { name, fixtures, given, key } of unset) {
    it(`throws naming ${name}, and no value`, () => {
      const message = thrownBy(() => resolveHarnessSecrets(REQUIRED, fixtures, given));
      expect([message, [SLOT_A, SLOT_B, GIVEN, FIXTURE].filter((value) => message.includes(value))]).toEqual([
        `serveWorker: \`${key}\` is in \`secrets.required\`, and neither \`secrets.fixtures.ts\` nor the \`secrets\` option supplies it`,
        [],
      ]);
    });
  }
});

describe("serveWorker refusing FORGE_HARNESS_GENERATION", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "forge-harness-generation-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function config(name: string, extra: Record<string, unknown>): string {
    const path = join(root, `${name}.jsonc`);
    writeFileSync(path, JSON.stringify({ name, main: "missing.js", compatibility_date: "2026-01-01", ...extra }));
    return path;
  }

  const MISSING = "/nonexistent/wrangler.jsonc";

  it("refuses it in vars before reading any config", async () => {
    await expect(serveWorker({ config: MISSING, vars: { MODE: "test", FORGE_HARNESS_GENERATION: "1" } })).rejects.toThrow(
      new Error("serveWorker: `vars` sets `FORGE_HARNESS_GENERATION`, a var the harness reserves for itself"),
    );
  });

  it("refuses it in a companion's vars before reading any config", async () => {
    await expect(
      serveWorker({ config: MISSING, with: [{ config: "/nonexistent/notes.jsonc", vars: { FORGE_HARNESS_GENERATION: "1" } }] }),
    ).rejects.toThrow(
      new Error(
        "serveWorker: companion `/nonexistent/notes.jsonc`'s `vars` sets `FORGE_HARNESS_GENERATION`, a var the harness reserves for itself",
      ),
    );
  });

  it("refuses it in the primary config's top-level vars", async () => {
    const primary = config("app", { vars: { FORGE_HARNESS_GENERATION: "1" } });

    await expect(serveWorker({ config: primary })).rejects.toThrow(
      new Error(`serveWorker: \`${primary}\`'s \`vars\` sets \`FORGE_HARNESS_GENERATION\`, a var the harness reserves for itself`),
    );
  });

  it("refuses it in the served env.test block's vars of a companion's config", async () => {
    const primary = config("app", {});
    const companion = config("notes", { vars: { MODE: "top" }, env: { test: { vars: { FORGE_HARNESS_GENERATION: "1" } } } });

    await expect(serveWorker({ config: primary, with: [{ config: companion }] })).rejects.toThrow(
      new Error(`serveWorker: \`${companion}\`'s \`env.test.vars\` sets \`FORGE_HARNESS_GENERATION\`, a var the harness reserves for itself`),
    );
  });

  it("refuses it in a Worker's secrets", async () => {
    const primary = config("app", {});

    await expect(serveWorker({ config: primary, secrets: { FORGE_HARNESS_GENERATION: "1" } })).rejects.toThrow(
      new Error(`serveWorker: a secret of \`${primary}\` sets \`FORGE_HARNESS_GENERATION\`, a var the harness reserves for itself`),
    );
  });
});
