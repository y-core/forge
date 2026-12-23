import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  findForgeDeploy,
  assessDeployCommand,
  listForgeVerbFlags,
  readPackageScripts,
  refusedForgeArguments,
  runsWranglerUpload,
  setsDryRun,
  shellSegments,
} from "./deploy-command";
import type { DeployCommandVerdict, DeployScope, ForgeDeployVerb, PackageScripts } from "./types";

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
  ["a direct forge upload with its own flag", "npx forge cf upload --preview-alias x", {}, { kind: "forge" }, "preview"],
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
  ["a script run by yarn's shorthand", "yarn deploy", { deploy: "forge cf deploy" }, { kind: "forge" }, "production"],
  [
    "a script run by bun's shorthand",
    "bun ship",
    { ship: "wrangler deploy" },
    { kind: "wrangler", segment: "wrangler deploy", script: "ship" },
    "production",
  ],
  ["a script run by pnpm's shorthand", "pnpm ship", { ship: "forge cf deploy" }, { kind: "forge" }, "production"],
  [
    "a runner's own command no script shares a name with",
    "bun install && forge cf deploy",
    { deploy: "wrangler deploy" },
    { kind: "forge" },
    "production",
  ],
  [
    "a wrangler dry run set false",
    "wrangler deploy --dry-run=false",
    {},
    { kind: "wrangler", segment: "wrangler deploy --dry-run=false" },
    "production",
  ],
  [
    "a wrangler dry run given false",
    "wrangler deploy --dry-run false",
    {},
    { kind: "wrangler", segment: "wrangler deploy --dry-run false" },
    "production",
  ],
  [
    "a wrangler dry run undone later",
    "wrangler deploy --dry-run --no-dry-run",
    {},
    { kind: "wrangler", segment: "wrangler deploy --dry-run --no-dry-run" },
    "production",
  ],
  [
    "a wrangler upload whose flag value quotes the dry run",
    "wrangler deploy --message 'not a --dry-run'",
    {},
    { kind: "wrangler", segment: "wrangler deploy --message 'not a --dry-run'" },
    "production",
  ],
  ["a wrangler dry run set true", "wrangler deploy --dry-run=true", {}, { kind: "no-forge" }, "production"],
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
  ["a forge deploy with its --env", "forge cf deploy --env staging", {}, { kind: "forge" }, "production"],
  [
    "a forge deploy with --env= and --check, which judges and deploys nothing",
    "forge cf deploy --env=staging --check",
    {},
    { kind: "no-forge" },
    "production",
  ],
  [
    "a forge deploy with --check=false, which the verdict reads as judging only",
    "forge cf deploy --check=false",
    {},
    { kind: "no-forge" },
    "production",
  ],
  ["a forge upload with --check alone", "forge cf upload --check", {}, { kind: "no-forge" }, "preview"],
  [
    "wrangler run through its bin entry after a forge check",
    "forge cf deploy --check && node node_modules/wrangler/bin/wrangler.js deploy",
    {},
    { kind: "wrangler", segment: "node node_modules/wrangler/bin/wrangler.js deploy" },
    "production",
  ],
  [
    "wrangler run through its bundled cli entry",
    "node node_modules/wrangler/wrangler-dist/cli.js versions upload",
    {},
    { kind: "wrangler", segment: "node node_modules/wrangler/wrangler-dist/cli.js versions upload" },
    "production",
  ],
  ["a forge deploy with a bare trailing --", "forge cf deploy --", {}, { kind: "forge" }, "production"],
  ["a forge upload with its --config and --preview-alias", "forge cf upload --config c.jsonc --preview-alias pr", {}, { kind: "forge" }, "preview"],
  [
    "a forge preview with its --preview-name and --secrets",
    "forge cf preview --preview-name pr-1 --secrets src/s.ts",
    {},
    { kind: "forge" },
    "preview",
  ],
  [
    "a forge deploy passing wrangler flags after --",
    "npx forge cf deploy -- --env staging",
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["--", "--env", "staging"] },
    "production",
  ],
  [
    "a forge deploy given a positional",
    "forge cf deploy src/index.ts",
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["src/index.ts"] },
    "production",
  ],
  [
    "a forge deploy given --name",
    "forge cf deploy --name x",
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["--name", "x"] },
    "production",
  ],
  [
    "a forge deploy given a short flag",
    "forge cf deploy -e prod",
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["-e", "prod"] },
    "production",
  ],
  [
    "a forge deploy whose --env has no value",
    "forge cf deploy --env",
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["--env"] },
    "production",
  ],
  [
    "a forge deploy whose --env is followed by a flag",
    "forge cf deploy --env --check",
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["--env"] },
    "production",
  ],
  [
    "a forge deploy given upload's --preview-alias",
    "forge cf deploy --preview-alias x",
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["--preview-alias", "x"] },
    "production",
  ],
  [
    "a forge upload given preview's --preview-name",
    "forge cf upload --preview-name x",
    {},
    { kind: "wrong-arguments", verb: "upload", arguments: ["--preview-name", "x"] },
    "preview",
  ],
  [
    "a script passing a forge deploy wrangler flags after --",
    "bun run deploy",
    { deploy: "forge cf deploy -- --env production" },
    { kind: "wrong-arguments", verb: "deploy", arguments: ["--", "--env", "production"], script: "deploy" },
    "production",
  ],
  [
    "wrangler before a forge deploy given arguments",
    "npx wrangler deploy && forge cf deploy -- x",
    {},
    { kind: "wrangler", segment: "npx wrangler deploy" },
    "production",
  ],
  ["a wrong forge verb given arguments", "forge cf preview -- x", {}, { kind: "wrong-verb", verb: "preview" }, "production"],
  [
    "a forge deploy given arguments before a clean one",
    "forge cf deploy -- x && forge cf deploy",
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["--", "x"] },
    "production",
  ],
  ["a forge deploy whose stderr is redirected", "forge cf deploy --env production 2>&1", {}, { kind: "forge" }, "production"],
  [
    "a forge upload whose alias is a quoted GitHub expression",
    'npx forge cf upload --preview-alias "pr-${{ github.event.number }}"',
    {},
    { kind: "forge" },
    "preview",
  ],
  ["a forge upload whose alias is an expression holding `||`", "forge cf upload --preview-alias ${{ a || b }}", {}, { kind: "forge" }, "preview"],
  [
    "a forge preview whose quoted name holds `;` and a forge deploy",
    'forge cf preview --preview-name "a;forge cf deploy"',
    {},
    { kind: "forge" },
    "preview",
  ],
  [
    "a forge preview whose quoted name holds `|` and a forge deploy",
    "forge cf preview --preview-name 'a|forge cf deploy'",
    {},
    { kind: "forge" },
    "preview",
  ],
  ["a forge deploy given -- only in a comment", "echo ship # forge cf deploy -- x", {}, { kind: "no-forge" }, "production"],
  ["a wrangler deploy only in a comment", "echo ship # npx wrangler deploy", {}, { kind: "no-forge" }, "production"],
  ["a forge deploy then wrangler", "forge cf deploy && wrangler deploy", {}, { kind: "wrangler", segment: "wrangler deploy" }, "production"],
  [
    "a forge deploy whose --env meets a redirection instead of a value",
    "forge cf deploy --env 2>&1",
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["--env"] },
    "production",
  ],
  [
    "a forge deploy given a quoted positional before a redirection",
    'forge cf deploy "src/a b.ts" > deploy.log',
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["src/a b.ts"] },
    "production",
  ],
  [
    "a forge upload with a quoted expression alias, then wrangler flags after --",
    'npx forge cf upload --preview-alias "pr-${{ github.event.number }}" -- --name x',
    {},
    { kind: "wrong-arguments", verb: "upload", arguments: ["--", "--name", "x"] },
    "preview",
  ],
  [
    "a nested shell whose dry run sits beside a real upload",
    "sh -c 'wrangler deploy --dry-run; wrangler deploy'",
    {},
    { kind: "wrangler", segment: "sh -c 'wrangler deploy --dry-run; wrangler deploy'" },
    "production",
  ],
  ["a login shell's combined -lc", 'bash -lc "wrangler deploy"', {}, { kind: "wrangler", segment: 'bash -lc "wrangler deploy"' }, "production"],
  ["a quoted word after a non-shell's -c cluster", 'tar -xc "wrangler deploy"', {}, { kind: "no-forge" }, "production"],
  ["a forge deploy a nested shell runs, its output redirected", 'bash -c "forge cf deploy" > log', {}, { kind: "forge" }, "production"],
  ["a forge deploy a nested shell runs with its --env", 'bash -c "forge cf deploy --env x"', {}, { kind: "forge" }, "production"],
  [
    "a wrangler deploy after a backgrounded dry run",
    "npx wrangler deploy --dry-run & npx wrangler deploy",
    {},
    { kind: "wrangler", segment: "npx wrangler deploy" },
    "production",
  ],
  ["a forge deploy only echoed", 'echo "forge cf deploy"', {}, { kind: "no-forge" }, "production"],
  [
    "an echoed forge deploy before a forge preview",
    'echo "forge cf deploy" && forge cf preview',
    {},
    { kind: "wrong-verb", verb: "preview" },
    "production",
  ],
  ["forge cf apply --commit", "forge cf apply --commit", {}, { kind: "forge" }, "production"],
  ["forge cf apply --commit through a script", "bun run deploy", { deploy: "forge cf apply --commit" }, { kind: "forge" }, "production"],
  ["forge cf apply without --commit, which deploys nothing", "forge cf apply", {}, { kind: "no-forge" }, "production"],
  ["forge cf apply --json, which deploys nothing", "forge cf apply --json", {}, { kind: "no-forge" }, "production"],
  ["forge cf apply --commit", "forge cf apply --commit", {}, { kind: "wrong-verb", verb: "apply" }, "preview"],
  [
    "forge cf apply --commit --adopt",
    "forge cf apply --commit --adopt",
    {},
    { kind: "wrong-arguments", verb: "apply", arguments: ["--adopt"] },
    "production",
  ],
];

const WRANGLER_SHIP: PackageScripts = { ship: "wrangler deploy" };
const SHIPPED: DeployCommandVerdict = { kind: "wrangler", segment: "wrangler deploy", script: "ship" };

const reached: [string, PackageScripts, DeployCommandVerdict, DeployScope][] = [
  ['forge cf preview && sh -c "npm run ship"', WRANGLER_SHIP, SHIPPED, "preview"],
  ["forge cf preview; CI=1 npm run ship", WRANGLER_SHIP, SHIPPED, "preview"],
  ["forge cf deploy && npm --silent run ship", WRANGLER_SHIP, SHIPPED, "production"],
  ["forge cf deploy && (npm run ship)", WRANGLER_SHIP, SHIPPED, "production"],
  ['sh -c "forge cf preview; forge cf deploy"', {}, { kind: "wrong-verb", verb: "deploy" }, "preview"],
  ["forge cf deploy && env CI=1 npm run ship", WRANGLER_SHIP, SHIPPED, "production"],
  ["forge cf deploy && { npm run ship; }", WRANGLER_SHIP, SHIPPED, "production"],
  ["forge cf deploy && npm run --silent ship", WRANGLER_SHIP, SHIPPED, "production"],
  ["forge cf deploy && npm --prefix web run ship", WRANGLER_SHIP, SHIPPED, "production"],
  ["forge cf deploy && CI=1 yarn --silent ship", WRANGLER_SHIP, SHIPPED, "production"],
  ["forge cf deploy && ./node_modules/.bin/pnpm run ship", WRANGLER_SHIP, SHIPPED, "production"],
  ["echo $(npm run ship) && forge cf deploy", WRANGLER_SHIP, SHIPPED, "production"],
  ["echo `npm run ship` && forge cf deploy", WRANGLER_SHIP, SHIPPED, "production"],
  [
    'sh -c "forge cf deploy; forge cf deploy src/index.ts"',
    {},
    { kind: "wrong-arguments", verb: "deploy", arguments: ["src/index.ts"] },
    "production",
  ],
  ["(forge cf deploy --env staging)", {}, { kind: "forge" }, "production"],
  ["forge cf upload --preview-alias $(git rev-parse --short HEAD)", {}, { kind: "forge" }, "preview"],
  ["npm run --if-present --silent deploy", { deploy: "forge cf deploy" }, { kind: "forge" }, "production"],
  ["npm run --silent deploy", {}, { kind: "missing-script", script: "deploy" }, "production"],
  ["CI=1 bun install --frozen-lockfile && forge cf deploy", WRANGLER_SHIP, { kind: "forge" }, "production"],
];

describe("assessDeployCommand — every command a segment runs", () => {
  for (const [command, scripts, verdict, scope] of reached) {
    it(`reads \`${command}\` as ${verdict.kind} in the ${scope} scope`, () => {
      expect(assessDeployCommand(command, scripts, scope)).toEqual(verdict);
    });
  }
});

describe("assessDeployCommand", () => {
  for (const [name, command, scripts, verdict, scope] of cases) {
    it(`judges ${name} in the ${scope} scope`, () => {
      expect(assessDeployCommand(command, scripts, scope)).toEqual(verdict);
    });
  }
});

const scanned: { segment: string; verb: ForgeDeployVerb; expected: string[] }[] = [
  { segment: "forge cf deploy --env staging", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env=staging --check", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --", verb: "deploy", expected: [] },
  { segment: "forge cf upload --config c.jsonc --preview-alias pr", verb: "upload", expected: [] },
  { segment: "forge cf preview --preview-name pr-1 --secrets src/s.ts", verb: "preview", expected: [] },
  { segment: "npx forge cf deploy -- --env staging", verb: "deploy", expected: ["--", "--env", "staging"] },
  { segment: "forge cf deploy src/index.ts", verb: "deploy", expected: ["src/index.ts"] },
  { segment: "forge cf deploy --check src/index.ts", verb: "deploy", expected: ["src/index.ts"] },
  { segment: "forge cf deploy --name x", verb: "deploy", expected: ["--name", "x"] },
  { segment: "forge cf deploy --name=x", verb: "deploy", expected: ["--name=x"] },
  { segment: "forge cf deploy -e prod", verb: "deploy", expected: ["-e", "prod"] },
  { segment: "forge cf deploy -", verb: "deploy", expected: ["-"] },
  { segment: "forge cf deploy --env", verb: "deploy", expected: ["--env"] },
  { segment: "forge cf deploy --env --check", verb: "deploy", expected: ["--env"] },
  { segment: "forge cf deploy --preview-alias x", verb: "deploy", expected: ["--preview-alias", "x"] },
  { segment: "forge cf upload --preview-name x", verb: "upload", expected: ["--preview-name", "x"] },
  { segment: "forge cf preview --config c.jsonc", verb: "preview", expected: ["--config", "c.jsonc"] },
  { segment: "forge cf deploy -- x", verb: "deploy", expected: ["--", "x"] },
  { segment: "npx wrangler deploy --name x", verb: "deploy", expected: [] },
  { segment: "npx forge cf upload --preview-alias pr-${{ github.event.number }}", verb: "upload", expected: [] },
  { segment: 'npx forge cf upload --preview-alias "pr-${{ github.event.number }}"', verb: "upload", expected: [] },
  { segment: "npx forge cf deploy --env production 2>&1", verb: "deploy", expected: [] },
  { segment: "npx forge cf deploy --env production > deploy.log", verb: "deploy", expected: [] },
  { segment: "forge cf upload --preview-alias ${{ a || b }}", verb: "upload", expected: [] },
  { segment: 'forge cf deploy --env "a;b"', verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env 'a|b'", verb: "deploy", expected: [] },
  { segment: 'forge cf deploy --env "a #b"', verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x # -- y", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x &", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x&", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x >> deploy.log", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x < input", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x << EOF", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x &> deploy.log", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x &>> deploy.log", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x >& deploy.log", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x 2> errors.log", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x 1>> deploy.log", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x >deploy.log", verb: "deploy", expected: [] },
  { segment: "forge cf deploy --env x 2>/dev/null", verb: "deploy", expected: [] },
  { segment: "forge cf deploy x2>/dev/null", verb: "deploy", expected: ["x2"] },
  { segment: 'forge cf deploy --name "a #b"', verb: "deploy", expected: ["--name", "a #b"] },
  { segment: 'forge cf deploy --name "${{ x }}"', verb: "deploy", expected: ["--name", "${{ x }}"] },
  { segment: "forge cf deploy --name ${{ a || b }}", verb: "deploy", expected: ["--name", "${{ a || b }}"] },
  { segment: 'forge cf deploy -- "a b"', verb: "deploy", expected: ["--", "a b"] },
  { segment: 'forge cf deploy "--" x', verb: "deploy", expected: ["--", "x"] },
  { segment: 'forge cf deploy --env "${{ x }}" src/a.ts 2>&1', verb: "deploy", expected: ["src/a.ts"] },
  { segment: "forge cf deploy --env 2>&1", verb: "deploy", expected: ["--env"] },
  { segment: "forge cf deploy --env > deploy.log", verb: "deploy", expected: ["--env"] },
  { segment: "forge cf deploy --env &", verb: "deploy", expected: ["--env"] },
  { segment: "forge cf deploy --env # x", verb: "deploy", expected: ["--env"] },
  { segment: 'bash -c "forge cf deploy" > log', verb: "deploy", expected: [] },
  { segment: 'bash -c "forge cf deploy src/a.ts"', verb: "deploy", expected: ["src/a.ts"] },
  { segment: "forge cf deploy > log src", verb: "deploy", expected: ["src"] },
  { segment: "forge cf deploy > log -- --define X", verb: "deploy", expected: ["--", "--define", "X"] },
  { segment: "forge cf deploy 2>&1 src", verb: "deploy", expected: ["src"] },
  { segment: "forge cf deploy >&2", verb: "deploy", expected: [] },
  { segment: "forge cf deploy >&-", verb: "deploy", expected: [] },
  { segment: "forge cf deploy >deploy.log y", verb: "deploy", expected: ["y"] },
  { segment: 'echo "forge cf deploy -- x"', verb: "deploy", expected: [] },
];

describe("refusedForgeArguments", () => {
  for (const { segment, verb, expected } of scanned) {
    it(`refuses ${JSON.stringify(expected)} in \`${segment}\` as \`forge cf ${verb}\``, () => {
      expect(refusedForgeArguments(segment, verb)).toEqual(expected);
    });
  }
});

const segmented: { command: string; expected: string[] }[] = [
  { command: "a && b || c ; d | e\nf", expected: ["a ", " b ", " c ", " d ", " e", "f"] },
  { command: "forge cf upload --preview-alias ${{ a || b }}", expected: ["forge cf upload --preview-alias ${{ a || b }}"] },
  { command: 'a "x;y" && b', expected: ['a "x;y" ', " b"] },
  { command: "a 'x|y' | b", expected: ["a 'x|y' ", " b"] },
  { command: 'a "x && y\nz"', expected: ['a "x && y\nz"'] },
  { command: "a\\;b; c", expected: ["a\\;b", " c"] },
  { command: 'forge cf deploy --env "a #b"', expected: ['forge cf deploy --env "a #b"'] },
  { command: "a # b && c\nd", expected: ["a ", "d"] },
  { command: "a\n# forge cf deploy -- x\nb", expected: ["a", "", "b"] },
  { command: "a;# b\nc", expected: ["a", "", "c"] },
  { command: "a#b; c", expected: ["a#b", " c"] },
  { command: "a 'b ; c", expected: ["a 'b ; c"] },
  { command: "", expected: [""] },
  { command: "a & b", expected: ["a ", " b"] },
  { command: "a 2>&1 b", expected: ["a 2>&1 b"] },
  { command: "a &> b", expected: ["a &> b"] },
  { command: "a (b; c)", expected: ["a ", "b", " c", ""] },
  { command: "a $(b) `c`", expected: ["a $", "b", " ", "c", ""] },
  { command: "a \\(b '(c)' \"(d)\"", expected: ["a \\(b '(c)' \"(d)\""] },
  { command: "a >& b", expected: ["a >& b"] },
];

describe("shellSegments", () => {
  for (const { command, expected } of segmented) {
    it(`splits ${JSON.stringify(command)} into ${JSON.stringify(expected)}`, () => {
      expect(shellSegments(command)).toEqual(expected);
    });
  }
});

describe("listForgeVerbFlags", () => {
  it("lists each verb's own flags, the shared ones first", () => {
    expect([listForgeVerbFlags("deploy"), listForgeVerbFlags("upload"), listForgeVerbFlags("preview")]).toEqual([
      ["--env", "--check", "--secrets"],
      ["--env", "--check", "--secrets", "--config", "--preview-alias"],
      ["--env", "--check", "--secrets", "--preview-name"],
    ]);
  });

  it("lists forge cf apply's own flags, with no --env and none of sync's", () => {
    expect(listForgeVerbFlags("apply")).toEqual(["--config", "--secrets", "--site", "--commit", "--json"]);
  });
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
  { segment: 'forge cf deploy --env "a;wrangler deploy"', expected: false },
  { segment: 'echo "wrangler deploy"', expected: false },
  { segment: 'bash -c "wrangler deploy"', expected: true },
];

describe("runsWranglerUpload — the upload verbs", () => {
  for (const { segment, expected } of uploads) {
    it(`judges \`${segment}\` ${expected ? "an upload" : "not an upload"}`, () => {
      expect(runsWranglerUpload(segment)).toBe(expected);
    });
  }
});

const found: { segment: string; expected: ReturnType<typeof findForgeDeploy> }[] = [
  {
    segment: "CLOUDFLARE_ENV=x forge cf deploy --env y",
    expected: { verb: "deploy", command: ["CLOUDFLARE_ENV=x", "forge", "cf", "deploy", "--env", "y"], arguments: ["--env", "y"] },
  },
  {
    segment: "bunx @y-core/forge cf deploy --check",
    expected: { verb: "deploy", command: ["bunx", "@y-core/forge", "cf", "deploy", "--check"], arguments: ["--check"] },
  },
  {
    segment: 'bash -c "forge cf upload --preview-alias x" > log',
    expected: { verb: "upload", command: ["forge", "cf", "upload", "--preview-alias", "x"], arguments: ["--preview-alias", "x"] },
  },
  {
    segment: 'forge cf preview --preview-name "a b" 2>&1',
    expected: { verb: "preview", command: ["forge", "cf", "preview", "--preview-name", "a b"], arguments: ["--preview-name", "a b"] },
  },
  { segment: 'echo "forge cf deploy"', expected: undefined },
  { segment: "forge cf dev", expected: undefined },
  { segment: "npx wrangler deploy", expected: undefined },
];

describe("runsWranglerUpload — a dry run excuses only its own command", () => {
  const judged: [string, boolean][] = [
    ["wrangler deploy", true],
    ["wrangler deploy --dry-run", false],
    ["sh -c 'wrangler deploy --dry-run; wrangler deploy'", true],
    ["sh -c 'wrangler deploy --dry-run'", false],
    ['bash -lc "wrangler versions upload"', true],
    ["wrangler dev", false],
  ];
  for (const [segment, expected] of judged) {
    it(`answers ${expected} for \`${segment}\``, () => {
      expect(runsWranglerUpload(segment)).toBe(expected);
    });
  }
});

describe("setsDryRun", () => {
  const judged: [string, boolean][] = [
    ["wrangler deploy --dry-run --outdir dist", true],
    ["WRANGLER_BUILD_CONDITIONS=forge-dev forge cf deploy --dry-run=true", true],
    ["echo start; npx wrangler deploy --dry-run", true],
    ["wrangler deploy --dry-run=false", false],
    ["wrangler deploy --dry-run false", false],
    ["wrangler deploy --dry-run --no-dry-run", false],
    ["wrangler deploy --message 'skip --dry-run'", false],
    ["echo --dry-run && wrangler deploy", false],
  ];
  for (const [command, expected] of judged) {
    it(`answers ${expected} for \`${command}\``, () => {
      expect(setsDryRun(command)).toBe(expected);
    });
  }
});

describe("findForgeDeploy", () => {
  for (const { segment, expected } of found) {
    it(`finds ${expected === undefined ? "no forge deploy" : `\`forge cf ${expected.verb}\``} in \`${segment}\``, () => {
      expect(findForgeDeploy(segment)).toEqual(expected);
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
