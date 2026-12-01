import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { ARMED_MARKER } from "../../cf/dev/armed";
import type { CheckResult } from "../types";
import { checkDeployUnarmed } from "./deploy-unarmed";
import { gateFixtureRoot } from "./gate.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const PLAIN = { "src/index.ts": "export default {};\n" };

function fixture(files: Record<string, string>): string {
  const root = gateFixtureRoot(files, "forge-deploy-unarmed-");
  roots.push(root);
  return root;
}

function judge(files: Record<string, string>, env: Record<string, string | undefined> = {}, workerConfig?: string | null): CheckResult {
  return checkDeployUnarmed({ root: fixture({ ...PLAIN, ...files }), env, ...(workerConfig === undefined ? {} : { workerConfig }) });
}

/** A `wrangler.jsonc` holding the given keys beside a plain `main`. */
const wrangler = (keys: object): Record<string, string> => ({ "wrangler.jsonc": JSON.stringify({ name: "app", main: "src/index.ts", ...keys }) });

const scripts = (entries: Record<string, string>): Record<string, string> => ({
  "package.json": JSON.stringify({ name: "app", scripts: entries }),
});

const messages = (result: CheckResult): string[] => result.findings.map((finding) => finding.message);

const SHELL = "`WRANGLER_BUILD_CONDITIONS` carries `forge-dev`, so a deploy from this shell bundles every development module";

describe("checkDeployUnarmed — E, F, G, H, J and K, judged by forge cf", () => {
  it("fails a shell whose `WRANGLER_BUILD_CONDITIONS` carries `forge-dev`, under the rule it breaks", () => {
    const [finding] = judge(wrangler({}), { WRANGLER_BUILD_CONDITIONS: "workerd,forge-dev" }).findings;
    expect([finding?.message, finding?.rule]).toEqual([SHELL, "forge-cf-no-ambient-dev-condition"]);
  });

  it("fails a root `.env` carrying `forge-dev`, naming the file and its line", () => {
    const result = judge({ ...wrangler({}), ".env": "A=1\nWRANGLER_BUILD_CONDITIONS=forge-dev\n" });
    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([[".env", 2]]);
  });

  it("passes a shell without it", () => {
    expect(judge(wrangler({}), { WRANGLER_BUILD_CONDITIONS: "workerd,forge-devtools" }).ok).toBe(true);
  });

  it("names the config each finding is about, with the rule that permits no option", () => {
    const [finding] = judge(wrangler({ main: ".forge/x/index.js" })).findings;
    expect([finding?.file, finding?.message, finding?.rule, finding?.detail]).toEqual([
      "wrangler.jsonc",
      "`main` reads an armed artifact — `.forge/x/index.js`",
      "forge-cf-armed-never-deployed",
      ["no deploy may carry a development setting or an armed artifact, and no option permits one"],
    ]);
  });
});

const BARE = (name: string): string => `script \`${name}\` deploys with \`wrangler\` directly, around \`forge cf deploy\``;
const ARMED = (name: string): string => `script \`${name}\` deploys with a development setting or an armed artifact`;
const BARE_STEP = "a workflow step deploys with `wrangler` directly, around `forge cf deploy`";
const ARMED_STEP = "a workflow step deploys with a development setting or an armed artifact";

describe("checkDeployUnarmed — I, a deploy that runs wrangler around forge", () => {
  const bareScripts = [
    "wrangler deploy",
    "npx wrangler versions upload",
    "bunx wrangler@4 deploy -e x",
    "npx wrangler preview",
    "bunx wrangler@4 preview --name pr-1",
    "wrangler deploy --no-bundle .forge/p/index.js",
    "WRANGLER_BUILD_CONDITIONS=forge-dev wrangler deploy",
    "wrangler deploy --dry-run && wrangler deploy --define __FORGE_DEV__:true",
    "npx wrangler@4 deploy --alias x:./src/x.dev.ts",
    "forge cf deploy --check && wrangler versions upload",
    "wrangler --env production deploy",
    "npx wrangler -c wrangler.prod.jsonc versions upload",
  ];

  for (const command of bareScripts) {
    it(`fails the script \`${command}\` under its own rule`, () => {
      const [finding, ...rest] = judge({ ...wrangler({}), ...scripts({ deploy: command }) }).findings;
      expect([finding?.file, finding?.message, finding?.rule, finding?.detail?.length, rest]).toEqual([
        "package.json",
        BARE("deploy"),
        "forge-cf-deploy-through-forge",
        2,
        [],
      ]);
    });
  }

  it("fails a workflow line that runs wrangler, `versions upload` or `preview` alike, naming its line", () => {
    const workflow = "on: push\njobs:\n  ship:\n    steps:\n      - run: npx wrangler versions upload\n      - run: npx wrangler preview\n";
    const result = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow });
    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      [".github/workflows/deploy.yml", 5, BARE_STEP],
      [".github/workflows/deploy.yml", 6, BARE_STEP],
    ]);
  });

  it("fails a workflow line whose wrangler takes a flag before the verb, naming its line", () => {
    const workflow = "on: push\njobs:\n  ship:\n    steps:\n      - run: npx wrangler --env production deploy\n";
    const result = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow });
    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      [".github/workflows/deploy.yml", 5, BARE_STEP],
    ]);
  });

  it("fails a `cloudflare/wrangler-action` step, naming its line", () => {
    const workflow = "steps:\n  - uses: cloudflare/wrangler-action@v3\n    with:\n      apiToken: x\n";
    const [finding] = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow }).findings;
    expect([finding?.line, finding?.message, finding?.rule]).toEqual([
      2,
      "a workflow step runs `cloudflare/wrangler-action`, which deploys with `wrangler` directly",
      "forge-cf-deploy-through-forge",
    ]);
  });

  it("fails a workflow deploy continued over lines, or folded", () => {
    const continued = "steps:\n  - run: |\n      npx wrangler deploy \\\n        --no-bundle .forge/p/index.js\n";
    const folded = "steps:\n  - run: >\n      npx wrangler\n      deploy\n";
    const result = judge({ ...wrangler({}), ".github/workflows/a.yaml": continued, ".github/workflows/b.yml": folded });
    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([
      [".github/workflows/a.yaml", 3],
      [".github/workflows/b.yml", 2],
    ]);
  });

  it("passes a dry run, a preview command that deploys nothing, a dev server on the preview env, a comment, and the forge deploy commands", () => {
    const files = {
      ...wrangler({}),
      ...scripts({
        check: "wrangler deploy --dry-run --outdir dist",
        drop: "wrangler preview delete --name pr-1",
        "dev:preview": "wrangler dev --env preview",
        deploy:
          'forge cf deploy --check && forge db migrate --target remote --yes --account-id "$CLOUDFLARE_ACCOUNT_ID" --api-token "$CLOUDFLARE_API_TOKEN" && forge cf deploy',
        preview: "forge cf preview",
      }),
      ".github/workflows/ci.yml": "steps:\n  # wrangler deploy\n  - run: bunx forge cf upload\n",
    };
    expect(judge(files).ok).toBe(true);
  });
});

describe("checkDeployUnarmed — I, a forge deploy that carries a development setting", () => {
  const armedScripts = [
    "forge cf deploy -- --define __FORGE_DEV__:true",
    "forge cf upload -- --no-bundle .forge/p/index.js",
    "WRANGLER_BUILD_CONDITIONS=forge-dev forge cf deploy",
    "export WRANGLER_BUILD_CONDITIONS=forge-dev && forge cf preview",
    "forge cf deploy -- --alias x:./src/x.dev.ts",
    "forge cf deploy -- --var FORGE_DEV_ORIGINS:https://a.test",
    "wrangler deploy --dry-run; forge cf deploy -- --define __FORGE_DEV__:true",
  ];

  for (const command of armedScripts) {
    it(`fails the script \`${command}\``, () => {
      const result = judge({ ...wrangler({}), ...scripts({ deploy: command }) });
      expect(result.findings.map((finding) => [finding.file, finding.message, finding.rule])).toEqual([
        ["package.json", ARMED("deploy"), "forge-cf-armed-never-deployed"],
      ]);
    });
  }

  it("fails a script that deploys a copy of an armed bundle by its path", () => {
    const files = { ...wrangler({}), ...scripts({ ship: "forge cf deploy -- out/index.js" }), "out/index.js": "x", [`out/${ARMED_MARKER}`]: "" };
    expect(messages(judge(files))).toEqual([ARMED("ship")]);
  });

  it("judges a second worker config a forge deploy script names", () => {
    const files = {
      ...wrangler({}),
      ...scripts({ preview: "forge cf upload -- -c wrangler.preview.jsonc" }),
      "wrangler.preview.jsonc": JSON.stringify({ name: "p", main: ".forge/preview/index.js" }),
    };
    expect(judge(files).findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["wrangler.preview.jsonc", "`main` reads an armed artifact — `.forge/preview/index.js`"],
    ]);
  });

  it("fails a workflow line, folded or continued, naming its line", () => {
    const folded = "steps:\n  - run: >\n      bunx forge cf deploy --\n      --define __FORGE_DEV__:true\n";
    const continued = "steps:\n  - run: |\n      bunx forge cf deploy -- \\\n        --var FORGE_DEV_ORIGINS:x\n";
    const result = judge({ ...wrangler({}), ".github/workflows/a.yml": folded, ".github/workflows/b.yml": continued });
    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      [".github/workflows/a.yml", 2, ARMED_STEP],
      [".github/workflows/b.yml", 3, ARMED_STEP],
    ]);
  });

  it("fails a workflow that exports `forge-dev` to a later deploy step", () => {
    const workflow = "env:\n  WRANGLER_BUILD_CONDITIONS: workerd,forge-dev\nsteps:\n  - run: bunx forge cf deploy\n";
    const result = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow });
    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([[".github/workflows/deploy.yml", 2]]);
  });

  it("passes a workflow that exports `forge-dev` and never deploys", () => {
    const workflow = "env:\n  WRANGLER_BUILD_CONDITIONS: forge-dev\nsteps:\n  - run: npx wrangler deploy --dry-run\n";
    expect(judge({ ...wrangler({}), ".github/workflows/ci.yml": workflow }).ok).toBe(true);
  });
});

describe("checkDeployUnarmed — what it judges", () => {
  it("skips the config rules for `workerConfig: null`, and still runs E and I", () => {
    const result = judge(
      { ...wrangler({ define: { __FORGE_DEV__: "true" } }), ...scripts({ deploy: "forge cf deploy -- .forge/x/index.js" }) },
      { WRANGLER_BUILD_CONDITIONS: "forge-dev" },
      null,
    );
    expect(messages(result)).toEqual([SHELL, "script `deploy` deploys with a development setting or an armed artifact"]);
  });

  it("reports a missing worker config", () => {
    expect(messages(judge({}))).toEqual(["`wrangler.jsonc` not found"]);
  });

  it("summarises what it read when nothing is armed", () => {
    expect(judge(wrangler({})).summary).toBe("nothing a deploy reads from `wrangler.jsonc`, its scripts or its shell is armed");
  });
});
