import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { BUNDLE_FIXER, bundleSource, checkBundle, checkNodeExports, hasEsbuild, importEsbuild, listNodeBundles, writeBundles } from "./bundle";
import { packedConsumer } from "./packed-consumer.fixture";
import { collectFiles } from "./source-scan";
import type { BundleCheckOptions, ExportsMap, NodeManifest } from "./types";

const repoRoot = resolve(import.meta.dir, "../../../..");

const fixedPackage = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf-8")) as Record<
  "dependencies" | "peerDependencies",
  Record<string, string>
> &
  Required<NodeManifest>;
const DECLARED = { ...fixedPackage.dependencies, ...fixedPackage.peerDependencies };
const fixedBundles = listNodeBundles(repoRoot, fixedPackage);
const configs: readonly BundleCheckOptions[] = fixedBundles.map(({ entry, bundle }) => ({ root: repoRoot, entry, bundle, fixer: BUNDLE_FIXER }));
const PLUGIN_BUNDLE = "src/tooling/lint/plugin.node.mjs";
const WRANGLER_BUNDLE = "src/tooling/cf/wrangler.node.mjs";
const REQUEST_BOUND = ["src/context/accessor.ts", "src/context/types.ts"];
const NODE_SCOPE = "src/context/request-scope.node.ts";
const SOURCE_SCOPE = "src/context/request-scope.ts";

const inlinedModules = (bundle: string) =>
  new Set([...readFileSync(resolve(repoRoot, bundle), "utf-8").matchAll(/^\/\/ (src\/\S+)$/gm)].map((match) => match[1] ?? ""));
const requestBoundBundles = () => fixedBundles.filter(({ bundle }) => REQUEST_BOUND.some((module) => inlinedModules(bundle).has(module)));

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("the committed bundles", () => {
  it("resolves nothing at all at load time, so a consumer's `node_modules` layout cannot break the plugin", () => {
    const source = readFileSync(resolve(repoRoot, PLUGIN_BUNDLE), "utf-8");

    expect(source.match(/^\s*(?:import|require)\b/m)).toBeNull();
  });

  it("keeps a package dependency as an import rather than inlining it", () => {
    const source = readFileSync(resolve(repoRoot, WRANGLER_BUNDLE), "utf-8");

    expect([...source.matchAll(/^\s*import\b[^\n]*?["']([^"']+)["']/gm)].map((match) => match[1])).toContain("valibot");
  });

  for (const { bundle } of fixedBundles) {
    it(`imports only node builtins and declared dependencies or peers in ${bundle}`, () => {
      const source = readFileSync(resolve(repoRoot, bundle), "utf-8");
      const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^\n]*?["']([^"']+)["']/gm)].map((match) => match[1] ?? "");
      const undeclared = specifiers.filter((specifier) => !specifier.startsWith("node:") && !Object.hasOwn(DECLARED, specifier));

      expect(undeclared).toEqual([]);
    });
  }

  it("inlines the throwing request scope into every bundle carrying createContextVar or getAppContext, and the source scope into none", () => {
    const carried = fixedBundles.map(({ bundle }) => {
      const inlined = inlinedModules(bundle);
      return { bundle, scopes: [NODE_SCOPE, SOURCE_SCOPE].filter((scope) => inlined.has(scope)) };
    });
    const bound = requestBoundBundles().map(({ bundle }) => bundle);

    expect([bound.includes("src/storage/db/mod.node.mjs"), carried.filter(({ scopes }) => scopes.length > 0)]).toEqual([
      true,
      bound.map((bundle) => ({ bundle, scopes: [NODE_SCOPE] })),
    ]);
  });

  for (const { bundle } of requestBoundBundles()) {
    it(`loads ${bundle} without throwing, though it creates its request keys at module load`, async () => {
      await expect(import(resolve(repoRoot, bundle))).resolves.toBeDefined();
    });
  }

  it("default-exports the plugin oxlint reads, under the `forge` prefix its rule ids carry", async () => {
    const loaded = (await import(resolve(repoRoot, PLUGIN_BUNDLE))) as { default: { meta: { name: string } } };

    expect(loaded.default.meta.name).toBe("forge");
  });
});

const NODE_PAIR = { types: "./src/a.ts", import: "./src/a.mjs" };
const NODE_CONDITIONED = { types: "./src/a.ts", workerd: "./src/a.ts", bun: "./src/a.ts", node: "./src/a.mjs", import: "./src/a.ts" };

const nodeMessages = (exports: ExportsMap, node: readonly string[]) =>
  checkNodeExports({ exports, node, fixer: BUNDLE_FIXER }).findings.map((finding) => finding.message);

describe("checkNodeExports()", () => {
  it("passes this repository's export map against its `forge.node` declaration", () => {
    const result = checkNodeExports({ exports: fixedPackage.exports, node: fixedPackage.forge.node ?? [], fixer: BUNDLE_FIXER });

    expect(result.findings).toEqual([]);
  });

  it("counts the `forge.node` exports in its summary", () => {
    expect(checkNodeExports({ exports: { "./a": NODE_PAIR }, node: ["./a"], fixer: BUNDLE_FIXER }).summary).toBe(
      "1 `forge.node` exports, each pointing `import` at a generated `.mjs`",
    );
  });

  it("fails a listed subpath the export map does not carry", () => {
    expect(nodeMessages({}, ["./a"])).toEqual(["`./a` is listed under `forge.node` but is not an export"]);
  });

  it("fails a listed subpath whose `import` is still the `.ts` source, naming the regeneration verb", () => {
    const result = checkNodeExports({ exports: { "./a": { types: "./src/a.ts", import: "./src/a.ts" } }, node: ["./a"], fixer: BUNDLE_FIXER });

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "`./a` is imported by Node but its export does not point `import` at a generated `.mjs`",
    ]);
    expect(result.findings[0]?.detail?.at(-1)).toContain(`run \`${BUNDLE_FIXER}\``);
  });

  it("names the missing `types` condition, not the `import` target, when a listed `.mjs` export has no `.ts` entry", () => {
    const expected = ["`./a` points `import` at a `.mjs` but has no `.ts` `types` condition to build it from"];

    expect(nodeMessages({ "./a": "./src/a.mjs" }, ["./a"])).toEqual(expected);
    expect(nodeMessages({ "./a": { import: "./src/a.mjs" } }, ["./a"])).toEqual(expected);
  });

  it("fails an `.mjs` export the declaration leaves out, string form or conditional", () => {
    expect(nodeMessages({ "./a": NODE_PAIR, "./b": "./src/b.mjs" }, [])).toEqual([
      "`./a` exports a `.mjs` bundle but is not listed under `forge.node`",
      "`./b` exports a `.mjs` bundle but is not listed under `forge.node`",
    ]);
  });

  it("leaves an unlisted `.ts` export alone, since nothing infers which exports Node reaches", () => {
    expect(nodeMessages({ "./a": { types: "./src/a.ts", import: "./src/a.ts" } }, [])).toEqual([]);
  });

  it("passes a `node` bundle whose `workerd`, `bun` and `import` keep the `.ts` source, in resolution order", () => {
    expect(nodeMessages({ "./a": NODE_CONDITIONED }, ["./a"])).toEqual([]);
  });

  it("fails a `node` bundle a Worker or Bun reaches, by a condition naming it or by one sitting on the wrong side of `node`", () => {
    const { workerd: _workerd, ...unconditioned } = NODE_CONDITIONED;
    const bunAfterNode = { types: "./src/a.ts", workerd: "./src/a.ts", node: "./src/a.mjs", bun: "./src/a.ts", import: "./src/a.ts" };

    expect(
      nodeMessages({ "./a": { ...NODE_CONDITIONED, import: "./src/a.mjs" }, "./b": unconditioned, "./c": bunAfterNode }, ["./a", "./b", "./c"]),
    ).toEqual([
      "`./a` points `node` at a bundle but `import` does not keep its runtime on the `.ts` source",
      "`./b` points `node` at a bundle but `workerd` does not keep its runtime on the `.ts` source",
      "`./c` points `node` at a bundle but `bun` does not keep its runtime on the `.ts` source",
    ]);
  });

  it("fails an unlisted `node` bundle as it fails an `import` one", () => {
    expect(nodeMessages({ "./a": NODE_CONDITIONED }, [])).toEqual(["`./a` exports a `.mjs` bundle but is not listed under `forge.node`"]);
  });
});

describe("listNodeBundles()", () => {
  it("derives this repository's rows from `forge.node`, entry from `types` and bundle from `import`", () => {
    expect(listNodeBundles(repoRoot, fixedPackage).find(({ label }) => label === "validate-testing-totp-bundle")).toMatchObject({
      entry: "src/testing/totp.ts",
      bundle: "src/testing/totp.node.mjs",
    });
  });

  it("takes the bundle from `node` ahead of `import`, as this repository's `storage/db` declares it", () => {
    expect(listNodeBundles(repoRoot, fixedPackage).find(({ label }) => label === "validate-storage-db-bundle")).toMatchObject({
      entry: "src/storage/db/mod.ts",
      bundle: "src/storage/db/mod.node.mjs",
    });
  });

  it("watches a module the entry reaches only transitively", () => {
    const totp = listNodeBundles(repoRoot, fixedPackage).find(({ label }) => label === "validate-testing-totp-bundle");

    expect(totp?.watches).toContain("src/crypto/primitives/hotp.ts");
  });

  it("derives a row for a newly listed export with no other edit, and none for an export Node cannot load", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "forge-node-bundles-"));
    roots.push(dir);
    mkdirSync(resolve(dir, "src/scratch"), { recursive: true });
    writeFileSync(resolve(dir, "src/scratch/entry.ts"), 'export { helper } from "./helper";\n', "utf-8");
    writeFileSync(resolve(dir, "src/scratch/helper.ts"), "export const helper = 1;\n", "utf-8");
    writeFileSync(resolve(dir, "src/scratch/unrelated.ts"), "export const unrelated = 1;\n", "utf-8");

    const rows = listNodeBundles(dir, {
      exports: {
        "./scratch/entry": { types: "./src/scratch/entry.ts", import: "./src/scratch/entry.mjs" },
        "./scratch/source": { types: "./src/scratch/helper.ts", import: "./src/scratch/helper.ts" },
      },
      forge: { node: ["./scratch/entry", "./scratch/source"] },
    });

    expect(rows).toEqual([
      {
        label: "validate-scratch-entry-bundle",
        entry: "src/scratch/entry.ts",
        bundle: "src/scratch/entry.mjs",
        watches: ["src/scratch/entry.ts", "src/scratch/helper.ts", "src/scratch/entry.mjs"],
      },
    ]);
  });

  it("derives nothing from a manifest with no `forge.node` declaration", () => {
    expect(listNodeBundles(repoRoot, { exports: fixedPackage.exports })).toEqual([]);
  });
});

describe("bundleSource()", () => {
  it.skipIf(!hasEsbuild())(
    "resolves `#request-scope` to the scope that refuses a request, so a bundled createContextVar throws where the source reads",
    async () => {
      const dir = mkdtempSync(resolve(tmpdir(), "forge-scope-"));
      roots.push(dir);
      symlinkSync(resolve(repoRoot, "node_modules"), resolve(dir, "node_modules"));
      const text = await bundleSource({ root: repoRoot, entry: "src/context/accessor.ts", bundle: "unused.mjs", fixer: BUNDLE_FIXER });
      writeFileSync(resolve(dir, "accessor.mjs"), text, "utf-8");
      const { createContextVar } = (await import(resolve(dir, "accessor.mjs"))) as typeof import("../../../context/accessor");
      const { RequestContext } = await import("@remix-run/fetch-router");

      const outcome = (() => {
        try {
          return createContextVar<string>("probe").getOptional(new RequestContext(new Request("http://localhost/"))) ?? "read";
        } catch (error) {
          return (error as Error).name;
        }
      })();

      expect(outcome).toBe("RequestFreeBundleError");
    },
  );
});

describe("checkBundle()", () => {
  it("finds the optional peer this repository installs", () => {
    expect(hasEsbuild()).toBe(true);
  });

  it("imports the optional peer it finds", async () => {
    expect(typeof (await importEsbuild()).build).toBe("function");
  });

  for (const config of configs) {
    it.skipIf(!hasEsbuild())(`passes against the committed ${config.bundle}`, async () => {
      const result = await checkBundle(config);
      const lines = readFileSync(resolve(repoRoot, config.bundle), "utf-8").trimEnd().split("\n").length;

      expect([result.findings, result.summary]).toEqual([[], `${lines} lines of ${config.bundle} match a fresh bundle of ${config.entry}`]);
    });

    it.skipIf(!hasEsbuild())(`fails with a regeneration hint when ${config.bundle} is missing`, async () => {
      const result = await checkBundle({ ...config, bundle: "src/tooling/gate/absent.mjs" });

      expect(result.findings.map((finding) => finding.message)).toEqual(["the committed bundle is missing"]);
      expect(result.findings[0]?.detail).toEqual([`run \`${config.fixer}\``]);
    });

    it.skipIf(!hasEsbuild())(`fails when ${config.bundle} has been hand-edited`, async () => {
      const dir = mkdtempSync(resolve(tmpdir(), "forge-bundle-"));
      roots.push(dir);
      const committed = readFileSync(resolve(repoRoot, config.bundle), "utf-8");
      writeFileSync(resolve(dir, "edited.mjs"), `${committed}\n// hand edit\n`, "utf-8");

      const result = await checkBundle({ ...config, bundle: resolve(dir, "edited.mjs") });

      expect(result.ok).toBe(false);
      expect(result.findings.map((finding) => finding.message)).toEqual(["the committed bundle no longer matches its source"]);
    });
  }

  it.skipIf(!hasEsbuild())("names the caller's own regeneration verb rather than a forge script", async () => {
    const result = await checkBundle({
      root: repoRoot,
      entry: "src/tooling/lint/mod.ts",
      bundle: "src/tooling/gate/absent.mjs",
      fixer: "pnpm gen",
    });

    expect(result.findings[0]?.detail).toEqual(["run `pnpm gen`"]);
  });
});

describe("writeBundles()", () => {
  it("regenerates every row it is handed, each under the fixer the package script runs", async () => {
    const written: BundleCheckOptions[] = [];
    await writeBundles("/repo", fixedBundles, async (config) => {
      written.push(config);
    });
    const scripts = (fixedPackage as unknown as { scripts: Record<string, string> }).scripts;

    expect(written).toEqual(fixedBundles.map(({ entry, bundle }) => ({ root: "/repo", entry, bundle, fixer: BUNDLE_FIXER })));
    expect([BUNDLE_FIXER, scripts["gen:bundles"]]).toEqual(["bun run gen:bundles", "bun run src/tooling/gate/checks/bundle.ts"]);
  });
});

describe("this repository's `.mjs` files", () => {
  it("are exactly the bundles `forge.node` derives, which is what lets lint and format ignore them by one pattern", () => {
    expect(collectFiles(repoRoot, "src", (name) => name.endsWith(".mjs"))).toEqual(fixedBundles.map(({ bundle }) => bundle).sort());
  });

  it("are each named `<stem>.node.mjs`, file and export condition alike, so no extensionless import reaches one in place of its `.ts`", () => {
    const exports = (fixedPackage as unknown as { exports: Record<string, string | Record<string, string>> }).exports;
    const targets = Object.values(exports).flatMap((entry) => (typeof entry === "string" ? [entry] : Object.values(entry)));

    expect(collectFiles(repoRoot, "src", (name) => name.endsWith(".mjs") && !name.endsWith(".node.mjs"))).toEqual([]);
    expect(targets.filter((target) => target.endsWith(".mjs") && !target.endsWith(".node.mjs"))).toEqual([]);
  });
});

describe("forge packed as `dev:forge` installs it, under node", () => {
  it("imports `@y-core/forge/ui/contracts` from its node bundle, with the names and values of the source module", async () => {
    const root = packedConsumer();
    roots.push(root);
    const probe = `const m = await import("@y-core/forge/ui/contracts");
console.log(JSON.stringify([Object.keys(m).sort(), m.ANNOUNCER_REGION_SLOTS, m.ANNOUNCE_SETTLE_MS, m.ANNOUNCE_FAILURE_ATTR]));`;
    const run = spawnSync("node", ["--input-type=module", "-e", probe], { cwd: root, encoding: "utf8" });
    const source = await import("../../../ui/contracts/mod");

    expect({ status: run.status, stderr: run.status === 0 ? "" : run.stderr }).toEqual({ status: 0, stderr: "" });
    expect(JSON.parse(run.stdout.trim())).toEqual([
      Object.keys(source).sort(),
      source.ANNOUNCER_REGION_SLOTS,
      source.ANNOUNCE_SETTLE_MS,
      source.ANNOUNCE_FAILURE_ATTR,
    ]);
  });
});
