import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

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

const wrangler = (keys: object): Record<string, string> => ({ "wrangler.jsonc": JSON.stringify({ name: "app", main: "src/index.ts", ...keys }) });

const scripts = (entries: Record<string, string>): Record<string, string> => ({
  "package.json": JSON.stringify({ name: "app", scripts: entries }),
});

const messages = (result: CheckResult): string[] => result.findings.map((finding) => finding.message);

const SHELL = "`WRANGLER_BUILD_CONDITIONS` carries `forge-dev`, so a deploy from this shell bundles every development module";

describe("checkDeployUnarmed — the config and environment hazards `forge cf` judges", () => {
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

const describeBareDeploy = (name: string): string => `script \`${name}\` deploys with \`wrangler\` directly, around \`forge cf deploy\``;
const describeArmedDeploy = (name: string): string => `script \`${name}\` deploys with a development setting or an armed artifact`;
const BARE_STEP = "a workflow step deploys with `wrangler` directly, around `forge cf deploy`";
const UNARMED = "no deploy may carry a development setting or an armed artifact, and no option permits one";
const BARE_DETAIL =
  "`forge cf deploy`, `forge cf upload` and `forge cf preview` refuse an armed bundle before wrangler uploads it; run them in its place";

const passes = (what: string, refused: string, verb: string, flags: string): [string, string, string, string[]] => [
  what.startsWith("script") ? "package.json" : "",
  `${what} passes ${JSON.stringify(refused)} to \`forge cf ${verb}\`, which refuses them before deploying anything`,
  "forge-cf-wrangler-args-forge-owned",
  [`\`forge cf ${verb}\` takes only ${flags}; drop the rest`],
];
const DEPLOY_FLAGS = "--env, --check, --secrets";
const UPLOAD_FLAGS = "--env, --check, --secrets, --config, --preview-alias";
const APPLY_FLAGS = "--config, --secrets, --site, --commit, --json";
const ARMED_STEP = "a workflow step deploys with a development setting or an armed artifact";

describe("checkDeployUnarmed — `forge-cf-deploy-through-forge`, a deploy that runs wrangler around forge", () => {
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
    "npx wrangler deploy --dry-run & npx wrangler deploy",
    'bash -c "wrangler deploy"',
    "sh -c 'wrangler deploy --dry-run; wrangler deploy'",
    'bash -lc "wrangler deploy"',
  ];

  for (const command of bareScripts) {
    it(`fails the script \`${command}\` under its own rule`, () => {
      const [finding, ...rest] = judge({ ...wrangler({}), ...scripts({ deploy: command }) }).findings;
      expect([finding?.file, finding?.message, finding?.rule, finding?.detail, rest]).toEqual([
        "package.json",
        describeBareDeploy("deploy"),
        "forge-cf-deploy-through-forge",
        [BARE_DETAIL, UNARMED],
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

  it("points a workflow's deploy at Workers Builds, never at a `run:` step, since forge cf deploy uploads only there", () => {
    const workflow = "steps:\n  - uses: cloudflare/wrangler-action@v3\n  - run: npx wrangler deploy\n";
    const details = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow }).findings.map((finding) => finding.detail?.[0]);
    expect(details).toEqual([
      "deploy through Workers Builds, whose deploy command runs `forge cf deploy`; drop the step, since `forge cf deploy` uploads only as a Workers Builds command",
      "deploy through Workers Builds, whose deploy command runs `forge cf deploy`; drop the step, since `forge cf deploy` uploads only as a Workers Builds command",
    ]);
  });

  it("fails a quoted `cloudflare/wrangler-action` step, and a wrangler deploy after a backgrounded dry run, naming each line", () => {
    const workflow = 'steps:\n  - uses: "cloudflare/wrangler-action@v3"\n  - run: npx wrangler deploy --dry-run & npx wrangler deploy\n';
    const result = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow });
    expect(result.findings.map((finding) => [finding.line, finding.message, finding.rule])).toEqual([
      [2, "a workflow step runs `cloudflare/wrangler-action`, which deploys with `wrangler` directly", "forge-cf-deploy-through-forge"],
      [3, BARE_STEP, "forge-cf-deploy-through-forge"],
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

  const spellings: readonly [string, Record<string, string>, [string, number]][] = [
    [
      "a plain scalar broken over lines",
      { ".github/workflows/d.yml": "steps:\n  - run: npx wrangler\n      deploy\n" },
      [".github/workflows/d.yml", 2],
    ],
    [
      "a folded block under a commented header",
      { ".github/workflows/d.yml": "steps:\n  - run: > # ship\n      npx wrangler\n      deploy\n" },
      [".github/workflows/d.yml", 2],
    ],
    [
      "a folded block that opens with a blank line",
      { ".github/workflows/d.yml": "steps:\n  - run: >\n\n      npx wrangler\n      deploy\n" },
      [".github/workflows/d.yml", 2],
    ],
    ["a flow mapping", { ".github/workflows/d.yml": "steps:\n  - {run: npx wrangler deploy}\n" }, [".github/workflows/d.yml", 2]],
    [
      "a composite action",
      { ".github/actions/ci/ship/action.yml": "runs:\n  using: composite\n  steps:\n    - run: npx wrangler deploy\n      shell: bash\n" },
      [".github/actions/ci/ship/action.yml", 4],
    ],
    [
      "a shell script a package script runs",
      { ...scripts({ ship: "bash scripts/ship.sh" }), "scripts/ship.sh": "set -e\nnpx wrangler deploy\n" },
      ["scripts/ship.sh", 2],
    ],
    [
      "a shell script another shell script runs from a workflow, without an extension",
      {
        ".github/workflows/d.yml": 'steps:\n  - run: bash -c "./a.sh && true"\n',
        "a.sh": "exec ./bin/ship\n",
        "bin/ship": "#!/usr/bin/env bash\nnpx wrangler deploy\n",
      },
      ["bin/ship", 2],
    ],
  ];

  for (const [name, files, [file, line]] of spellings) {
    it(`fails a wrangler deploy in ${name}, naming its line`, () => {
      const { findings } = judge({ ...wrangler({}), ...files });
      expect(findings.map((finding) => [finding.file, finding.line, finding.rule])).toEqual([[file, line, "forge-cf-deploy-through-forge"]]);
    });
  }

  it("fails a `cloudflare/wrangler-action` step written as a flow mapping, naming its line", () => {
    const { findings } = judge({ ...wrangler({}), ".github/workflows/d.yml": "steps:\n  - {uses: cloudflare/wrangler-action@v3}\n" });
    expect(findings.map((finding) => [finding.line, finding.message])).toEqual([
      [2, "a workflow step runs `cloudflare/wrangler-action`, which deploys with `wrangler` directly"],
    ]);
  });

  it("fails a workflow it cannot read as YAML, naming the file", () => {
    const { findings } = judge({ ...wrangler({}), ".github/workflows/d.yml": "steps: [\n" });
    expect(findings.map((finding) => [finding.file, finding.message.split(" — ")[0]])).toEqual([
      [".github/workflows/d.yml", "cannot be read as YAML, so no deploy it runs is judged"],
    ]);
  });

  it("passes a deploy naming the root itself, whose `.forge` holds an armed build, or an armed path outside the root", () => {
    const outer = fixture({
      ...Object.fromEntries(
        Object.entries({
          ...PLAIN,
          ...wrangler({}),
          ...scripts({ here: "forge cf deploy --secrets=.", outside: "forge cf deploy --secrets ../armed/secrets.ts" }),
          [`.forge/build/${ARMED_MARKER}`]: "",
        }).map(([path, text]) => [`app/${path}`, text]),
      ),
      "armed/secrets.ts": "export const secrets = {};\n",
      [`armed/${ARMED_MARKER}`]: "",
    });
    expect(checkDeployUnarmed({ root: join(outer, "app"), env: {} }).findings).toEqual([]);
  });

  it("passes a command naming a shell script that deploys nothing, a missing one, one outside the root and a directory", () => {
    const files = {
      ...scripts({ a: "bash scripts/a.sh scripts/gone.sh ../x.sh scripts src/index.ts" }),
      "scripts/a.sh": "# wrangler deploy\necho a\n",
    };
    expect(judge({ ...wrangler({}), ...files }).findings).toEqual([]);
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

describe("checkDeployUnarmed — `forge-cf-armed-never-deployed`, a forge deploy that carries a development setting", () => {
  const armedScripts: { command: string; also: [string, string, string, string[]][] }[] = [
    { command: "WRANGLER_BUILD_CONDITIONS=forge-dev forge cf deploy", also: [] },
    { command: "export WRANGLER_BUILD_CONDITIONS=forge-dev && forge cf preview", also: [] },
    {
      command: "forge cf deploy -- --define __FORGE_DEV__:true",
      also: [passes("script `deploy`", "-- --define __FORGE_DEV__:true", "deploy", DEPLOY_FLAGS)],
    },
    {
      command: "forge cf upload -- --no-bundle .forge/p/index.js",
      also: [passes("script `deploy`", "-- --no-bundle .forge/p/index.js", "upload", UPLOAD_FLAGS)],
    },
    {
      command: "forge cf deploy -- --alias x:./src/x.dev.ts",
      also: [passes("script `deploy`", "-- --alias x:./src/x.dev.ts", "deploy", DEPLOY_FLAGS)],
    },
    {
      command: "forge cf deploy -- --var FORGE_DEV_ORIGINS:https://a.test",
      also: [passes("script `deploy`", "-- --var FORGE_DEV_ORIGINS:https://a.test", "deploy", DEPLOY_FLAGS)],
    },
    {
      command: "wrangler deploy --dry-run; forge cf deploy -- --define __FORGE_DEV__:true",
      also: [passes("script `deploy`", "-- --define __FORGE_DEV__:true", "deploy", DEPLOY_FLAGS)],
    },
  ];

  for (const { command, also } of armedScripts) {
    it(`fails the script \`${command}\` as armed${also.length > 0 ? ", and for the arguments the verb refuses" : ""}`, () => {
      const result = judge({ ...wrangler({}), ...scripts({ deploy: command }) });
      expect(result.findings.map((finding) => [finding.file, finding.message, finding.rule, finding.detail])).toEqual([
        ["package.json", describeArmedDeploy("deploy"), "forge-cf-armed-never-deployed", [UNARMED]],
        ...also,
      ]);
    });
  }

  it("fails a script that deploys a copy of an armed bundle by its path, a positional the verb refuses too", () => {
    const files = { ...wrangler({}), ...scripts({ ship: "forge cf deploy out/index.js" }), "out/index.js": "x", [`out/${ARMED_MARKER}`]: "" };
    expect(messages(judge(files))).toEqual([describeArmedDeploy("ship"), passes("script `ship`", "out/index.js", "deploy", DEPLOY_FLAGS)[1]]);
  });

  it("passes a script naming a clean file by its path for the armed rule, failing it only for the positional", () => {
    const files = { ...wrangler({}), ...scripts({ ship: "forge cf deploy out/index.js" }), "out/index.js": "x" };
    expect(messages(judge(files))).toEqual([passes("script `ship`", "out/index.js", "deploy", DEPLOY_FLAGS)[1]]);
  });

  it("judges a second worker config a forge deploy script names", () => {
    const files = {
      ...wrangler({}),
      ...scripts({ preview: "forge cf upload --config wrangler.preview.jsonc" }),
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
      [".github/workflows/a.yml", 2, passes("a workflow step", "-- --define __FORGE_DEV__:true", "deploy", DEPLOY_FLAGS)[1]],
      [".github/workflows/b.yml", 3, ARMED_STEP],
      [".github/workflows/b.yml", 3, passes("a workflow step", "-- --var FORGE_DEV_ORIGINS:x", "deploy", DEPLOY_FLAGS)[1]],
    ]);
  });

  it("fails a workflow line setting `forge-dev` before its forge deploy, naming its line", () => {
    const workflow = "steps:\n  - run: WRANGLER_BUILD_CONDITIONS=forge-dev forge cf deploy\n";
    const result = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow });
    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message, finding.rule])).toEqual([
      [".github/workflows/deploy.yml", 2, ARMED_STEP, "forge-cf-armed-never-deployed"],
    ]);
  });

  it("passes a workflow line whose only `forge-dev` setting is in a trailing comment", () => {
    const workflow = "steps:\n  - run: forge cf deploy # WRANGLER_BUILD_CONDITIONS=forge-dev\n";
    expect(judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow }).findings).toEqual([]);
  });

  it("passes an armed path or `forge-dev` that is only echoed or commented, and a dev setting before an echoed forge deploy", () => {
    const files = {
      ...wrangler({}),
      ...scripts({
        echoed: "forge cf deploy --env x && echo .forge/a",
        commented: "forge cf deploy --env x # .forge/a",
        dev: "forge cf deploy --env x # forge-dev",
        alias: 'forge cf deploy --env x; echo "src/x.dev.ts"',
        quoted: 'WRANGLER_BUILD_CONDITIONS=forge-dev echo "forge cf deploy"',
      }),
      ".forge/a": "x",
      [`.forge/${ARMED_MARKER}`]: "",
      ".github/workflows/ci.yml": "steps:\n  - run: forge cf deploy --env x # .forge/a forge-dev\n  - run: echo .forge/a && forge cf deploy\n",
    };
    expect(judge(files).findings).toEqual([]);
  });

  it("judges a worker config a forge deploy names in a quoted `--config`", () => {
    const files = {
      ...wrangler({}),
      ...scripts({ preview: 'forge cf upload --config "other.jsonc"' }),
      "other.jsonc": JSON.stringify({ name: "p", main: ".forge/preview/index.js" }),
    };
    expect(judge(files).findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["other.jsonc", "`main` reads an armed artifact — `.forge/preview/index.js`"],
    ]);
  });

  it("fails a workflow that exports `forge-dev` to a later deploy step", () => {
    const workflow = "env:\n  WRANGLER_BUILD_CONDITIONS: workerd,forge-dev\nsteps:\n  - run: bunx forge cf deploy\n";
    const result = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow });
    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([[".github/workflows/deploy.yml", 2]]);
  });

  it("fails a workflow that exports `forge-dev` to a shell script that deploys", () => {
    const workflow = "env:\n  WRANGLER_BUILD_CONDITIONS: workerd,forge-dev\nsteps:\n  - run: ./ship.sh\n";
    const result = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow, "ship.sh": "forge cf deploy\n" });
    expect(result.findings.map((finding) => [finding.file, finding.line])).toEqual([[".github/workflows/deploy.yml", 2]]);
  });

  it("passes a workflow that exports `forge-dev` and never deploys", () => {
    const workflow = "env:\n  WRANGLER_BUILD_CONDITIONS: forge-dev\nsteps:\n  - run: npx wrangler deploy --dry-run\n";
    expect(judge({ ...wrangler({}), ".github/workflows/ci.yml": workflow }).ok).toBe(true);
  });
});

describe("checkDeployUnarmed — a forge deploy verb given arguments it refuses", () => {
  const refusedScripts: { command: string; refused: string; verb: string; flags: string }[] = [
    { command: "forge cf deploy -- --env staging", refused: "-- --env staging", verb: "deploy", flags: DEPLOY_FLAGS },
    { command: "forge cf deploy src/index.ts", refused: "src/index.ts", verb: "deploy", flags: DEPLOY_FLAGS },
    { command: "forge cf deploy --name x", refused: "--name x", verb: "deploy", flags: DEPLOY_FLAGS },
    { command: "forge cf upload --preview-name pr-1", refused: "--preview-name pr-1", verb: "upload", flags: UPLOAD_FLAGS },
    { command: "forge cf deploy --check && forge cf deploy -e prod", refused: "-e prod", verb: "deploy", flags: DEPLOY_FLAGS },
    { command: "forge cf apply --commit --prune X", refused: "--prune X", verb: "apply", flags: APPLY_FLAGS },
  ];

  for (const { command, refused, verb, flags } of refusedScripts) {
    it(`fails the script \`${command}\`, naming ${JSON.stringify(refused)} and the verb's flags`, () => {
      const result = judge({ ...wrangler({}), ...scripts({ deploy: command }) });
      expect(result.findings.map((finding) => [finding.file, finding.message, finding.rule, finding.detail])).toEqual([
        passes("script `deploy`", refused, verb, flags),
      ]);
    });
  }

  it("fails each workflow line whose forge verb takes `--`, a positional or a flag it does not take, naming its line", () => {
    const workflow = [
      "steps:",
      "  - run: bunx forge cf deploy -- --env staging",
      "  - run: npx forge cf deploy src/index.ts",
      "  - run: forge cf upload --name x # preview",
      "",
    ].join("\n");
    const result = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow });
    const step = (line: number, refused: string, verb: string, flags: string) => {
      const [, message, rule, detail] = passes("a workflow step", refused, verb, flags);
      return [".github/workflows/deploy.yml", line, message, rule, detail];
    };
    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message, finding.rule, finding.detail])).toEqual([
      step(2, "-- --env staging", "deploy", DEPLOY_FLAGS),
      step(3, "src/index.ts", "deploy", DEPLOY_FLAGS),
      step(4, "--name x", "upload", UPLOAD_FLAGS),
    ]);
  });

  it("passes the verbs' own flags in a script, and a quoted or commented workflow line", () => {
    const files = {
      ...wrangler({}),
      ...scripts({
        deploy: "forge cf deploy --env x",
        ship: "forge cf deploy --check --env=x && forge cf deploy --env x",
        bare: "forge cf deploy --",
      }),
      ".github/workflows/ci.yml": [
        "steps:",
        '  - run: "forge cf deploy"',
        "  - run: 'forge cf upload --preview-alias pr'",
        "  - run: forge cf deploy --env production # ships main",
        "",
      ].join("\n"),
    };
    expect(judge(files).findings).toEqual([]);
  });

  it("passes forge verbs given a GitHub expression, a quoted separator, a redirection, a background `&` or a comment", () => {
    const files = {
      ...wrangler({}),
      ...scripts({
        deploy: "forge cf deploy --env production 2>&1",
        log: "forge cf deploy --env production > deploy.log",
        quiet: "forge cf deploy --env x 2>/dev/null &",
        commented: "echo ship # forge cf deploy -- x",
      }),
      ".github/workflows/preview.yml": [
        "steps:",
        '  - run: npx forge cf upload --preview-alias "pr-${{ github.event.number }}"',
        "  - run: npx forge cf upload --preview-alias pr-${{ github.event.number }}",
        "  - run: forge cf upload --preview-alias ${{ github.head_ref || github.ref_name }}",
        "  - run: forge cf upload --env \"a;b\" --preview-alias 'x|y'",
        '  - run: forge cf deploy --env "a #b"',
        "  - run: forge cf deploy --env x&",
        "  - run: echo ship # forge cf deploy -- x",
        "",
      ].join("\n"),
    };
    expect(judge(files).findings).toEqual([]);
  });

  it("still fails a refused argument on a line with a GitHub expression, a quote or a redirection, naming its line", () => {
    const workflow = [
      "steps:",
      '  - run: npx forge cf upload --preview-alias "pr-${{ github.event.number }}" -- --name x',
      "  - run: forge cf deploy --env 2>&1",
      '  - run: forge cf deploy "src/a b.ts" > deploy.log',
      "  - run: forge cf deploy --name ${{ a || b }} &",
      "",
    ].join("\n");
    const result = judge({
      ...wrangler({}),
      ...scripts({ deploy: "forge cf deploy --env > deploy.log" }),
      ".github/workflows/deploy.yml": workflow,
    });
    expect(result.findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      ["package.json", undefined, passes("script `deploy`", "--env", "deploy", DEPLOY_FLAGS)[1]],
      [".github/workflows/deploy.yml", 2, passes("a workflow step", "-- --name x", "upload", UPLOAD_FLAGS)[1]],
      [".github/workflows/deploy.yml", 3, passes("a workflow step", "--env", "deploy", DEPLOY_FLAGS)[1]],
      [".github/workflows/deploy.yml", 4, passes("a workflow step", "src/a b.ts", "deploy", DEPLOY_FLAGS)[1]],
      [".github/workflows/deploy.yml", 5, passes("a workflow step", "--name ${{ a || b }}", "deploy", DEPLOY_FLAGS)[1]],
    ]);
  });

  it("passes a quoted `run:` value with a trailing comment, a single-quoted one escaping `''`, and an echoed forge deploy", () => {
    const files = {
      ...wrangler({}),
      ...scripts({ say: 'echo "forge cf deploy -- x"' }),
      ".github/workflows/ci.yml": [
        "steps:",
        '  - run: "forge cf deploy" # c',
        "  - run: 'forge cf upload --preview-alias ''pr x'''",
        '  - run: echo "forge cf deploy -- x"',
        "",
      ].join("\n"),
    };
    expect(judge(files).findings).toEqual([]);
  });

  it("fails a refused argument inside a quoted, a single-quoted or a folded `run:` value, naming its line", () => {
    const workflow = [
      "steps:",
      '  - run: "forge cf deploy -- x" # c',
      "  - run: 'forge cf deploy ''a b'''",
      "  - run: >",
      "      forge cf deploy",
      "      --bad",
      "",
    ].join("\n");
    const result = judge({ ...wrangler({}), ".github/workflows/deploy.yml": workflow });
    expect(result.findings.map((finding) => [finding.line, finding.message])).toEqual([
      [2, passes("a workflow step", "-- x", "deploy", DEPLOY_FLAGS)[1]],
      [3, passes("a workflow step", "a b", "deploy", DEPLOY_FLAGS)[1]],
      [4, passes("a workflow step", "--bad", "deploy", DEPLOY_FLAGS)[1]],
    ]);
  });

  it("fails wrangler after a forge deploy, and passes a wrangler deploy only in a comment", () => {
    const files = {
      ...wrangler({}),
      ...scripts({ ship: "forge cf deploy && wrangler deploy", note: "forge cf deploy # then wrangler deploy" }),
      ".github/workflows/deploy.yml":
        "steps:\n  - run: forge cf deploy # not npx wrangler deploy\n  - run: forge cf deploy && npx wrangler deploy\n",
    };
    expect(judge(files).findings.map((finding) => [finding.file, finding.line, finding.message])).toEqual([
      ["package.json", undefined, describeBareDeploy("ship")],
      [".github/workflows/deploy.yml", 3, BARE_STEP],
    ]);
  });
});

describe("checkDeployUnarmed — what it judges", () => {
  it("skips the config rules for `workerConfig: null`, and still judges the shell and the deploy scripts", () => {
    const result = judge(
      { ...wrangler({ define: { __FORGE_DEV__: "true" } }), ...scripts({ deploy: "forge cf deploy -- .forge/x/index.js" }) },
      { WRANGLER_BUILD_CONDITIONS: "forge-dev" },
      null,
    );
    expect(messages(result)).toEqual([
      SHELL,
      "script `deploy` deploys with a development setting or an armed artifact",
      passes("script `deploy`", "-- .forge/x/index.js", "deploy", DEPLOY_FLAGS)[1],
    ]);
  });

  it("reports a missing worker config", () => {
    expect(messages(judge({}))).toEqual(["`wrangler.jsonc` not found"]);
  });

  it("summarizes what it read when nothing is armed", () => {
    expect(judge(wrangler({})).summary).toBe("nothing a deploy reads from `wrangler.jsonc`, its scripts or its shell is armed");
  });
});
