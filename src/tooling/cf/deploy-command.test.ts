import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isWranglerUpload, judgeDeployCommand, readPackageScripts } from "./deploy-command";
import type { DeployCommandVerdict, DeployScope, PackageScripts } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function packageJson(contents: string | undefined): string {
  const root = mkdtempSync(join(tmpdir(), "forge-deploy-command-"));
  roots.push(root);
  const path = join(root, "package.json");
  if (contents !== undefined) writeFileSync(path, contents);
  return path;
}

const FEAT_15_DEPLOY = "forge cf deploy --check && forge db migrate --remote && forge cf deploy";

const cases: [string, string, PackageScripts, DeployCommandVerdict, DeployScope][] = [
  ["a direct forge deploy", "bunx forge cf deploy", {}, { kind: "forge" }, "production"],
  ["a direct forge upload with arguments", "npx forge cf upload -- --preview-alias x", {}, { kind: "forge" }, "preview"],
  ["a direct forge preview", "npx forge cf preview", {}, { kind: "forge" }, "preview"],
  ["a script running the recommended deploy", "bun run deploy", { deploy: FEAT_15_DEPLOY }, { kind: "forge" }, "production"],
  ["a script reaching forge through another", "npm run ship", { ship: "bun run real", real: "forge cf deploy" }, { kind: "forge" }, "production"],
  ["a wrangler dry run before forge", "npx wrangler deploy --dry-run && forge cf deploy", {}, { kind: "forge" }, "production"],
  ["a direct wrangler deploy", "npx wrangler deploy", {}, { kind: "wrangler", segment: "npx wrangler deploy" }, "production"],
  ["a direct versions upload", "npx wrangler versions upload", {}, { kind: "wrangler", segment: "npx wrangler versions upload" }, "production"],
  ["a direct wrangler preview", "npx wrangler preview", {}, { kind: "wrangler", segment: "npx wrangler preview" }, "production"],
  ["a wrangler preview verb that uploads nothing", "npx wrangler preview delete --name pr-1", {}, { kind: "no-forge" }, "production"],
  ["a version-pinned wrangler", "wrangler@4 deploy", {}, { kind: "wrangler", segment: "wrangler@4 deploy" }, "production"],
  [
    "wrangler after forge",
    "forge cf deploy --check && npx wrangler deploy",
    {},
    { kind: "wrangler", segment: "npx wrangler deploy" },
    "production",
  ],
  [
    "wrangler inside a script",
    "bun run deploy",
    { deploy: "forge db migrate --remote && wrangler deploy" },
    { kind: "wrangler", segment: "wrangler deploy", script: "deploy" },
    "production",
  ],
  [
    "wrangler in a post hook",
    "bun run deploy",
    { deploy: "forge cf deploy", postdeploy: "wrangler deploy" },
    { kind: "wrangler", segment: "wrangler deploy", script: "postdeploy" },
    "production",
  ],
  [
    "a wrangler deploy with a flag before the verb",
    "npx wrangler --env production deploy",
    {},
    { kind: "wrangler", segment: "npx wrangler --env production deploy" },
    "production",
  ],
  [
    "a wrangler deploy with a config flag before the verb",
    "wrangler -c wrangler.prod.jsonc deploy",
    {},
    { kind: "wrangler", segment: "wrangler -c wrangler.prod.jsonc deploy" },
    "production",
  ],
  [
    "a versions upload with a flag before the verb",
    "wrangler --env x versions upload",
    {},
    { kind: "wrangler", segment: "wrangler --env x versions upload" },
    "production",
  ],
  [
    "a flag-first wrangler after forge",
    "forge cf deploy --check && npx wrangler --env production deploy",
    {},
    { kind: "wrangler", segment: "npx wrangler --env production deploy" },
    "production",
  ],
  [
    "a version-pinned wrangler with a flag before the verb",
    "wrangler@4 --env x deploy",
    {},
    { kind: "wrangler", segment: "wrangler@4 --env x deploy" },
    "production",
  ],
  [
    "a flag whose value could be the verb, failing closed",
    "wrangler --log-level debug deploy",
    {},
    { kind: "wrangler", segment: "wrangler --log-level debug deploy" },
    "production",
  ],
  [
    "a flag-first wrangler preview verb that uploads nothing",
    "wrangler --env x preview delete --name pr-1",
    {},
    { kind: "no-forge" },
    "production",
  ],
  ["a flag-first wrangler dry run", "wrangler --env x deploy --dry-run", {}, { kind: "no-forge" }, "production"],
  ["a wrangler versions list", "wrangler versions list", {}, { kind: "no-forge" }, "production"],
  ["a wrangler dev server", "wrangler dev", {}, { kind: "no-forge" }, "production"],
  ["a script package.json lacks", "npm run deploy", {}, { kind: "missing-script", script: "deploy" }, "production"],
  ["a shell script", "./deploy.sh", {}, { kind: "no-forge" }, "production"],
  ["a script form the judge does not recognise", "yarn deploy", { deploy: "forge cf deploy" }, { kind: "no-forge" }, "production"],
  ["a script cycle", "bun run a", { a: "bun run b", b: "bun run a" }, { kind: "no-forge" }, "production"],
  ["a production forge upload", "npx forge cf upload", {}, { kind: "wrong-verb", verb: "upload" }, "production"],
  [
    "a production script running forge preview",
    "bun run preview",
    { preview: "forge cf preview" },
    { kind: "wrong-verb", verb: "preview", script: "preview" },
    "production",
  ],
  ["a preview forge deploy", "bunx forge cf deploy", {}, { kind: "wrong-verb", verb: "deploy" }, "preview"],
  [
    "a preview script running forge deploy",
    "bun run deploy",
    { deploy: FEAT_15_DEPLOY },
    { kind: "wrong-verb", verb: "deploy", script: "deploy" },
    "preview",
  ],
  ["a preview forge deploy after forge preview", "forge cf preview && forge cf deploy", {}, { kind: "wrong-verb", verb: "deploy" }, "preview"],
  [
    "wrangler before a wrong forge verb",
    "npx wrangler deploy && forge cf deploy",
    {},
    { kind: "wrangler", segment: "npx wrangler deploy" },
    "preview",
  ],
];

describe("judgeDeployCommand", () => {
  for (const [name, command, scripts, verdict, scope] of cases) {
    it(`judges ${name} in the ${scope} scope`, () => {
      expect(judgeDeployCommand(command, scripts, scope)).toEqual(verdict);
    });
  }
});

const uploads: { segment: string; expected: boolean }[] = [
  { segment: "wrangler deploy", expected: true },
  { segment: "npx wrangler --env production deploy", expected: true },
  { segment: "wrangler -c wrangler.prod.jsonc deploy", expected: true },
  { segment: "wrangler --env x versions upload", expected: true },
  { segment: "bunx wrangler@4 --env x deploy", expected: true },
  { segment: "wrangler --env x preview", expected: true },
  { segment: "wrangler preview --name pr-1", expected: true },
  { segment: "wrangler --log-level debug deploy", expected: true },
  { segment: "wrangler --name deploy dev", expected: true },
  { segment: "wrangler --env dev deploy", expected: true },
  { segment: "wrangler versions --env x upload", expected: true },
  { segment: "wrangler --env=x deploy", expected: true },
  { segment: "wrangler --env preview dev", expected: true },
  { segment: "wrangler --env x preview delete --name pr-1", expected: false },
  { segment: "wrangler --env x preview delete", expected: false },
  { segment: "wrangler dev --env preview", expected: false },
  { segment: "wrangler tail --env preview", expected: false },
  { segment: "wrangler secret put X --env preview", expected: false },
  { segment: "wrangler --env=preview dev", expected: false },
  { segment: "wrangler dev --name deploy", expected: false },
  { segment: "wrangler preview secret put KEY", expected: false },
  { segment: "wrangler preview base-config", expected: false },
  { segment: "wrangler versions list", expected: false },
  { segment: "wrangler upload versions", expected: false },
  { segment: "wrangler dev", expected: false },
  { segment: "wrangler", expected: false },
  { segment: "forge cf deploy", expected: false },
  { segment: "echo deploy", expected: false },
  { segment: "wranglerx deploy", expected: false },
];

describe("isWranglerUpload", () => {
  for (const { segment, expected } of uploads) {
    it(`judges \`${segment}\` ${expected ? "an upload" : "not an upload"}`, () => {
      expect(isWranglerUpload(segment)).toBe(expected);
    });
  }
});

describe("readPackageScripts", () => {
  it("reads no scripts from an absent file", () => {
    expect(readPackageScripts(packageJson(undefined))).toEqual({ ok: true, data: {} });
  });

  it("reads no scripts from a package.json without them", () => {
    expect(readPackageScripts(packageJson(JSON.stringify({ name: "app" })))).toEqual({ ok: true, data: {} });
  });

  it("reads the scripts by name", () => {
    const path = packageJson(JSON.stringify({ scripts: { deploy: "forge cf deploy" } }));
    expect(readPackageScripts(path)).toEqual({ ok: true, data: { deploy: "forge cf deploy" } });
  });

  it("refuses invalid JSON, naming the path", () => {
    const path = packageJson("{ not json");
    expect(readPackageScripts(path)).toEqual({ ok: false, error: `${path} is not valid JSON` });
  });

  it("refuses a script that is not a string", () => {
    const path = packageJson(JSON.stringify({ scripts: { deploy: 1 } }));
    expect(readPackageScripts(path)).toEqual({ ok: false, error: `${path} "scripts" is not an object of strings` });
  });
});
