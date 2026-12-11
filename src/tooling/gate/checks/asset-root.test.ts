import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkAssetRoot } from "./asset-root";

let root: string;

const ICONS = `
  icons: {
    src: "icon.svg",
    outDir: "public",
    lightColor: "#000",
    outputs: [{ kind: "svg", file: "favicon.svg" }],
  },`;

const SITE = `
  site: {
    outDir: "public",
    config: { origin: "https://example.com", pages: ["/"], robots: { rules: [{ userAgent: "*" }] } },
  },`;

const SERVICE_WORKER = `
  js: { serviceWorker: { entry: "src/sw.ts" } },`;

function writeConfigs(blocks: string, runWorkerFirst: readonly string[]): void {
  writeFileSync(join(root, "assets.config.ts"), `export const assetsConfig = {\n  paths: { publicDir: "public/assets" },${blocks}\n};\n`);
  writeFileSync(
    join(root, "wrangler.jsonc"),
    `{\n  // a comment, so the JSONC path is exercised\n  "name": "app",\n  "assets": { "directory": "./public", "run_worker_first": ${JSON.stringify(runWorkerFirst)} }\n}\n`,
  );
}

const run = () => checkAssetRoot({ root, assetConfig: "assets.config.ts", workerConfig: "wrangler.jsonc" });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-asset-root-"));
  mkdirSync(join(root, "public"), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("checkAssetRoot", () => {
  it("passes when every asset-root output is excluded", async () => {
    writeConfigs(ICONS + SITE, ["/*", "!/assets/*", "!/favicon.svg", "!/robots.txt", "!/sitemap.xml"]);
    const result = await run();
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it("passes a deployment that serves its assets first, where no request for a generated file reaches the Worker", async () => {
    writeConfigs(ICONS + SITE, []);
    writeFileSync(join(root, "wrangler.jsonc"), '{ "name": "app", "assets": { "directory": "./public" } }\n');

    expect(await run()).toMatchObject({ ok: true, findings: [] });
  });

  it("passes a generated file no worker-first rule matches", async () => {
    writeConfigs(ICONS, ["/api/*"]);

    expect(await run()).toMatchObject({ ok: true, findings: [] });
  });

  it("fails a Worker that runs first for every path, which no `!` rule can carve out", async () => {
    writeConfigs(ICONS, []);
    writeFileSync(join(root, "wrangler.jsonc"), '{ "name": "app", "assets": { "directory": "./public", "run_worker_first": true } }\n');
    const result = await run();

    expect(result.findings.map((finding) => [finding.message, finding.detail])).toEqual([
      [
        "`/favicon.svg` is written to the asset tree by `icons.outputs` but `run_worker_first` does not exclude it",
        ['`true` takes no exclusion: set assets.run_worker_first to ["/*", "!/favicon.svg"]'],
      ],
    ]);
  });

  it("fails naming a generated file the exclusion list forgot", async () => {
    writeConfigs(ICONS + SITE, ["/*", "!/favicon.svg", "!/robots.txt"]);
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.message)).toEqual([
      "`/sitemap.xml` is written to the asset tree by `site` but `run_worker_first` does not exclude it",
    ]);
  });

  it("fails naming an icon output the exclusion list forgot", async () => {
    writeConfigs(ICONS, ["/*"]);
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.message)).toEqual([
      "`/favicon.svg` is written to the asset tree by `icons.outputs` but `run_worker_first` does not exclude it",
    ]);
  });

  it("covers every prefixed icon output with one glob, naming only the root-pinned one", async () => {
    writeConfigs(
      `
  icons: {
    src: "icon.svg",
    outDir: "public",
    publicPrefix: "/static",
    lightColor: "#000",
    outputs: [
      { kind: "svg", file: "favicon.svg" },
      { kind: "manifest", file: "site.webmanifest" },
      { kind: "ico", file: "favicon.ico", sizes: [16], root: true },
    ],
  },`,
      ["/*", "!/static/*", "!/favicon.ico"],
    );
    const result = await run();
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it("asks for the directory rule, not the filename, when a prefixed output is uncovered", async () => {
    writeConfigs(
      `
  icons: { src: "icon.svg", outDir: "public", publicPrefix: "/static", lightColor: "#000", outputs: [{ kind: "svg", file: "favicon.svg" }] },`,
      ["/*"],
    );
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.detail)).toEqual([['add "!/static/*" to assets.run_worker_first']]);
  });

  it("fails naming the service worker the exclusion list forgot", async () => {
    writeConfigs(SERVICE_WORKER, ["/*", "!/assets/*"]);
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => [f.message, f.detail])).toEqual([
      [
        "`/sw.js` is written to the asset tree by `js.serviceWorker` but `run_worker_first` does not exclude it",
        ['add "!/sw.js" to assets.run_worker_first'],
      ],
    ]);
  });

  it("passes without a warning when the service worker is excluded", async () => {
    writeConfigs(SERVICE_WORKER, ["/*", "!/assets/*", "!/sw.js"]);
    const result = await run();
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it("does not record the service worker when none is built", async () => {
    writeConfigs(ICONS, ["/*", "!/favicon.svg", "!/sw.js"]);
    const result = await run();
    expect(result.findings.map((f) => [f.level, f.message])).toEqual([
      ["warn", "`!/sw.js` excludes a path no build step writes to the asset root"],
    ]);
  });

  it("warns, without failing, on an exclusion no build step writes", async () => {
    writeConfigs(ICONS, ["/*", "!/favicon.svg", "!/stale.png"]);
    const result = await run();
    expect(result.ok).toBe(true);
    expect(result.findings.map((f) => [f.level, f.message])).toEqual([
      ["warn", "`!/stale.png` excludes a path no build step writes to the asset root"],
    ]);
  });

  it("treats a prefix exclusion as covering everything beneath it", async () => {
    writeConfigs(
      `
  icons: { src: "icon.svg", outDir: "public/img", lightColor: "#000", outputs: [{ kind: "svg", file: "favicon.svg" }] },`,
      ["/*", "!/img/*"],
    );
    const result = await run();
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it("ignores a build step writing outside the served asset tree", async () => {
    writeConfigs(
      `
  icons: { src: "icon.svg", outDir: "build", lightColor: "#000", outputs: [{ kind: "svg", file: "favicon.svg" }] },`,
      ["/*"],
    );
    const result = await run();
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it("fails an environment's own `run_worker_first` that forgets an exclusion, naming the environment's key", async () => {
    writeConfigs(ICONS, []);
    const top = { directory: "./public", run_worker_first: ["/*", "!/favicon.svg"] };
    writeFileSync(
      join(root, "wrangler.jsonc"),
      JSON.stringify({ name: "app", assets: top, env: { staging: { assets: { directory: "./public", run_worker_first: ["/*"] } }, qa: {} } }),
    );
    const result = await run();
    expect(result.findings.map((f) => [f.message, f.detail])).toEqual([
      [
        "`/favicon.svg` is written to the asset tree by `icons.outputs` but `env.staging.assets.run_worker_first` does not exclude it",
        ['add "!/favicon.svg" to env.staging.assets.run_worker_first'],
      ],
    ]);
  });

  it("adds no finding for an environment inheriting the top level's assets", async () => {
    writeConfigs(ICONS, ["/*"]);
    const config = { name: "app", assets: { directory: "./public", run_worker_first: ["/*"] }, env: { qa: {}, staging: {} } };
    writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify(config));
    const result = await run();
    expect(result.findings.map((f) => f.message)).toEqual([
      "`/favicon.svg` is written to the asset tree by `icons.outputs` but `run_worker_first` does not exclude it",
    ]);
  });

  it("sums the emitted and excluded counts across every deployment judged on its own assets", async () => {
    writeConfigs(ICONS, []);
    const config = {
      name: "app",
      assets: { directory: "./public", run_worker_first: ["/*", "!/favicon.svg"] },
      env: { staging: { assets: { directory: "./public", run_worker_first: ["/*", "!/favicon.svg", "!/stale.png"] } }, qa: {} },
    };
    writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify(config));
    const result = await run();
    expect([result.ok, result.summary]).toEqual([true, "asset-root exclusions: 2 emitted, 3 excluded"]);
  });

  it("judges an environment's own assets when the top level declares none, rather than passing as unconfigured", async () => {
    writeConfigs(ICONS, []);
    writeFileSync(
      join(root, "wrangler.jsonc"),
      JSON.stringify({ name: "app", env: { staging: { assets: { directory: "./public", run_worker_first: ["/*"] } } } }),
    );
    const result = await run();
    expect([result.ok, result.summary, result.findings.map((f) => f.message)]).toEqual([
      false,
      "asset-root exclusions: 1 emitted, 0 excluded",
      ["`/favicon.svg` is written to the asset tree by `icons.outputs` but `env.staging.assets.run_worker_first` does not exclude it"],
    ]);
  });

  it("passes quietly when the worker config declares no static assets", async () => {
    writeConfigs(ICONS, []);
    writeFileSync(join(root, "wrangler.jsonc"), '{\n  "name": "app"\n}\n');
    const result = await run();
    expect(result.ok).toBe(true);
    expect(result.summary).toBe("asset-root exclusions: no static assets configured");
  });

  it("fails when the worker config is missing rather than reporting a clean tree", async () => {
    writeConfigs(ICONS, ["/*", "!/favicon.svg"]);
    rmSync(join(root, "wrangler.jsonc"));
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.message)).toEqual(["`wrangler.jsonc` not found"]);
  });

  it("fails when the worker config does not parse", async () => {
    writeConfigs(ICONS, ["/*", "!/favicon.svg"]);
    writeFileSync(join(root, "wrangler.jsonc"), "{ not json");
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.summary).toBe("asset-root exclusions: unparseable");
  });

  it("fails as unparseable on a `run_worker_first` entry that is not a rule, rather than judging the rest", async () => {
    writeConfigs(ICONS, []);
    writeFileSync(
      join(root, "wrangler.jsonc"),
      '{ "name": "app", "assets": { "directory": "./public", "run_worker_first": ["!/favicon.svg", 7] } }',
    );
    const result = await run();
    expect([result.ok, result.summary, result.findings.length]).toEqual([false, "asset-root exclusions: unparseable", 1]);
    expect(
      result.findings[0]?.message.startsWith(
        `\`wrangler.jsonc\` is not parseable: malformed wrangler config at ${join(root, "wrangler.jsonc")}: assets.run_worker_first: `,
      ),
    ).toBe(true);
  });

  it("fails as unparseable when the worker config names no Worker", async () => {
    writeConfigs(ICONS, ["/*", "!/favicon.svg"]);
    writeFileSync(join(root, "wrangler.jsonc"), '{ "assets": { "directory": "./public" } }');
    const result = await run();
    expect([result.ok, result.summary, result.findings.length]).toEqual([false, "asset-root exclusions: unparseable", 1]);
    expect(
      result.findings[0]?.message.startsWith(
        `\`wrangler.jsonc\` is not parseable: malformed wrangler config at ${join(root, "wrangler.jsonc")}: name:`,
      ),
    ).toBe(true);
  });
});
