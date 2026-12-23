import { afterAll, describe, expect, it, spyOn } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { createErrorPage, createErrorPageWith } from "../../../app/error-page";
import { discloseThrownMessage } from "../../../app/error-page.dev";
import { createTestContext } from "../../../testing/context";
import { DEV_CONDITION, WRANGLER_CONDITIONS } from "../../cf/dev/conditions";
import { bundleWorker, checkDevBundle, workerBuildOptions } from "./dev-bundle";
import { gateFixtureRoot } from "./gate.fixture";
import type { BundleMetafile, DevBundleCheckOptions } from "./types";

const WRANGLER = '{ "name": "app", "main": "src/worker.ts" }\n';

const FORGE_MANIFEST = {
  name: "@y-core/forge",
  exports: {
    "./app": { import: "./src/app/mod.ts" },
    "./relax": { "forge-dev": "./src/relax/mod.ts" },
    "./testing": { import: "./src/testing/mod.ts" },
    "./testing/node": { types: "./src/testing/node.d.ts" },
    "./tooling/gate": { import: "./src/tooling/gate/mod.ts" },
  },
  forge: { devOnly: ["./relax", "./testing", "./testing/node", "./tooling/*"] },
};

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function installForge(root: string, manifest: object = FORGE_MANIFEST): void {
  const dir = join(root, "node_modules", "@y-core", "forge");
  for (const sub of ["app", "relax", "testing", "tooling/gate"]) mkdirSync(join(dir, "src", sub), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "src", "app", "mod.ts"), 'export function createApp(): string {\n  return "app";\n}\n');
  writeFileSync(join(dir, "src", "testing", "mod.ts"), "export function fakeKV(): object {\n  return {};\n}\n");
  for (const file of ["mod.ts", "armed.ts"]) cpSync(resolve(import.meta.dir, "../../../relax", file), join(dir, "src", "relax", file));
}

function project(files: Record<string, string>, config: Partial<DevBundleCheckOptions> = {}): DevBundleCheckOptions {
  const root = gateFixtureRoot({ "wrangler.jsonc": WRANGLER, ...files }, "forge-dev-bundle-");
  roots.push(root);
  installForge(root);
  return { root, packages: ["@y-core/forge"], ...config };
}

function metafile(inputs: Record<string, number>): BundleMetafile {
  return {
    inputs: {},
    outputs: { "out.js": { inputs: Object.fromEntries(Object.entries(inputs).map(([path, bytesInOutput]) => [path, { bytesInOutput }])) } },
  };
}

const messages = (result: { findings: readonly { message: string }[] }): string[] => result.findings.map((finding) => finding.message);

const TESTING_KEYS_MODULE = "src/form/turnstile-keys.dev.ts";

// Spelled out rather than imported, so this test reads no testing key from the module whose absence it proves.
const TESTING_SITE_KEYS_AND_TOKEN = [
  "1x00000000000000000000AA",
  "2x00000000000000000000AB",
  "1x00000000000000000000BB",
  "3x00000000000000000000FF",
  "XXXX.DUMMY.TOKEN.XXXX",
];

async function bundledText(root: string, entry: string, conditions?: readonly string[]): Promise<string> {
  const { build } = await import("esbuild");
  const result = await build(workerBuildOptions(root, entry, conditions));
  return result.outputFiles.map((file) => file.text).join("\n");
}

const testingKeysIn = (text: string): string[] => TESTING_SITE_KEYS_AND_TOKEN.filter((key) => text.includes(key));

describe("checkDevBundle — the judgment, over a fixed metafile", () => {
  it("passes a bundle that holds production modules alone", async () => {
    const config = project({ "src/worker.ts": "export default {};\n" });
    const result = await checkDevBundle({
      ...config,
      bundler: async () => metafile({ "src/worker.ts": 40, "node_modules/@y-core/forge/src/app/mod.ts": 30 }),
    });

    expect(result.ok).toBe(true);
    expect(result.summary).toBe("src/worker.ts bundles 2 modules, none of them development code");
  });

  it("fails a module under a directory a dev-only subpath is published from", async () => {
    const config = project({ "src/worker.ts": "export default {};\n" });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({ "node_modules/@y-core/forge/src/testing/mod.ts": 12 }) });

    expect(messages(result)).toEqual(["development code in the deployed bundle — `node_modules/@y-core/forge/src/testing/mod.ts`"]);
  });

  it("fails a module under a dev-only subpath published under a custom condition with no `import`", async () => {
    const config = project({ "src/worker.ts": "export default {};\n" });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({ "node_modules/@y-core/forge/src/relax/mod.ts": 12 }) });

    expect(messages(result)).toEqual(["development code in the deployed bundle — `node_modules/@y-core/forge/src/relax/mod.ts`"]);
  });

  it("fails a dev-only subpath whose export names no file, rather than forbidding nothing for it", async () => {
    const config = project({});
    installForge(config.root, { ...FORGE_MANIFEST, exports: { ...FORGE_MANIFEST.exports, "./relax": { "forge-dev": null } } });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual(["`@y-core/forge` publishes the dev-only `./relax` with no file to forbid"]);
  });

  it("covers a wildcard declaration through every export it matches", async () => {
    const config = project({ "src/worker.ts": "export default {};\n" });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({ "node_modules/@y-core/forge/src/tooling/gate/mod.ts": 12 }) });

    expect(result.ok).toBe(false);
  });

  it("ignores a module listed with no bytes in the output, which tree-shaking removed", async () => {
    const config = project({ "src/worker.ts": "export default {};\n" });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({ "node_modules/@y-core/forge/src/testing/mod.ts": 0 }) });

    expect(result.ok).toBe(true);
  });

  it("ignores an input carrying a namespace prefix, which is no file", async () => {
    const config = project({ "src/worker.ts": "export default {};\n" });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({ "dataurl:src/testing/mod.ts": 12 }) });

    expect(result.ok).toBe(true);
  });

  it("fails a development module wherever it sits, the project's own or a dependency's", async () => {
    const config = project({ "src/worker.ts": "export default {};\n" });
    const result = await checkDevBundle({
      ...config,
      bundler: async () =>
        metafile({ "src/worker.dev.ts": 5, "src/controllers/logs.dev.tsx": 5, "node_modules/@y-core/forge/src/form/turnstile.dev.ts": 5 }),
    });

    expect(messages(result)).toEqual([
      "development code in the deployed bundle — `src/worker.dev.ts`",
      "development code in the deployed bundle — `src/controllers/logs.dev.tsx`",
      "development code in the deployed bundle — `node_modules/@y-core/forge/src/form/turnstile.dev.ts`",
    ]);
  });

  it("follows a symlinked install to the real directory esbuild reports, as `dev:forge` can leave one", async () => {
    const checkout = mkdtempSync(join(tmpdir(), "forge-dev-bundle-link-"));
    roots.push(checkout);
    installForge(checkout);
    const root = gateFixtureRoot({ "wrangler.jsonc": WRANGLER }, "forge-dev-bundle-");
    roots.push(root);
    mkdirSync(join(root, "node_modules", "@y-core"), { recursive: true });
    symlinkSync(join(checkout, "node_modules", "@y-core", "forge"), join(root, "node_modules", "@y-core", "forge"));
    const reported = relative(root, join(checkout, "node_modules", "@y-core", "forge", "src", "testing", "mod.ts"));
    const result = await checkDevBundle({ root, packages: ["@y-core/forge"], bundler: async () => metafile({ [reported]: 12 }) });

    expect(messages(result)).toEqual([`development code in the deployed bundle — \`${reported}\``]);
  });
});

function importingMetafile(inputs: Record<string, number>, imports: Record<string, readonly string[]>): BundleMetafile {
  return {
    ...metafile(inputs),
    inputs: Object.fromEntries(Object.entries(imports).map(([importer, paths]) => [importer, { imports: paths.map((path) => ({ path })) }])),
  };
}

type BoundaryRow = [file: string | undefined, line: number | undefined, rule: string | undefined, message: string];

const boundaryRows = (result: { findings: readonly { file?: string; line?: number; rule?: string; message: string }[] }): BoundaryRow[] =>
  result.findings.map((finding) => [finding.file, finding.line, finding.rule, finding.message]);

describe("checkDevBundle — the secrets boundary, over a fixed metafile", () => {
  const RULE = "forge-secrets-dev-boundary";

  it("fails a bundled secrets fixtures module, naming the module that imports it", async () => {
    const config = project({ "src/worker.ts": "export default {};\n", "src/app/secrets.fixtures.ts": "export const fixtures = {};\n" });
    const result = await checkDevBundle({
      ...config,
      bundler: async () =>
        importingMetafile({ "src/worker.ts": 40, "src/app/secrets.fixtures.ts": 12 }, { "src/worker.ts": ["src/app/secrets.fixtures.ts"] }),
    });

    expect(boundaryRows(result)).toEqual([
      ["src/worker.ts", undefined, RULE, "`src/worker.ts` brings `src/app/secrets.fixtures.ts` into the deployed bundle"],
    ]);
  });

  it("fails a bundled module under src/tooling/, naming each module that imports it", async () => {
    const config = project({ "src/worker.ts": "export default {};\n", "src/app/a.ts": "export {};\n", "src/tooling/x.ts": "export {};\n" });
    const result = await checkDevBundle({
      ...config,
      bundler: async () =>
        importingMetafile(
          { "src/worker.ts": 40, "src/app/a.ts": 10, "src/tooling/x.ts": 12 },
          { "src/worker.ts": ["src/app/a.ts", "src/tooling/x.ts"], "src/app/a.ts": ["src/tooling/x.ts"] },
        ),
    });

    expect(boundaryRows(result)).toEqual([
      ["src/worker.ts", undefined, RULE, "`src/worker.ts` brings `src/tooling/x.ts` into the deployed bundle"],
      ["src/app/a.ts", undefined, RULE, "`src/app/a.ts` brings `src/tooling/x.ts` into the deployed bundle"],
    ]);
  });

  it("names the entry when the metafile records no importer", async () => {
    const config = project({ "src/worker.ts": "export default {};\n", "src/app/secrets.fixtures.ts": "export const fixtures = {};\n" });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({ "src/app/secrets.fixtures.ts": 12 }) });

    expect(boundaryRows(result)).toEqual([
      ["src/worker.ts", undefined, RULE, "`src/worker.ts` brings `src/app/secrets.fixtures.ts` into the deployed bundle"],
    ]);
  });

  it("fails a bundled module naming .forge/secrets, at its line", async () => {
    const config = project({ "src/worker.ts": 'export default {};\nexport const store = ".forge/secrets/provided.json";\n' });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({ "src/worker.ts": 40 }) });

    expect(boundaryRows(result)).toEqual([["src/worker.ts", 2, RULE, "`src/worker.ts` names `.forge/secrets` in the deployed bundle"]]);
  });

  it("passes a bundled module naming .forge/secrets only in a comment", async () => {
    const config = project({ "src/worker.ts": "// never reads .forge/secrets\nexport default {};\n" });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({ "src/worker.ts": 40 }) });

    expect([result.ok, result.findings]).toEqual([true, []]);
  });

  it("passes a fixtures module tree-shaking removed from the output", async () => {
    const config = project({ "src/worker.ts": "export default {};\n", "src/app/secrets.fixtures.ts": "export const fixtures = {};\n" });
    const result = await checkDevBundle({
      ...config,
      bundler: async () =>
        importingMetafile({ "src/worker.ts": 40, "src/app/secrets.fixtures.ts": 0 }, { "src/worker.ts": ["src/app/secrets.fixtures.ts"] }),
    });

    expect([result.ok, result.findings]).toEqual([true, []]);
  });
});

describe("checkDevBundle — what it refuses to judge", () => {
  it("refuses a worker config that sets a key changing what wrangler bundles", async () => {
    const config = project({ "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "alias": { "a": "./b" }, "rules": [] }\n' });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual([
      "`alias` is set, and the dev-bundle check does not model it",
      "`rules` is set, and the dev-bundle check does not model it",
    ]);
  });

  for (const [key, value] of [
    ["find_additional_modules", "true"],
    ["no_bundle", "true"],
    ["tsconfig", '"tsconfig.worker.json"'],
  ]) {
    it(`refuses a worker config that sets \`${key}\`, and one environment's`, async () => {
      const run = (rest: string) =>
        checkDevBundle({
          ...project({ "wrangler.jsonc": `{ "name": "app", "main": "src/worker.ts", ${rest} }\n` }),
          bundler: async () => metafile({}),
        });

      expect(messages(await run(`"${key}": ${value}`))).toEqual([`\`${key}\` is set, and the dev-bundle check does not model it`]);
      expect(messages(await run(`"env": { "staging": { "${key}": ${value} } }`))).toEqual([
        `\`env.staging.${key}\` is set, and the dev-bundle check does not model it`,
      ]);
    });
  }

  it("does not refuse `no_bundle` or `find_additional_modules` set to wrangler's own default", async () => {
    const config = project({
      "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "no_bundle": false, "find_additional_modules": false }\n',
    });
    expect((await checkDevBundle({ ...config, bundler: async () => metafile({ "src/worker.ts": 40 }) })).findings).toEqual([]);
  });

  it("refuses a worker config that sets `define`, which rewrites the bundle", async () => {
    const config = project({ "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "define": { "X": "1" } }\n' });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual(["`define` is set, and the dev-bundle check does not model it"]);
  });

  it("refuses `nodejs_compat` rather than failing a bare Node built-in the real bundle cannot resolve", async () => {
    const config = project({
      "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "compatibility_flags": ["nodejs_compat"] }\n',
      "src/worker.ts": 'import { EventEmitter } from "events";\nexport default { emitter: new EventEmitter() };\n',
    });

    expect(messages(await checkDevBundle(config))).toEqual([
      "`compatibility_flags` carries `nodejs_compat`, and the dev-bundle check does not model it",
    ]);
  });

  it("refuses `nodejs_compat_v2`", async () => {
    const config = project({ "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "compatibility_flags": ["nodejs_compat_v2"] }\n' });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual(["`compatibility_flags` carries `nodejs_compat_v2`, and the dev-bundle check does not model it"]);
  });

  it("refuses `nodejs_compat` stated by an environment, naming the environment", async () => {
    const config = project({
      "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "env": { "staging": { "compatibility_flags": ["nodejs_compat"] } } }\n',
    });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual(["`env.staging.compatibility_flags` carries `nodejs_compat`, and the dev-bundle check does not model it"]);
  });

  it("refuses `define` stated by an environment, naming the environment", async () => {
    const config = project({ "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "env": { "staging": { "define": { "X": "1" } } } }\n' });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual(["`env.staging.define` is set, and the dev-bundle check does not model it"]);
  });

  it("does not refuse `alias` in an environment alone, since wrangler reads it only at the top level", async () => {
    const config = project({ "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "env": { "staging": { "alias": { "a": "./b" } } } }\n' });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({ "src/worker.ts": 40 }) });

    expect(result.ok).toBe(true);
  });

  it("refuses a top-level `alias` once, however many environments there are", async () => {
    const config = project({
      "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "alias": { "a": "./b" }, "env": { "staging": { "alias": { "a": "./c" } } } }\n',
    });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual(["`alias` is set, and the dev-bundle check does not model it"]);
  });

  it("reports a top-level `define` once, unprefixed, rather than again for an environment", async () => {
    const config = project({ "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "define": { "X": "1" }, "env": { "staging": {} } }\n' });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual(["`define` is set, and the dev-bundle check does not model it"]);
  });

  it("bundles an environment's own `main` too, and fails development code reached only from it", async () => {
    const config = project({
      "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "env": { "staging": { "main": "src/staging.ts" } } }\n',
    });
    const entries: string[] = [];
    const result = await checkDevBundle({
      ...config,
      bundler: async (_root, entry) => {
        entries.push(entry);
        return entry === "src/staging.ts" ? metafile({ "src/staging.ts": 20, "src/seed.dev.ts": 10 }) : metafile({ "src/worker.ts": 40 });
      },
    });

    expect(entries).toEqual(["src/worker.ts", "src/staging.ts"]);
    expect(messages(result)).toEqual(["development code in the deployed bundle — `src/seed.dev.ts`"]);
    expect(result.findings[0]?.detail?.[0]).toBe("`src/staging.ts` reaches it, so every deployment ships it");
  });

  it("bundles a `main` shared by several deployments once, and names each distinct one in the summary", async () => {
    const config = project({
      "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "env": { "qa": {}, "staging": { "main": "src/staging.ts" } } }\n',
    });
    const entries: string[] = [];
    const result = await checkDevBundle({
      ...config,
      bundler: async (_root, entry) => {
        entries.push(entry);
        return entry === "src/staging.ts" ? metafile({ "src/staging.ts": 20 }) : metafile({ "src/worker.ts": 40, "src/app.ts": 10 });
      },
    });

    expect(entries).toEqual(["src/worker.ts", "src/staging.ts"]);
    expect(result.summary).toBe("src/worker.ts bundles 2 modules; src/staging.ts bundles 1 modules, none of them development code");
  });

  it("reports a `main` that does not bundle and still bundles the next one, with no summary", async () => {
    const config = project({
      "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "env": { "staging": { "main": "src/staging.ts" } } }\n',
    });
    const entries: string[] = [];
    const result = await checkDevBundle({
      ...config,
      bundler: async (_root, entry) => {
        entries.push(entry);
        if (entry === "src/worker.ts") throw new Error('Could not resolve "missing"');
        return metafile({ "src/staging.ts": 20, "src/seed.dev.ts": 10 });
      },
    });

    expect(entries).toEqual(["src/worker.ts", "src/staging.ts"]);
    expect(messages(result)).toEqual([
      '`src/worker.ts` did not bundle: Could not resolve "missing"',
      "development code in the deployed bundle — `src/seed.dev.ts`",
    ]);
    expect([result.ok, result.summary]).toEqual([false, ""]);
  });

  it("passes an unstated top-level `main` when an environment states its own, and bundles that one", async () => {
    const config = project({ "wrangler.jsonc": '{ "name": "app", "env": { "qa": {}, "staging": { "main": "src/staging.ts" } } }\n' });
    const entries: string[] = [];
    const result = await checkDevBundle({
      ...config,
      bundler: async (_root, entry) => {
        entries.push(entry);
        return metafile({ "src/staging.ts": 20 });
      },
    });

    expect(entries).toEqual(["src/staging.ts"]);
    expect([result.ok, messages(result)]).toEqual([true, []]);
  });

  it("adds nothing for an environment inheriting an unstated `main`, and bundles nothing", async () => {
    const config = project({ "wrangler.jsonc": '{ "name": "app", "env": { "qa": {} } }\n' });
    const entries: string[] = [];
    const result = await checkDevBundle({
      ...config,
      bundler: async (_root, entry) => {
        entries.push(entry);
        return metafile({});
      },
    });

    expect([entries, messages(result)]).toEqual([[], ["`main` is unstated in every deployment, so there is no deployed bundle to judge"]]);
  });

  it("reports a top-level `nodejs_compat` once, unprefixed, rather than again for an environment inheriting it", async () => {
    const config = project({
      "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "compatibility_flags": ["nodejs_compat"], "env": { "staging": {} } }\n',
    });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual(["`compatibility_flags` carries `nodejs_compat`, and the dev-bundle check does not model it"]);
  });

  it("reports an env that is not a table as unparseable", async () => {
    const config = project({ "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "env": ["staging"] }\n' });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect([result.ok, result.summary]).toEqual([false, "dev-bundle: unparseable"]);
    expect(messages(result)).toEqual([
      `\`wrangler.jsonc\` is not parseable: malformed wrangler config at ${join(config.root, "wrangler.jsonc")}: env: must be a table of named environments`,
    ]);
  });

  it("passes the `no_nodejs_compat` flags, which leave bare built-ins unresolved as the check models them", async () => {
    const config = project({
      "wrangler.jsonc": '{ "name": "app", "main": "src/worker.ts", "compatibility_flags": ["no_nodejs_compat", "no_nodejs_compat_v2"] }\n',
    });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({ "src/worker.ts": 40 }) });

    expect(result.ok).toBe(true);
  });

  it("fails an unstated `main`", async () => {
    const config = project({ "wrangler.jsonc": '{ "name": "app" }\n' });

    expect(messages(await checkDevBundle({ ...config, bundler: async () => metafile({}) }))).toEqual([
      "`main` is unstated in every deployment, so there is no deployed bundle to judge",
    ]);
  });

  it("fails loudly when a named dependency declares no forbidden list", async () => {
    const config = project({});
    installForge(config.root, { name: "@y-core/forge" });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual(["`@y-core/forge` declares no `forge.devOnly` subpaths"]);
  });

  it("fails a dev-only subpath published from the package's source root, which would forbid everything", async () => {
    const config = project({});
    installForge(config.root, { name: "@y-core/forge", exports: { "./dev": { import: "./src/dev.ts" } }, forge: { devOnly: ["./dev"] } });
    const result = await checkDevBundle({ ...config, bundler: async () => metafile({}) });

    expect(messages(result)).toEqual(["`@y-core/forge` publishes the dev-only `./dev` from its source root"]);
  });

  it("reports an entry that does not bundle, instead of passing it", async () => {
    const config = project({});
    const result = await checkDevBundle({
      ...config,
      bundler: async () => {
        throw new Error('Could not resolve "missing"\nsecond line');
      },
    });

    expect(messages(result)).toEqual(['`src/worker.ts` did not bundle: Could not resolve "missing"']);
  });
});

describe("checkDevBundle — the negative fixture, bundled for real", () => {
  const ENTRY = "src/worker.ts";
  const RELAX_MODULES = ["src/app/relax.dev.ts", "src/app/relax.strict.ts"];

  function consumer(): string {
    const root = mkdtempSync(join(tmpdir(), "forge-dev-bundle-fixture-"));
    roots.push(root);
    cpSync(resolve(import.meta.dir, "../../../../tests/fixtures/dev-bundle-consumer"), root, { recursive: true });
    installForge(root);
    return root;
  }

  const contributing = (bundled: BundleMetafile): string[] =>
    Object.values(bundled.outputs).flatMap((output) =>
      Object.entries(output.inputs)
        .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
        .map(([input]) => input),
    );

  it("reports the development modules the production entry reaches, and neither the tree-shaken one nor the app's own aliased dev module", async () => {
    const result = await checkDevBundle({ root: consumer(), packages: ["@y-core/forge"] });

    expect(messages(result).toSorted()).toEqual([
      "development code in the deployed bundle — `src/grant.dev.ts`",
      "development code in the deployed bundle — `src/reveal.dev.ts`",
    ]);
  });

  it("resolves the app's own `#app/relax` alias to its strict stub under wrangler's conditions", async () => {
    const inputs = contributing(await bundleWorker(consumer(), ENTRY));

    expect(RELAX_MODULES.filter((module) => inputs.includes(module))).toEqual(["src/app/relax.strict.ts"]);
  });

  it("resolves the app's own `#app/relax` alias to its development module, wrapping its strict twin, under `forge-dev`", async () => {
    const inputs = contributing(await bundleWorker(consumer(), ENTRY, [...WRANGLER_CONDITIONS, DEV_CONDITION]));

    expect(RELAX_MODULES.filter((module) => inputs.includes(module))).toEqual(RELAX_MODULES);
  });

  async function runConsumer(conditions: readonly string[], define: Record<string, string>): Promise<unknown> {
    const root = consumer();
    const { build } = await import("esbuild");
    const result = await build({ ...workerBuildOptions(root, ENTRY, conditions), define });
    const file = join(root, "worker.mjs");
    writeFileSync(file, result.outputFiles[0]?.text ?? "");
    const worker = (await import(file)) as { default: { fetch: () => Response } };
    return await worker.default.fetch().json();
  }

  const cases: { name: string; conditions: readonly string[]; define: Record<string, string>; banner: string | null }[] = [
    {
      name: "the `forge-dev` bundle when the build defines `__FORGE_DEV__` as `true`",
      conditions: [...WRANGLER_CONDITIONS, DEV_CONDITION],
      define: { __FORGE_DEV__: "true" },
      banner: "development build",
    },
    {
      name: "the `forge-dev` bundle when the build defines no `__FORGE_DEV__`",
      conditions: [...WRANGLER_CONDITIONS, DEV_CONDITION],
      define: {},
      banner: null,
    },
    {
      name: "the `forge-dev` bundle when the build defines `__FORGE_DEV__` as `false`",
      conditions: [...WRANGLER_CONDITIONS, DEV_CONDITION],
      define: { __FORGE_DEV__: "false" },
      banner: null,
    },
    {
      name: "the default bundle even when the build defines `__FORGE_DEV__` as `true`",
      conditions: WRANGLER_CONDITIONS,
      define: { __FORGE_DEV__: "true" },
      banner: null,
    },
  ];

  for (const { name, conditions, define, banner } of cases) {
    it(`answers ${banner === null ? "no banner" : "the banner"} from ${name}`, async () => {
      expect(await runConsumer(conditions, define)).toEqual({ grant: "development: granted", banner });
    });
  }
});

describe("forge's own production barrels", () => {
  const FORGE_ROOT = resolve(import.meta.dir, "../../../..");
  const ENTRY = "tests/fixtures/dev-bundle-production/worker.ts";

  async function bundledInputs(conditions?: readonly string[]): Promise<string[]> {
    const bundled = await bundleWorker(FORGE_ROOT, ENTRY, conditions);
    return Object.values(bundled.outputs).flatMap((output) =>
      Object.entries(output.inputs)
        .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
        .map(([input]) => input),
    );
  }

  it("bundle no `*.dev.ts` module and no arming check", async () => {
    const inputs = await bundledInputs();

    const guards = ["src/security/cop.ts", "src/security/origin.ts", "src/security/rate-limit.ts"];
    expect(guards.filter((guard) => inputs.includes(guard))).toEqual(guards);
    expect(inputs.filter((input) => /\.dev\.tsx?$/.test(input))).toEqual([]);
    expect(inputs.includes("src/relax/armed.ts")).toBe(false);
  });

  it("bundle no Turnstile testing keys module, testing site key or dummy token, holding the testing secrets only to refuse them", async () => {
    const inputs = await bundledInputs();
    const text = await bundledText(FORGE_ROOT, ENTRY);

    expect({
      keysModule: inputs.includes(TESTING_KEYS_MODULE),
      strictRefusal: inputs.includes("src/form/turnstile-testing-secrets.ts"),
      keys: testingKeysIn(text),
    }).toEqual({ keysModule: false, strictRefusal: true, keys: [] });
  });

  it("bundle every hook's development module, and the arming check, under `forge-dev`", async () => {
    const inputs = await bundledInputs([...WRANGLER_CONDITIONS, "forge-dev"]);

    expect(inputs.filter((input) => /\.dev\.tsx?$/.test(input)).toSorted()).toEqual([
      "src/app/error-page.dev.ts",
      "src/form/turnstile.dev.ts",
      "src/security/cop.dev.ts",
      "src/security/rate-limit.dev.ts",
      "src/security/url.dev.ts",
    ]);
    expect(inputs).toContain("src/relax/armed.ts");
  });
});

describe("the `services/mail` barrels, bundled for real", () => {
  const FORGE_ROOT = resolve(import.meta.dir, "../../../..");

  it("bundle nothing from `src/services/mail/dev/` and no arming check into a strict Worker using the mail transport", async () => {
    const bundled = await bundleWorker(FORGE_ROOT, "tests/fixtures/dev-bundle-production/mail.ts", WRANGLER_CONDITIONS);
    const inputs = Object.values(bundled.outputs).flatMap((output) =>
      Object.entries(output.inputs)
        .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
        .map(([input]) => input),
    );

    expect(inputs).toContain("src/services/mail/mailchannels.ts");
    expect(inputs.filter((input) => input.startsWith("src/services/mail/dev/") || input === "src/relax/armed.ts")).toEqual([]);
  });

  it("resolve `@y-core/forge/services/mail/dev` only under `forge-dev`", async () => {
    const root = gateFixtureRoot(
      {
        "src/worker.ts":
          'import { createLoggingMailTransport } from "@y-core/forge/services/mail/dev";\nexport default { transport: createLoggingMailTransport() };\n',
      },
      "forge-mail-dev-",
    );
    roots.push(root);
    mkdirSync(join(root, "node_modules", "@y-core"), { recursive: true });
    symlinkSync(FORGE_ROOT, join(root, "node_modules", "@y-core", "forge"), "dir");

    await expect(bundleWorker(root, "src/worker.ts", WRANGLER_CONDITIONS)).rejects.toThrow(/services\/mail\/dev/);
    const dev = await bundleWorker(root, "src/worker.ts", [...WRANGLER_CONDITIONS, DEV_CONDITION]);
    expect(Object.keys(dev.inputs).some((input) => input.endsWith("src/services/mail/dev/logging.ts"))).toBe(true);
  });
});

describe("the `#relax` imports map, bundled for real", () => {
  const FORGE_ROOT = resolve(import.meta.dir, "../../../..");
  const ENTRY = "tests/fixtures/dev-relax/worker.ts";
  const DEV_CONDITIONS = [...WRANGLER_CONDITIONS, "forge-dev"];

  const contributing = (bundled: BundleMetafile): string[] =>
    Object.values(bundled.outputs).flatMap((output) =>
      Object.entries(output.inputs)
        .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
        .map(([input]) => input),
    );

  const STRICT_STUBS = [
    "src/app/error-page.strict.ts",
    "src/form/turnstile.strict.ts",
    "src/security/cop.strict.ts",
    "src/security/rate-limit.strict.ts",
    "src/security/url.strict.ts",
  ];

  it("resolves every alias to its strict stub under wrangler's conditions, bundling no `*.dev.ts` and no arming check", async () => {
    const inputs = contributing(await bundleWorker(FORGE_ROOT, ENTRY));

    expect({
      stubs: STRICT_STUBS.filter((stub) => inputs.includes(stub)),
      dev: inputs.filter((input) => /\.dev\.tsx?$/.test(input)),
      armingCheck: inputs.includes("src/relax/armed.ts"),
      keysModule: inputs.includes(TESTING_KEYS_MODULE),
      keys: testingKeysIn(await bundledText(FORGE_ROOT, ENTRY)),
    }).toEqual({ stubs: STRICT_STUBS, dev: [], armingCheck: false, keysModule: false, keys: [] });
  });

  it("resolves every alias to its development module under `forge-dev`, with the arming check beside them", async () => {
    const inputs = contributing(await bundleWorker(FORGE_ROOT, ENTRY, DEV_CONDITIONS));

    expect(inputs.filter((input) => /\.dev\.tsx?$/.test(input)).toSorted()).toEqual([
      "src/app/error-page.dev.ts",
      "src/form/turnstile.dev.ts",
      "src/security/cop.dev.ts",
      "src/security/rate-limit.dev.ts",
      "src/security/url.dev.ts",
    ]);
    expect(inputs).toContain("src/relax/armed.ts");
  });

  async function runBundle(conditions: readonly string[], define: Record<string, string>): Promise<unknown> {
    const { build } = await import("esbuild");
    const result = await build({ ...workerBuildOptions(FORGE_ROOT, ENTRY, conditions), define });
    const dir = mkdtempSync(join(tmpdir(), "forge-dev-relax-"));
    roots.push(dir);
    const file = join(dir, "worker.mjs");
    writeFileSync(file, result.outputFiles[0]?.text ?? "");
    const worker = (await import(file)) as { default: { fetch: (request: Request, env: object) => Promise<Response> } };
    const consoleLog = spyOn(console, "log").mockImplementation(() => {});
    try {
      const response = await worker.default.fetch(new Request("https://app.example/"), {
        FORGE_DEV_ORIGINS: " https://preview.example , http://localhost:8787 ",
      });
      return await response.json();
    } finally {
      consoleLog.mockRestore();
    }
  }

  const STRICT = {
    absentLimiter: false,
    missingFetchMetadata: false,
    extraOrigins: [],
    testingSecrets: ["thrown", "thrown", "thrown"],
    disclosed: null,
  };

  it("answers strict from the `forge-dev` bundle when the build defines no `__FORGE_DEV__`", async () => {
    expect(await runBundle(DEV_CONDITIONS, {})).toEqual(STRICT);
  });

  it("answers relaxed from the `forge-dev` bundle when the build defines `__FORGE_DEV__` as `true`", async () => {
    expect(await runBundle(DEV_CONDITIONS, { __FORGE_DEV__: "true" })).toEqual({
      absentLimiter: true,
      missingFetchMetadata: true,
      extraOrigins: ["https://preview.example", "http://localhost:8787"],
      testingSecrets: [true, true, true],
      disclosed: "refused",
    });
  });

  it("answers strict from the default bundle even when the build defines `__FORGE_DEV__` as `true`", async () => {
    expect(await runBundle(WRANGLER_CONDITIONS, { __FORGE_DEV__: "true" })).toEqual(STRICT);
  });
});

describe("each public hook, bundled through its barrel and run", () => {
  const FORGE_ROOT = resolve(import.meta.dir, "../../../..");
  const ENTRY = "tests/fixtures/dev-relax-hooks/worker.ts";
  const DEV_CONDITIONS = [...WRANGLER_CONDITIONS, "forge-dev"];
  const PREVIEW_ORIGIN = "https://preview.example";

  type Verdicts = Record<string, unknown> & { createErrorPage: string; fallback: string };

  const sourcePage = (page: ReturnType<typeof createErrorPage>): Promise<string> =>
    page(new Error("refused"), createTestContext(new Request("https://app.example/"))).text();
  const fallbackDocument = (message: string): string =>
    `<!DOCTYPE html><html><body><h1>500 Internal Server Error</h1><p>${message}</p></body></html>`;

  async function runHooks(conditions: readonly string[], define: Record<string, string>): Promise<Verdicts> {
    const { build } = await import("esbuild");
    const result = await build({ ...workerBuildOptions(FORGE_ROOT, ENTRY, conditions), define });
    const dir = mkdtempSync(join(tmpdir(), "forge-dev-relax-hooks-"));
    roots.push(dir);
    const file = join(dir, "worker.mjs");
    writeFileSync(file, result.outputFiles[0]?.text ?? "");
    const worker = (await import(file)) as { default: { fetch: (request: Request, env: object) => Promise<Response> } };
    const consoleLog = spyOn(console, "log").mockImplementation(() => {});
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    const siteverify = spyOn(globalThis, "fetch").mockImplementation((async () =>
      Response.json({ success: true, hostname: "example.com" })) as unknown as typeof fetch);
    try {
      const response = await worker.default.fetch(new Request("https://app.example/"), { FORGE_DEV_ORIGINS: PREVIEW_ORIGIN, PREVIEW_ORIGIN });
      return (await response.json()) as Verdicts;
    } finally {
      siteverify.mockRestore();
      consoleError.mockRestore();
      consoleLog.mockRestore();
    }
  }

  const strict = async (): Promise<Verdicts> => ({
    createRateLimiter: 503,
    checkCrossOriginProtection: false,
    createCrossOriginProtection: 403,
    createOriginGuard: 403,
    createOriginProtection: 403,
    verifyTurnstile: "thrown",
    createErrorPage: await sourcePage(createErrorPage()),
    fallback: fallbackDocument("An unexpected error occurred."),
  });

  it("relaxes every hook, and both error pages disclose, from the `forge-dev` bundle when the build defines `__FORGE_DEV__` as `true`", async () => {
    expect(await runHooks(DEV_CONDITIONS, { __FORGE_DEV__: "true" })).toEqual({
      createRateLimiter: 200,
      checkCrossOriginProtection: true,
      createCrossOriginProtection: 200,
      createOriginGuard: 200,
      createOriginProtection: 200,
      verifyTurnstile: true,
      createErrorPage: await sourcePage(createErrorPageWith({}, discloseThrownMessage)),
      fallback: fallbackDocument("refused"),
    });
  });

  it("keeps every hook strict, and both error pages fixed, from the `forge-dev` bundle when the build defines no `__FORGE_DEV__`", async () => {
    expect(await runHooks(DEV_CONDITIONS, {})).toEqual(await strict());
  });

  it("keeps every hook strict, and both error pages fixed, from the default bundle even when the build defines `__FORGE_DEV__` as `true`", async () => {
    expect(await runHooks(WRANGLER_CONDITIONS, { __FORGE_DEV__: "true" })).toEqual(await strict());
  });
});
