import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import process, { exit } from "node:process";

import type { SecretDefinitions } from "../../../config/types";
import { createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import { runUnchecked } from "../../cli/proc";
import type { CliContext, CommandBase, FlagDefs, SpawnSync } from "../../cli/types";
import { stylePlain } from "../../term/color";
import { isLocalEnvironment, localServeCommand, readDeployment } from "../config/environment";
import { SECRETS_MODULE_DEFAULT } from "../secrets/fixtures";
import { loadDeclaredSecrets, readRemoteSecretStatus, resolveSecretsTargets } from "../secrets/remote";
import { BUILD_DEPLOY_STEP, renderSecretStatus } from "../secrets/status";
import type { CfCredentialEnv, DeployHazard, ForgeDeployVerb, WranglerConfig } from "../types";
import { ARMED_MARKER, hasArmedBanner, isArmedInput, isTypesOnlyInput } from "./armed";
import { baseDirHazards, createBuiltBundle, prepareUpload, removeBuiltBundle, uploadHazards } from "./built-upload";
import { isDevModule } from "./conditions";
import { mergeEnvironment } from "./env-file";
import type { JudgedBuild, JudgedOutcome, JudgedRemoteDeps, JudgedRun } from "./types";
import { configHazards, envFileSelectorHazards, environmentHazards, hazard, locateWorkerConfig, UNARMED_DETAIL } from "./unarmed";

const ARMED_RULE = "forge-cf-armed-never-deployed";
const ARGS_RULE = "forge-cf-wrangler-args-forge-owned";
const BUILDS_RULE = "forge-cf-deploys-only-in-workers-builds";
const LOCAL_ENV_RULE = "forge-cf-local-env-never-remote";

/** Whether Workers Builds runs this process: it injects `WORKERS_CI=1` into every build, deploy and Preview command, and a laptop or another CI does not. @internal */
export function inWorkersBuilds(env: CfCredentialEnv): boolean {
  return env.WORKERS_CI === "1";
}

function localUploadHazard(word: string): DeployHazard {
  return {
    rule: BUILDS_RULE,
    message: `\`forge cf ${word}\` uploads only as a Workers Builds command (WORKERS_CI=1), and this process is not one`,
    detail: [
      `an app is deployed only by Workers Builds: ${BUILD_DEPLOY_STEP}`,
      `\`forge cf ${word} --check\` judges the bundle here and uploads nothing`,
    ],
  };
}

function wranglerFlag(name: string, value: string | undefined): string[] {
  return value ? [`--${name}=${value}`] : [];
}

function ciOverrideHazards(file: string, config: WranglerConfig, env: string | null, override: string | undefined): DeployHazard[] {
  if (!override) return [];
  const targets = resolveSecretsTargets(config, env);
  if (!targets.ok && targets.error === "local-environment") return [];
  const worker = targets.ok ? targets.data[0]?.scriptName : undefined;
  if (worker === override) return [];
  const message =
    worker === undefined
      ? `\`WRANGLER_CI_OVERRIDE_NAME\` names the Worker \`${override}\`, but the config declares no environment \`${env}\` to match it against`
      : `\`WRANGLER_CI_OVERRIDE_NAME\` names the Worker \`${override}\`, but the config deploys \`${worker}\`, and wrangler would upload to \`${override}\` in its place`;
  return [
    {
      file,
      rule: ARGS_RULE,
      message,
      detail: [
        "Workers Builds sets it to the Worker the build is connected to: rename the config's Worker or reconnect the build, so the Worker wrangler uploads is the one forge judged and checked",
      ],
    },
  ];
}

function localEnvironmentHazards(file: string, env: string | undefined): DeployHazard[] {
  if (!isLocalEnvironment(env)) return [];
  return [
    {
      file,
      rule: LOCAL_ENV_RULE,
      message: `\`env.${env}\` is the environment \`${localServeCommand(env)}\` serves, and nothing deploys it`,
      detail: ["deploy the top level or a deployed environment's --env"],
    },
  ];
}

interface Metafile {
  inputs?: Record<string, { imports?: readonly { path: string }[] }>;
  outputs: Record<string, { entryPoint?: string; inputs?: Record<string, { bytesInOutput?: number }> }>;
}

function readMetafile(metafile: string): Metafile | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(metafile, "utf-8"));
    const outputs = typeof parsed === "object" && parsed !== null ? (parsed as { outputs?: unknown }).outputs : undefined;
    return typeof outputs === "object" && outputs !== null ? (parsed as Metafile) : undefined;
  } catch {
    return undefined;
  }
}

const NAMESPACED_INPUT = /^[a-z][\w-]*:/i;
const MODULE_FILE = /\.(?:m?js|cjs)$/;

// The Worker wrangler substitutes when the config names no `main` and only assets.
const ASSETS_ONLY_ENTRY = "no-op-worker.js";

type BuiltEntry = { readonly kind: "script"; readonly file: string } | { readonly kind: "assets-only" } | { readonly kind: "unknown" };

function findBuiltEntry(meta: Metafile, main: string | undefined): BuiltEntry {
  const [path, output] = Object.entries(meta.outputs).find(([, { entryPoint }]) => entryPoint !== undefined) ?? [];
  if (path === undefined) return { kind: "unknown" };
  // An assets-only Worker has no code of the app's to upload, and naming a script would give it one.
  if (main === undefined && basename(output?.entryPoint ?? "") === ASSETS_ONLY_ENTRY) return { kind: "assets-only" };
  return { kind: "script", file: basename(path) };
}

function reachableFrom(meta: Metafile, starts: readonly string[], follows: (path: string) => boolean): Set<string> {
  const seen = new Set(starts);
  // A set visits what is added while it is walked.
  for (const module of seen) {
    for (const { path } of meta.inputs?.[module]?.imports ?? []) if (follows(path)) seen.add(path);
  }
  return seen;
}

function reexportHazards(meta: Metafile, bytes: ReadonlyMap<string, number>, show: (input: string) => string): DeployHazard[] {
  const ships = (module: string): boolean => (bytes.get(module) ?? 0) > 0;
  const entries = Object.values(meta.outputs).flatMap(({ entryPoint }) => entryPoint ?? []);
  const production = reachableFrom(meta, entries, (path) => !isDevModule(path));
  const silent = Object.keys(meta.inputs ?? {}).filter((input) => isDevModule(input) && !NAMESPACED_INPUT.test(input) && !ships(input));
  return silent.flatMap((input) => {
    const own = [...reachableFrom(meta, [input], () => true)].find((module) => ships(module) && !production.has(module));
    // A module esbuild lists nowhere was either dropped or re-exports what is used, and the metafile does not say which.
    const shared = bytes.has(input) ? [...reachableFrom(meta, [input], (path) => bytes.has(path))].find(ships) : undefined;
    const target = own ?? shared;
    if (target === undefined) return [];
    const advice = own === undefined ? ["remove its import if nothing uses it: the build metadata cannot tell"] : [];
    const detail = [`it leads to \`${show(target)}\`, which the bundle holds`, ...advice, UNARMED_DETAIL];
    return [hazard(`development module in the bundle — \`${show(input)}\``, detail)];
  });
}

function bundleHazards(root: string, projectRoot: string, outdir: string, meta: Metafile | undefined): DeployHazard[] {
  if (meta === undefined) {
    return [
      hazard(
        "wrangler wrote no build metadata, so it bundled nothing forge can read: an unbundled (`no_bundle`) deploy, which forge cf deploy refuses",
        ["forge judges the modules wrangler bundles, and a file uploaded unbundled is one it cannot see into", UNARMED_DETAIL],
      ),
    ];
  }
  const bytes = new Map<string, number>();
  for (const { inputs = {} } of Object.values(meta.outputs)) {
    for (const [input, { bytesInOutput = 0 }] of Object.entries(inputs)) {
      if (!NAMESPACED_INPUT.test(input)) bytes.set(input, (bytes.get(input) ?? 0) + bytesInOutput);
    }
  }
  const inputs = new Set([...bytes].filter(([, count]) => count > 0).map(([input]) => resolve(projectRoot, input)));
  const found = [...inputs].flatMap((abs) => {
    const rel = relative(root, abs);
    if (isDevModule(abs)) return [hazard(`development module in the bundle — \`${rel}\``)];
    if (isTypesOnlyInput(root, projectRoot, abs)) {
      return [
        hazard(`types-only assets module in the bundle — \`${rel}\``, [
          "its paths are unhashed and its viewBoxes empty: run `forge assets build --minify` before the deploy",
        ]),
      ];
    }
    return isArmedInput(root, projectRoot, abs) ? [hazard(`armed artifact in the bundle — \`${rel}\``)] : [];
  });
  found.push(...reexportHazards(meta, bytes, (input) => relative(root, resolve(projectRoot, input))));
  for (const path of readdirSync(outdir, { recursive: true }).sort()) {
    const file = join(outdir, path);
    if (basename(path) === ARMED_MARKER) found.push(hazard(`armed marker in the bundle — \`${path}\``));
    else if (MODULE_FILE.test(path) && statSync(file).isFile() && hasArmedBanner(readFileSync(file, "utf-8"))) {
      found.push(hazard(`armed banner in the bundle module \`${path}\``));
    }
  }
  return found;
}

interface JudgedVerb {
  name: string;
  verb: readonly string[];
  uploadsBuild: boolean;
  verbHazards?: (file: string, config: WranglerConfig, envName: string | undefined) => DeployHazard[];
}

function refuse(hazards: readonly DeployHazard[], word: string, stderr: (message: string) => void): never {
  for (const { file, line, message, detail } of hazards) {
    stderr(`${file === undefined ? "" : `${file}${line === undefined ? "" : `:${line}`}: `}${message}`);
    for (const reason of detail) stderr(`  ${reason}`);
  }
  const n = hazards.length;
  throw new CliError("invalid-args", `refused to ${word}: ${n} finding${n === 1 ? "" : "s"} above, so wrangler uploaded nothing`);
}

async function refuseUnreadySecrets(
  word: string,
  target: { definitions: SecretDefinitions | undefined; config: WranglerConfig; env: string | null },
  remote: JudgedRemoteDeps,
  stderr: (message: string) => void,
): Promise<void> {
  if (target.definitions === undefined) return;
  const report = await readRemoteSecretStatus({
    definitions: target.definitions,
    config: target.config,
    env: target.env,
    ...(remote.fetch === undefined ? {} : { fetch: remote.fetch }),
    credentials: remote.env ?? process.env,
  });
  if (report.remaining === 0) return;
  stderr(renderSecretStatus(report, { style: stylePlain }));
  const n = report.remaining;
  throw new CliError(
    "invalid-args",
    `refused to ${word}: ${n} secret row${n === 1 ? "" : "s"} above not ready, so wrangler built and uploaded nothing`,
  );
}

function runWrangler(root: string, argv: string[], spawn: SpawnSync | undefined): number {
  const outcome = runUnchecked("wrangler", argv, { cwd: root }, spawn);
  if (outcome.spawnError !== undefined) throw new CliError("external", `wrangler could not be started: ${outcome.spawnError}`);
  return outcome.code;
}

async function judgeVerb(verb: JudgedVerb, run: JudgedRun, ctx: CliContext | undefined, spawn: SpawnSync | undefined): Promise<JudgedOutcome> {
  const word = verb.name;
  const stderr = ctx?.io.stderr ?? ((message: string) => process.stderr.write(`${message}\n`));
  const stdout = ctx?.io.stdout ?? ((message: string) => process.stdout.write(`${message}\n`));

  const shared = [...wranglerFlag("env", run.env), ...wranglerFlag("config", run.config)];
  const located = locateWorkerConfig(run.root, run.config);
  const unconfigured = "message" in located;
  const definitions = unconfigured ? undefined : await loadDeclaredSecrets(resolve(run.root, located.file), run.secrets);
  const shell = run.remote.env ?? process.env;
  const wranglerEnv = mergeEnvironment(run.root, run.env, shell);
  // An empty `--env` is never passed on, and wrangler reads an empty CLOUDFLARE_ENV as the top level.
  const selected = run.env || wranglerEnv.CLOUDFLARE_ENV || undefined;
  const read = unconfigured ? undefined : readDeployment(located.config, selected ?? null);
  const deployment = read?.ok ? read.data.effective : {};
  const judgedStatically = [
    ...(run.check || inWorkersBuilds(shell) ? [] : [localUploadHazard(word)]),
    ...environmentHazards(run.root, shell),
    ...envFileSelectorHazards(run.root),
    ...(unconfigured ? [located] : configHazards(run.root, located.file, located.config)),
    ...(unconfigured ? [] : ciOverrideHazards(located.file, located.config, selected ?? null, wranglerEnv.WRANGLER_CI_OVERRIDE_NAME)),
    ...(unconfigured ? [] : localEnvironmentHazards(located.file, selected)),
    ...(unconfigured || !verb.uploadsBuild ? [] : baseDirHazards(located.file, deployment.base_dir)),
    ...(unconfigured ? [] : (verb.verbHazards?.(located.file, located.config, selected) ?? [])),
  ];
  if (judgedStatically.length > 0 || unconfigured) refuse(judgedStatically, word, stderr);
  if (run.judgesSecrets) await refuseUnreadySecrets(word, { definitions, config: located.config, env: selected ?? null }, run.remote, stderr);

  const projectRoot = dirname(resolve(run.root, located.file));
  const built = createBuiltBundle(projectRoot);
  let kept = false;
  try {
    const { outdir, metafile, form } = built;
    const code = runWrangler(run.root, ["deploy", "--dry-run", "--outdir", outdir, "--metafile", metafile, "--outfile", form, ...shared], spawn);
    if (code !== 0) return { kind: "unbuilt", code };
    const meta = readMetafile(metafile);
    const found = bundleHazards(run.root, projectRoot, outdir, meta);
    const entry = meta === undefined || !verb.uploadsBuild ? undefined : findBuiltEntry(meta, deployment.main);
    if (entry?.kind === "unknown") {
      found.push(hazard("wrangler's build metadata names no entry point, so forge cannot tell which file to upload", [UNARMED_DETAIL]));
    } else if (entry?.kind === "script") {
      prepareUpload(built, entry.file);
      const { rules, find_additional_modules: findAdditionalModules, upload_source_maps: uploadSourceMaps } = deployment;
      found.push(...uploadHazards(built, entry.file, { rules, findAdditionalModules, uploadSourceMaps }));
    }
    if (found.length > 0) refuse(found, word, stderr);
    stdout(`nothing armed in the bundle wrangler built from \`${located.file}\``);
    kept = true;
    const script = entry?.kind === "script" ? [join(outdir, entry.file), "--no-bundle"] : [];
    return { kind: "judged", build: { root: run.root, built, argv: [...verb.verb, ...script, ...shared, ...run.verbOnly] } };
  } finally {
    if (!kept) removeBuiltBundle(built);
  }
}

async function runJudged(verb: JudgedVerb, run: JudgedRun, ctx: CliContext | undefined, spawn: SpawnSync | undefined): Promise<number> {
  const judged = await judgeVerb(verb, run, ctx, spawn);
  if (judged.kind === "unbuilt") return judged.code;
  try {
    return run.check ? 0 : uploadJudgedBuild(judged.build, spawn);
  } finally {
    releaseJudgedBuild(judged.build);
  }
}

const DEPLOY_VERB: JudgedVerb = { name: "deploy", verb: ["deploy"], uploadsBuild: true };

/** Builds the Worker once and judges it, keeping the build for `uploadJudgedBuild`; the caller releases it. @internal */
export function judgeDeployVerb(run: JudgedRun, ctx: CliContext | undefined, spawn: SpawnSync | undefined): Promise<JudgedOutcome> {
  return judgeVerb(DEPLOY_VERB, run, ctx, spawn);
}

/** Uploads a judged build as it stands, returning wrangler's exit code. @internal */
export function uploadJudgedBuild(build: JudgedBuild, spawn: SpawnSync | undefined): number {
  return runWrangler(build.root, [...build.argv], spawn);
}

/** Removes a judged build's files, uploaded or not. @internal */
export function releaseJudgedBuild(build: JudgedBuild): void {
  removeBuiltBundle(build.built);
}

/** Runs `forge cf deploy`: builds the bundle once and judges it, then uploads that build unless the run only checks. @internal */
export function runDeployVerb(run: JudgedRun, ctx: CliContext | undefined, spawn: SpawnSync | undefined): Promise<number> {
  return runJudged(DEPLOY_VERB, run, ctx, spawn);
}

const JUDGE_FLAGS = {
  env: {
    type: "string" as const,
    description: "The wrangler environment, passed to wrangler as --env. Without it wrangler reads CLOUDFLARE_ENV, else the top level",
  },
  check: { type: "boolean" as const, description: "Judge the bundle wrangler would upload and exit, deploying nothing" },
  secrets: {
    type: "string" as const,
    description: `The module declaring the app's secrets, beside the wrangler config. Defaults to ${SECRETS_MODULE_DEFAULT}`,
  },
};

const UPLOAD_FLAGS = {
  ...JUDGE_FLAGS,
  config: {
    type: "string" as const,
    description: "The wrangler config to judge and upload, passed to wrangler as --config. Defaults to wrangler.json, else wrangler.jsonc",
  },
  "preview-alias": {
    type: "string" as const,
    description: "The alias for the uploaded version's preview URL, passed to wrangler as --preview-alias",
  },
};

const PREVIEW_FLAGS = {
  ...JUDGE_FLAGS,
  "preview-name": { type: "string" as const, description: "The preview's name, passed to wrangler preview as --name" },
};

const APPLY_FLAGS = {
  config: {
    type: "string" as const,
    description: "The wrangler config every step reads, passed to wrangler as --config. Defaults to wrangler.json, else wrangler.jsonc",
  },
  secrets: {
    type: "string" as const,
    description: `The module declaring the app's secrets, beside the wrangler config. Defaults to ${SECRETS_MODULE_DEFAULT}`,
  },
  site: {
    type: "string" as const,
    description:
      "The site config whose `zone` block the zone step reconciles. Defaults to config/site.config.ts, whose absence skips the step; a --site naming no file is refused",
  },
  commit: {
    type: "boolean" as const,
    description:
      "Run each step in order — secret status --remote --check, sync --commit, sync zone --commit, db migrate --target remote --yes, deploy — stopping at the first that fails, with the bundle built and judged before the migrate step and that build uploaded. Only as a Workers Builds command (WORKERS_CI=1), refused anywhere else before any step. Without it, print one combined plan and change nothing",
  },
  json: { type: "boolean" as const, description: "Print the plan as one JSON document instead of tables. Refused with --commit" },
};

/** Each forge deploy verb's own flags, the only arguments it takes. @internal */
export const DEPLOY_VERB_FLAGS = {
  deploy: JUDGE_FLAGS,
  upload: UPLOAD_FLAGS,
  preview: PREVIEW_FLAGS,
  apply: APPLY_FLAGS,
} as const satisfies Record<ForgeDeployVerb, FlagDefs>;

/** Builds `forge cf deploy`: `wrangler deploy`, run only after nothing armed is found in what it would upload and, where the app declares secrets, the deployed Worker holds every one. @internal */
export function createDeployCommand(spawn?: SpawnSync, cwd?: string, remote?: JudgedRemoteDeps): CommandBase {
  return createCommand({
    name: "deploy",
    description:
      "Run `wrangler deploy`, only as a Workers Builds command (WORKERS_CI=1), refusing anywhere else before any request or spawn; `--check` judges the bundle anywhere and uploads nothing. It first refuses anything armed: a development setting in the shell, a .env file or the wrangler config, then any development module, armed file or marker in the bundle a dry run builds first. Nothing permits one. The build it judged is the build it uploads, so it also refuses `base_dir`, and a module rule that misses the built file, which a glob such as `**/*.md` matches. When the app declares secrets, it first refuses while the deployed Worker lacks one, as `forge cf secret status --env X` reports, reading CLOUDFLARE_API_TOKEN, and the account from the config's account_id, CLOUDFLARE_ACCOUNT_ID or the token's one account, as wrangler does. It refuses a WRANGLER_CI_OVERRIDE_NAME naming a Worker other than the config's. It takes only its own flags and passes wrangler no other argument, as in `forge cf deploy --env production`",
    flags: JUDGE_FLAGS,
    args: { kind: "none" },
    run: async (_args, flags, ctx) => {
      const code = await runDeployVerb(
        {
          env: flags.env || undefined,
          config: undefined,
          check: flags.check,
          secrets: flags.secrets,
          judgesSecrets: true,
          verbOnly: [],
          root: cwd ?? process.cwd(),
          remote: remote ?? {},
        },
        ctx,
        spawn,
      );
      if (code !== 0) (ctx?.io.exit ?? exit)(code);
    },
  });
}

/** Builds `forge cf upload`: `wrangler versions upload`, under the same refusals as `forge cf deploy`, its secrets pre-check included. @internal */
export function createUploadCommand(spawn?: SpawnSync, cwd?: string, remote?: JudgedRemoteDeps): CommandBase {
  return createCommand({
    name: "upload",
    description:
      "Run `wrangler versions upload` only as a Workers Builds command, after the same refusals as `forge cf deploy`, its secrets pre-check included, so no version promoted to production later lacks a declared secret. Nothing permits an armed upload. It uploads the build it judged. It takes only its own flags, as in `forge cf upload --preview-alias pr-42`",
    flags: UPLOAD_FLAGS,
    args: { kind: "none" },
    run: async (_args, flags, ctx) => {
      const code = await runJudged(
        { name: "upload", verb: ["versions", "upload"], uploadsBuild: true },
        {
          env: flags.env || undefined,
          config: flags.config || undefined,
          check: flags.check,
          secrets: flags.secrets,
          judgesSecrets: true,
          verbOnly: wranglerFlag("preview-alias", flags["preview-alias"]),
          root: cwd ?? process.cwd(),
          remote: remote ?? {},
        },
        ctx,
        spawn,
      );
      if (code !== 0) (ctx?.io.exit ?? exit)(code);
    },
  });
}

function previewsBlockHazards(file: string, config: WranglerConfig, envName: string | undefined): DeployHazard[] {
  const read = readDeployment(config, envName || null);
  if (!read.ok) {
    return [
      {
        message: `\`${envName}\` is not an environment the wrangler config declares, so \`wrangler preview\` has no \`previews\` block forge can judge`,
        file,
        rule: ARMED_RULE,
        detail: [`declare \`env.${envName}\` with a \`previews\` block, or name an environment the config declares`, UNARMED_DETAIL],
      },
    ];
  }
  const environment = read.data.env === null ? undefined : config.env?.[read.data.env];
  if ((environment?.previews ?? config.previews) !== undefined) return [];
  const where = environment === undefined ? "" : ` in \`env.${envName}\` or at the top level`;
  return [
    {
      message: `no \`previews\` block${where}, so \`wrangler preview\` would build with the dashboard's Preview base config, which forge never judges`,
      file,
      rule: ARMED_RULE,
      detail: [
        `add a \`previews\` block${environment === undefined ? "" : ` to \`env.${envName}\``}, \`"previews": {}\` at the least, so the preview builds only with settings forge judges`,
        UNARMED_DETAIL,
      ],
    },
  ];
}

/** Builds `forge cf preview`: `wrangler preview`, under the armed and secrets refusals of `forge cf deploy`, but not those on uploading the judged build, because wrangler builds a preview again. @internal */
export function createPreviewCommand(spawn?: SpawnSync, cwd?: string, remote?: JudgedRemoteDeps): CommandBase {
  return createCommand({
    name: "preview",
    description:
      "Run `wrangler preview` only as a Workers Builds command, after the armed and secrets refusals of `forge cf deploy`, the `previews` block's `define` and `vars` included, and refuse a config with no `previews` block for the selected environment. Nothing permits an armed or unjudged preview. Wrangler builds the preview again to upload it, so a config that previews can still be one `forge cf deploy` refuses. It takes only its own flags, as in `forge cf preview --preview-name pr-42`",
    flags: PREVIEW_FLAGS,
    args: { kind: "none" },
    run: async (_args, flags, ctx) => {
      const code = await runJudged(
        { name: "preview", verb: ["preview"], uploadsBuild: false, verbHazards: previewsBlockHazards },
        {
          env: flags.env || undefined,
          config: undefined,
          check: flags.check,
          secrets: flags.secrets,
          judgesSecrets: true,
          verbOnly: wranglerFlag("name", flags["preview-name"]),
          root: cwd ?? process.cwd(),
          remote: remote ?? {},
        },
        ctx,
        spawn,
      );
      if (code !== 0) (ctx?.io.exit ?? exit)(code);
    },
  });
}
