import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { renderFacesModule } from "../../src/tooling/assets/font-emit";
import type { FontEmit, FontPackData } from "../../src/tooling/assets/types";
import { ARMED_BANNER } from "../../src/tooling/cf/dev/armed";
import { runDeployVerb } from "../../src/tooling/cf/dev/deploy";
import type { CliContext, SpawnSync } from "../../src/tooling/cli/types";
import { stylePlain } from "../../src/tooling/term/color";
import { collectCommandOutput, runWrangler } from "./cli";

const CONFIG = {
  name: "upload-probe",
  main: "src/app.ts",
  compatibility_date: "2026-01-01",
  compatibility_flags: ["nodejs_compat"],
  upload_source_maps: true,
  rules: [{ type: "Text", globs: ["**/*.md"], fallthrough: true }],
  vars: { PHASE: "live" },
  durable_objects: { bindings: [{ name: "ROOM", class_name: "Room" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["Room"] }],
};

const FILES: Record<string, string | Uint8Array> = {
  "src/app.ts": [
    'import { Buffer } from "node:buffer";',
    'import wasm from "./empty.wasm";',
    'import note from "./note.txt";',
    'import page from "./templates/page.md";',
    'import blob from "./blob.bin";',
    'import { fail } from "./fail";',
    "export class Room {}",
    "export default {",
    "  async fetch(): Promise<Response> {",
    '    const { lazy } = await import("./lazy");',
    '    if (!wasm) fail("no wasm");',
    "    return new Response(note + page + blob.byteLength + lazy + Buffer.from(note).length);",
    "  },",
    "};",
    "",
  ].join("\n"),
  "src/fail.ts": "export function fail(message: string): never {\n  throw new Error(message);\n}\n",
  "src/lazy.ts": 'export const lazy: string = "lazy";\n',
  "src/empty.wasm": new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
  "src/note.txt": "note\n",
  "src/templates/page.md": "# page\n",
  "src/blob.bin": new Uint8Array([1, 2, 255]),
};

const roots: string[] = [];

test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function writeApp(config: Readonly<Record<string, unknown>> = CONFIG): string {
  const root = mkdtempSync(join(tmpdir(), "forge-cf-deploy-upload-"));
  roots.push(root);
  for (const [path, content] of Object.entries({ ...FILES, "wrangler.jsonc": JSON.stringify(config) })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

interface UploadPart {
  readonly type: string;
  readonly content: unknown;
}

function readSourceMap(text: string): unknown {
  const map = JSON.parse(text) as { sources: string[] };
  // Wrangler strips a leading `../` from an unbundled map's sources, which only a file outside the app has.
  return { ...map, sources: map.sources.map((source) => source.replace(/^(?:\.\.\/)+/, "")) };
}

async function readUpload(path: string): Promise<Record<string, UploadPart>> {
  const bytes = new Uint8Array(readFileSync(path));
  const boundary = new TextDecoder().decode(bytes).split("\r\n", 1)[0]?.slice(2) ?? "";
  const form = await new Response(bytes, { headers: { "content-type": `multipart/form-data; boundary=${boundary}` } }).formData();
  const parts = await Promise.all(
    [...form.entries()].map(async ([name, value]): Promise<[string, UploadPart]> => {
      if (typeof value === "string") return [name, { type: "field", content: JSON.parse(value) }];
      const content = value.type === "application/source-map" ? readSourceMap(await value.text()) : [...new Uint8Array(await value.arrayBuffer())];
      return [name.replace(/^\.\//, ""), { type: value.type, content }];
    }),
  );
  return Object.fromEntries(parts);
}

async function deployThroughForge(root: string): Promise<{ code: number | string; calls: string[][]; err: string[] }> {
  const cli = fileURLToPath(new URL("./bin/wrangler.js", import.meta.resolve("wrangler/package.json")));
  const calls: string[][] = [];
  const err: string[] = [];
  const spawn: SpawnSync = (_command, args) => {
    calls.push(args);
    // No upload may leave the test, so the second call becomes a dry run that writes what it would send.
    const upload = args.includes("--dry-run") ? [] : ["--dry-run", "--outfile", "sent.form"];
    const ran = spawnSync("node", [cli, ...args, ...upload], {
      cwd: root,
      encoding: "utf-8",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    });
    if (ran.status !== 0) err.push(ran.stderr);
    return { status: ran.status };
  };
  const io = {
    stdout: () => {},
    stderr: (message: string) => err.push(message),
    exit: (code: number): never => {
      throw new Error(`exit ${code}`);
    },
  };
  const ctx: CliContext = { io, out: stylePlain, err: stylePlain, width: 100 };
  const run = {
    env: undefined,
    config: undefined,
    check: false,
    secrets: undefined,
    judgesSecrets: false,
    verbOnly: [],
    root,
    remote: { env: { WORKERS_CI: "1" } },
  };
  try {
    return { code: await runDeployVerb(run, ctx, spawn), calls, err };
  } catch (error) {
    return { code: error instanceof Error ? error.message : String(error), calls, err };
  }
}

const leftovers = (root: string): string[] => readdirSync(join(root, ".wrangler", "tmp")).filter((name) => name.startsWith("forge-cf-deploy-"));

const forgeRoot = fileURLToPath(new URL("../..", import.meta.url));

const FACE_PACKS: FontPackData[] = [
  {
    family: "Inter",
    faces: [
      {
        postScriptName: "Inter-Regular",
        weight: 400,
        style: "normal",
        stretch: 100,
        sfnt: "inter.ttf",
        metrics: { unitsPerEm: 1000, ascent: 800, descent: -200, bbox: [0, -200, 1000, 800], advances: {}, glyphs: {}, kerning: {} },
      },
    ],
  },
];

const FACE_EMIT: FontEmit = { to: ".forge/faces.ts", faces: { Inter: { "400": "body" } }, defaults: { regular: "body", bold: "body" } };

async function writeGeneratedApp(extraImport = ""): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "forge-cf-deploy-generated-"));
  roots.push(root);
  const files = {
    "wrangler.jsonc": JSON.stringify({ name: "generated-probe", main: "src/app.ts", compatibility_date: "2026-01-01" }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@assets": ["./.forge/assets.ts"], "@faces": ["./.forge/faces.ts"] } } }),
    "config/assets.config.ts": 'export const assetsConfig = { js: { bundles: [{ entry: "src/client.ts", outdir: "js" }] } };\n',
    "src/client.ts": 'console.log("client");\n',
    "src/app.ts": `import { assets } from "@assets";\nimport { FACES } from "@faces";\n${extraImport}export default { fetch: () => new Response(assets.path("js/client.js") + FACES.length) };\n`,
    ".forge/faces.ts": renderFacesModule(FACE_PACKS, () => new Uint8Array([0, 1, 0, 0]), FACE_EMIT),
    ".forge/preview/extra.ts": 'console.log("armed");\n',
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  mkdirSync(join(root, "node_modules/@y-core"), { recursive: true });
  symlinkSync(forgeRoot, join(root, "node_modules/@y-core/forge"), "dir");
  const built = await collectCommandOutput(
    "bun",
    ["run", join(forgeRoot, "src/tooling/root/bin.ts"), "assets", "build", "--root", root],
    forgeRoot,
  );
  expect(built.code, built.stderr).toBe(0);
  return root;
}

test.describe("forge cf deploy judges the modules forge's asset build writes into .forge/", () => {
  test.describe.configure({ timeout: 120_000 });

  test("deploys an app importing the assets and faces modules", async () => {
    const root = await writeGeneratedApp();
    const { code, calls, err } = await deployThroughForge(root);
    expect([code, err, calls.length]).toEqual([0, [], 2]);
    const sent = readFileSync(join(root, "sent.form"), "utf-8");
    expect([sent.includes("js/client.js"), sent.includes("Inter-Regular")]).toEqual([true, true]);
  });

  test("refuses that app once it also imports a file from .forge/preview/", async () => {
    const { code, calls, err } = await deployThroughForge(await writeGeneratedApp('import "../.forge/preview/extra";\n'));
    expect([code, calls.length, err[0]]).toEqual([
      "refused to deploy: 1 finding above, so wrangler uploaded nothing",
      1,
      "armed artifact in the bundle — `.forge/preview/extra.ts`",
    ]);
  });

  test("refuses that app once its assets module carries the armed banner", async () => {
    const root = await writeGeneratedApp();
    const assets = join(root, ".forge/assets.ts");
    writeFileSync(assets, `${readFileSync(assets, "utf-8")}${ARMED_BANNER}\n`);
    const { code, calls, err } = await deployThroughForge(root);
    expect([typeof code, calls.length, err[0]]).toEqual(["string", 1, "armed artifact in the bundle — `.forge/assets.ts`"]);
  });
});

test.describe("forge cf deploy uploads the build it judged", () => {
  test.describe.configure({ timeout: 120_000 });

  test("sends the same code, modules, metadata and source maps as wrangler's own bundled deploy", async () => {
    const root = writeApp();
    const built = await runWrangler(["deploy", "--dry-run", "--outfile", "built.form"], root);
    expect(built.code, built.stderr).toBe(0);
    const deployed = await deployThroughForge(root);
    expect([deployed.code, deployed.err, deployed.calls.length, deployed.calls[1]?.includes("--no-bundle"), leftovers(root)]).toEqual([
      0,
      [],
      2,
      true,
      [],
    ]);
    const sent = await readUpload(join(root, "sent.form"));
    expect(Object.keys(sent)).toHaveLength(7);
    expect(sent).toEqual(await readUpload(join(root, "built.form")));
  });

  test("refuses a rule matching the source import but not the built file, and deploys with the glob it suggests", async () => {
    const root = writeApp({ ...CONFIG, rules: [{ type: "Text", globs: ["./templates/*.md"], fallthrough: true }] });
    const { code, calls, err } = await deployThroughForge(root);
    expect([code, calls.length, existsSync(join(root, "sent.form")), leftovers(root)]).toEqual([
      "refused to deploy: 1 finding above, so wrangler uploaded nothing",
      1,
      false,
      [],
    ]);
    expect(err[0]).toMatch(/^no module rule matches the built module `[\da-f]{40}-page\.md`, so the upload would leave it out$/);
    const glob = /glob as `([^`]+)`/.exec(err[1] ?? "")?.[1] ?? "";
    expect(glob).toBe("**/*page.md");
    const fixed = await deployThroughForge(writeApp({ ...CONFIG, rules: [{ type: "Text", globs: [glob], fallthrough: true }] }));
    expect([fixed.code, fixed.err]).toEqual([0, []]);
  });

  test("deploys a module named README.md, the name of the note wrangler writes beside a build", async () => {
    const root = writeApp({ ...CONFIG, preserve_file_names: true });
    writeFileSync(join(root, "src/README.md"), "the app's own\n");
    writeFileSync(join(root, "src/lazy.ts"), 'import readme from "./README.md";\nexport const lazy: string = readme;\n');
    const { code, err } = await deployThroughForge(root);
    expect([code, err]).toEqual([0, []]);
    const sent = await readUpload(join(root, "sent.form"));
    expect(sent["README.md"]).toEqual({ type: "text/plain", content: [...new TextEncoder().encode("the app's own\n")] });
  });

  test("refuses, before any upload, a module whose linked source map would fail it", async () => {
    const root = writeApp();
    writeFileSync(join(root, "src/note.txt"), "note\n//# sourceMappingURL=note.txt.map\n");
    const { calls, err } = await deployThroughForge(root);
    expect([calls.length, err.length]).toEqual([1, 2]);
    expect(err[0]).toContain("ends in a `sourceMappingURL` comment");
  });

  test("deploys a Worker that has assets and no code without naming a script", async () => {
    const root = writeApp({ name: "assets-only", compatibility_date: "2026-01-01", assets: { directory: "src" } });
    const { code, calls, err } = await deployThroughForge(root);
    expect([code, err, calls[1]]).toEqual([0, [], ["deploy"]]);
  });
});
