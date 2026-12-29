import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { BUILD_HEADER, TYPES_HEADER } from "../../assets/generated";
import { GATE_TIERS } from "../types";
import type { GateTier } from "../types";
import { checkAssetManifest } from "./asset-manifest";

let root: string;

function writeConfig(): void {
  writeFileSync(join(root, "assets.config.ts"), `export const assetsConfig = { paths: { publicDir: "public/assets" } };\n`);
}

function writeModule(data: Record<string, string>, header: string = BUILD_HEADER): void {
  const entries = Object.entries(data)
    .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`)
    .join("\n");
  writeRaw(`${header}
import { createManifest } from "@y-core/forge/assets";

const DATA: Record<string, string> = {
${entries}
};

export const assets = createManifest(DATA, "/assets");
`);
}

function writeRaw(content: string): void {
  const path = join(root, ".forge", "assets.ts");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function writeAsset(relative: string): void {
  const path = join(root, "public", "assets", relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "built");
}

const run = (tier: GateTier = "static") => checkAssetManifest({ root, assetConfig: "assets.config.ts" }, tier);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-asset-manifest-"));
  mkdirSync(join(root, "public", "assets"), { recursive: true });
  writeConfig();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("checkAssetManifest", () => {
  it("passes when every mapped value exists under publicDir", async () => {
    writeModule({ "css/app.css": "css/app-AAAA1111.css", "js/main.js": "js/main-DIUBTM66.js" });
    writeAsset("css/app-AAAA1111.css");
    writeAsset("js/main-DIUBTM66.js");

    const result = await run();

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.summary).toBe("asset manifest: 2 entries verified under `public/assets`");
  });

  it("fails naming the key, the value and the served directory when a file is missing", async () => {
    writeModule({ "css/app.css": "css/app-AAAA1111.css", "js/main.js": "js/main-DIUBTM66.js" });
    writeAsset("css/app-AAAA1111.css");

    const result = await run();

    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.message)).toEqual(["`js/main.js` maps to `js/main-DIUBTM66.js`, which is not under `public/assets`"]);
    expect(result.findings.map((f) => f.detail)).toEqual([["run `forge assets build --minify` — the manifest is ahead of the built tree"]]);
  });

  it("reports every missing value, sorted by key", async () => {
    writeModule({ "js/main.js": "js/main-DIUBTM66.js", "css/app.css": "css/app-AAAA1111.css" });

    const result = await run();

    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.message)).toEqual([
      "`css/app.css` maps to `css/app-AAAA1111.css`, which is not under `public/assets`",
      "`js/main.js` maps to `js/main-DIUBTM66.js`, which is not under `public/assets`",
    ]);
  });

  it("reports a value escaping publicDir even when the escaped file exists, relative or absolute", async () => {
    const escaped = join(root, "elsewhere", "main.js");
    mkdirSync(dirname(escaped), { recursive: true });
    writeFileSync(escaped, "built");
    writeModule({ "js/main.js": "../../elsewhere/main.js", "js/other.js": escaped });

    const result = await run();
    const outside = "the value resolves outside `public/assets`, where no request for it is served";

    expect([result.ok, result.findings.map((f) => [f.message, f.detail])]).toEqual([
      false,
      [
        ["`js/main.js` maps to `../../elsewhere/main.js`, which is not under `public/assets`", [outside]],
        [`\`js/other.js\` maps to \`${escaped}\`, which is not under \`public/assets\``, [outside]],
      ],
    ]);
  });

  it("passes a types-only artifact in a static run, whose paths no build has produced", async () => {
    writeModule({ "js/main.js": "js/main.js" }, TYPES_HEADER);

    const result = await run("static");

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.summary).toBe("asset manifest: types-only artifact, nothing to verify");
  });

  it("fails a types-only artifact in every tier above static, where a green would ship an unbuilt tree", async () => {
    writeModule({ "js/main.js": "js/main.js" }, TYPES_HEADER);

    for (const tier of ["unit", "runtime"] as const) expect((await run(tier)).ok).toBe(false);

    const result = await run("scheduled");

    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.message)).toEqual([
      "`.forge/assets.ts` is the types-only artifact, whose paths are logical names no build has produced",
    ]);
    expect(result.findings.map((f) => f.detail)).toEqual([
      ["run `forge assets build --minify` — only a static run accepts an artifact that was never built"],
    ]);
    expect(result.summary).toBe("asset manifest: types-only artifact");
  });

  it("passes an empty manifest in every tier, since an icons-only config emits no entries", async () => {
    writeModule({});

    for (const tier of GATE_TIERS) {
      const result = await run(tier);
      expect(result.ok).toBe(true);
      expect(result.findings).toEqual([]);
      expect(result.summary).toBe("asset manifest: empty, nothing to verify");
    }
  });

  it("fails when the emitted module is absent rather than reporting a clean tree", async () => {
    const result = await run();

    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.message)).toEqual(["`.forge/assets.ts` not found"]);
    expect(result.summary).toBe("asset manifest: no emitted module");
  });

  it("fails a DATA block holding a line the reader cannot parse, rather than reading it as empty", async () => {
    writeRaw(`${BUILD_HEADER}\nconst DATA: Record<string, string> = {\n  "app.js": "/assets/app.abc.js"\n};\n`);

    const result = await run();

    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.message)).toEqual([
      '`.forge/assets.ts` is not a module the build writes: the `DATA` line `"app.js": "/assets/app.abc.js"` is not an entry the build writes',
    ]);
  });

  it("fails on a file with no DATA block, distinctly from an empty manifest", async () => {
    writeRaw("export const assets = {};\n");

    const result = await run();

    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.message)).toEqual(["`.forge/assets.ts` declares no `DATA` block, so it is not an emitted assets module"]);
    expect(result.summary).toBe("asset manifest: not an emitted module");
  });
});
