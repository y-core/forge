import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import process, { exit } from "node:process";

import { createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import { runUnchecked } from "../../cli/proc";
import type { CliContext, CommandBase, SpawnSync } from "../../cli/types";
import { PLAIN } from "../../term/color";
import { loadWranglerConfig } from "../config/parse";
import { loadRemoteSecretStatus } from "../secrets/remote";
import { renderSecretStatus } from "../secrets/status";
import type { CfCredentialEnv } from "../types";
import type { DeployHazard, WranglerConfig } from "../types";
import { ARMED_MARKER, DEV_ONLY_BINDINGS, hasArmedBanner, isArmedDirectory, isArmedFile } from "./armed";
import { FORGE_DEV_DEFINE, isDevModule } from "./conditions";
import type { WranglerDeployArgs } from "./types";
import { configHazards, environmentHazards, UNARMED_DETAIL } from "./unarmed";

const ARMED_RULE = "forge-cf-armed-never-deployed";

const ARRAY_FLAGS = new Set([
  "define",
  "alias",
  "var",
  "env-file",
  "compatibility-flags",
  "compatibility-flag",
  "site-include",
  "site-exclude",
  "triggers",
  "schedule",
  "schedules",
  "routes",
  "route",
  "domains",
  "domain",
]);

const STRING_FLAGS = new Set([
  "config",
  "env",
  "assets",
  "site",
  "script",
  "secrets-file",
  "cwd",
  "outdir",
  "outfile",
  "metafile",
  "preview-alias",
  "name",
  "tag",
  "message",
  "compatibility-date",
  "jsx-factory",
  "jsx-fragment",
  "tsconfig",
  "dispatch-namespace",
  "old-asset-ttl",
  "containers-rollout",
]);

const OWNED_FLAGS = new Set(["dry-run", "outdir", "outfile", "metafile", "cwd", "no-bundle"]);
const SHORT_FLAGS: Readonly<Record<string, string>> = { c: "config", e: "env" };
const FLAG = /^(--?)([^=]+)(?:=([\s\S]*))?$/;

const kebab = (name: string): string => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The values one flag takes: yargs' greedy arrays, a string's one value, or a boolean's optional `true`/`false`. */
function flagValues(name: string, inline: string | undefined, rest: readonly string[]): { values: string[]; taken: number } {
  const free = (token: string | undefined): token is string => token !== undefined && !token.startsWith("-");
  if (ARRAY_FLAGS.has(name)) {
    const following: string[] = [];
    while (free(rest[following.length])) following.push(rest[following.length] as string);
    return { values: [...(inline === undefined ? [] : [inline]), ...following], taken: following.length };
  }
  if (inline !== undefined) return { values: [inline], taken: 0 };
  const next = rest[0];
  if (STRING_FLAGS.has(name)) return free(next) ? { values: [next], taken: 1 } : { values: [], taken: 0 };
  return next === "true" || next === "false" ? { values: [next], taken: 1 } : { values: [], taken: 0 };
}

/** Reads the flags forge cf deploy judges out of wrangler's arguments, stopping at a literal `--`. @internal */
export function parseDeployArgs(args: readonly string[]): WranglerDeployArgs {
  const parsed: WranglerDeployArgs = {
    config: undefined,
    configs: [],
    env: undefined,
    defines: [],
    aliases: [],
    vars: [],
    assets: [],
    sites: [],
    secretsFiles: [],
    envFiles: [],
    owned: [],
  };
  const lists: Readonly<Record<string, string[]>> = {
    config: parsed.configs,
    define: parsed.defines,
    alias: parsed.aliases,
    var: parsed.vars,
    assets: parsed.assets,
    site: parsed.sites,
    "secrets-file": parsed.secretsFiles,
    "env-file": parsed.envFiles,
  };
  for (let at = 0; at < args.length; at++) {
    const token = args[at] ?? "";
    if (token === "--") break;
    const match = FLAG.exec(token);
    if (match === null || token === "-") continue;
    const [, dashes = "", raw = "", inline] = match;
    const name = dashes === "-" ? (SHORT_FLAGS[raw] ?? raw) : kebab(raw);
    const { values, taken } = flagValues(name, inline, args.slice(at + 1));
    at += taken;
    const typed = `${dashes}${raw}`;
    if (OWNED_FLAGS.has(name)) parsed.owned.push({ name, typed });
    if (name === "bundle" && values.at(-1) === "false") parsed.owned.push({ name, typed: inline === undefined ? `${typed} false` : token });
    if (name === "config" && values.length > 0) parsed.config = values.at(-1);
    if (name === "env" && values.length > 0) parsed.env = values.at(-1);
    lists[name]?.push(...values);
  }
  return parsed;
}

/** `args` without the named flags: each valued one with its value, each boolean one in any `--no-` or explicit `true`/`false` form. */
function withoutFlags(args: readonly string[], valued: readonly string[], booleans: readonly string[]): string[] {
  const kept: string[] = [];
  for (let at = 0; at < args.length; at++) {
    const token = args[at] ?? "";
    const [, raw, inline] = /^--([^=]+)(=.*)?$/.exec(token) ?? [];
    const name = raw === undefined ? undefined : kebab(raw);
    if (name !== undefined && valued.includes(name)) {
      if (inline === undefined) at++;
    } else if (name !== undefined && booleans.includes(name.replace(/^no-/, ""))) {
      if (inline === undefined && (args[at + 1] === "true" || args[at + 1] === "false")) at++;
    } else kept.push(token);
  }
  return kept;
}

/** `args` without `--preview-alias`, which `wrangler deploy --dry-run` does not take. @internal */
export function withoutPreviewAlias(args: readonly string[]): string[] {
  return withoutFlags(args, ["preview-alias"], []);
}

/** `args` without the flags `wrangler preview` takes and `wrangler deploy --dry-run` does not, or reads otherwise: `--name` names the preview, not the Worker. @internal */
export function withoutPreviewFlags(args: readonly string[]): string[] {
  return withoutFlags(args, ["name", "worker-name"], ["json", "ignore-base-config"]);
}

const hazard = (message: string, detail: readonly string[] = [UNARMED_DETAIL]): DeployHazard => ({ message, detail, rule: ARMED_RULE });

/** The binding names a `--secrets-file` uploads: a JSON object's keys, or a dotenv file's names; none for an unreadable file. */
function secretNames(file: string): string[] {
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch {
    return [];
  }
  try {
    const json: unknown = JSON.parse(text);
    if (typeof json === "object" && json !== null && !Array.isArray(json)) return Object.keys(json);
  } catch {
    // Not JSON: read it as a dotenv file.
  }
  return [...text.matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].flatMap((match) => match[1] ?? []);
}

function ownedHazard({ name, typed }: { name: string; typed: string }): DeployHazard {
  if (name === "cwd")
    return hazard(`\`${typed}\` moves wrangler away from the directory forge judges`, ["run forge cf deploy from the Worker's directory"]);
  if (name === "no-bundle" || name === "bundle") {
    return hazard(`\`${typed}\` uploads a file wrangler never bundles, so forge cannot see what it holds`);
  }
  return hazard(`\`${typed}\` is forge cf deploy's own: it builds the bundle it judges with it`, [
    "for a build alone run `wrangler deploy --dry-run`",
  ]);
}

const beforeColon = (value: string): string => value.split(":")[0]?.trim() ?? "";

/** Every development setting or armed path wrangler's own arguments carry. @internal */
export function argumentHazards(root: string, parsed: WranglerDeployArgs): DeployHazard[] {
  const armedDirectories = [...parsed.assets.map((dir) => ({ flag: "assets", dir })), ...parsed.sites.map((dir) => ({ flag: "site", dir }))].filter(
    ({ dir }) => isArmedDirectory(root, resolve(root, dir)),
  );
  return [
    ...parsed.owned.map(ownedHazard),
    ...parsed.defines
      .filter((define) => beforeColon(define) === FORGE_DEV_DEFINE.name)
      .map(() => hazard(`\`--define\` sets \`${FORGE_DEV_DEFINE.name}\`, which arms every development module`)),
    ...parsed.aliases
      .filter((alias) => alias.includes(":") && isDevModule(alias.slice(alias.indexOf(":") + 1)))
      .map((alias) => hazard(`\`--alias ${alias}\` substitutes a development module`)),
    ...parsed.vars
      .map(beforeColon)
      .filter((name) => DEV_ONLY_BINDINGS.includes(name))
      .map((name) => hazard(`\`--var ${name}\` deploys the development-only binding \`${name}\``)),
    ...armedDirectories.map(({ flag, dir }) => hazard(`\`--${flag} ${dir}\` uploads an armed artifact`)),
    ...parsed.secretsFiles.flatMap((file) =>
      secretNames(resolve(root, file))
        .filter((key) => DEV_ONLY_BINDINGS.includes(key))
        .map((key) => hazard(`\`--secrets-file ${file}\` uploads the development-only binding \`${key}\``)),
    ),
  ];
}

const CONFIG_NAMES = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"] as const;

/** The worker config wrangler deploys from `root`, or why forge cannot judge it. @internal */
export function locateWorkerConfig(root: string, named: string | undefined): { file: string; config: WranglerConfig } | DeployHazard {
  if (existsSync(join(root, ".wrangler", "deploy", "config.json"))) {
    return hazard("`.wrangler/deploy/config.json` redirects wrangler to a config a build tool generated, which forge cf deploy does not judge", [
      "delete it, or deploy the Worker's own config",
    ]);
  }
  const file = named ?? CONFIG_NAMES.find((name) => existsSync(join(root, name)));
  if (file === undefined) {
    return hazard("no `wrangler.json`, `wrangler.jsonc` or `wrangler.toml` here, so there is no deploy config to judge", [
      "run forge cf deploy from the Worker's directory, or name the config with `-- -c <path>`",
    ]);
  }
  if (!existsSync(resolve(root, file))) return hazard(`\`${file}\` not found`, []);
  if (file.endsWith(".toml")) {
    return hazard(`\`${file}\` is a TOML config, which forge does not read`, ["convert it to `wrangler.jsonc`, which every forge command reads"]);
  }
  try {
    return { file, config: loadWranglerConfig(resolve(root, file)).config };
  } catch (error) {
    return hazard(`\`${file}\` is not parseable: ${error instanceof Error ? error.message : String(error)}`, []);
  }
}

interface Metafile {
  outputs: Record<string, { inputs?: Record<string, { bytesInOutput?: number }> }>;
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

/** Every development module, armed file, marker or banner in the bundle a dry run wrote to `outdir`, read through its metafile. @internal */
export function bundleHazards(root: string, projectRoot: string, outdir: string, metafile: string): DeployHazard[] {
  const meta = readMetafile(metafile);
  if (meta === undefined) {
    return [
      hazard(
        "wrangler wrote no build metadata, so it bundled nothing forge can read: an unbundled (`no_bundle`) deploy, which forge cf deploy refuses",
        ["forge judges the modules wrangler bundles, and a file uploaded unbundled is one it cannot see into", UNARMED_DETAIL],
      ),
    ];
  }
  const inputs = new Set(
    Object.values(meta.outputs).flatMap((output) =>
      Object.entries(output.inputs ?? {})
        .filter(([input, { bytesInOutput }]) => (bytesInOutput ?? 0) > 0 && !NAMESPACED_INPUT.test(input))
        .map(([input]) => resolve(projectRoot, input)),
    ),
  );
  const found = [...inputs].flatMap((abs) => {
    const rel = relative(root, abs);
    if (isDevModule(abs)) return [hazard(`development module in the bundle — \`${rel}\``)];
    return isArmedFile(root, abs) ? [hazard(`armed artifact in the bundle — \`${rel}\``)] : [];
  });
  for (const path of readdirSync(outdir, { recursive: true }).sort()) {
    const file = join(outdir, path);
    if (basename(path) === ARMED_MARKER) found.push(hazard(`armed marker in the bundle — \`${path}\``));
    else if (MODULE_FILE.test(path) && statSync(file).isFile() && hasArmedBanner(readFileSync(file, "utf-8"))) {
      found.push(hazard(`armed banner in the bundle module \`${path}\``));
    }
  }
  return found;
}

/** One wrangler verb forge runs only after judging what it would upload. */
interface JudgedVerb {
  name: string;
  verb: readonly string[];
  description: string;
  /** `args` as the judging `wrangler deploy --dry-run` takes them. */
  forDryRun: (args: readonly string[]) => string[];
  /** What this verb alone refuses in the config, for the environment wrangler selects. */
  verbHazards?: (file: string, config: WranglerConfig, envName: string | undefined) => DeployHazard[];
}

/** How a judged verb reaches Cloudflare for its secrets pre-check, each defaulting to the process's own. */
interface RemoteDeps {
  fetch?: typeof globalThis.fetch;
  env?: CfCredentialEnv;
}

interface Judged extends JudgedVerb {
  args: readonly string[];
  check: boolean;
  root: string;
  remote: RemoteDeps;
}

function refuse(hazards: readonly DeployHazard[], word: string, stderr: (message: string) => void): never {
  for (const { file, line, message, detail } of hazards) {
    stderr(`${file === undefined ? "" : `${file}${line === undefined ? "" : `:${line}`}: `}${message}`);
    for (const reason of detail) stderr(`  ${reason}`);
  }
  const n = hazards.length;
  throw new CliError("invalid-args", `refused to ${word}: ${n} finding${n === 1 ? "" : "s"} above, so wrangler uploaded nothing`);
}

/** Refuses while the deployed Worker wrangler selects lacks a declared secret, printing what `forge cf secret status` would; nothing when no declaration exists. */
async function refuseUnreadySecrets(
  word: string,
  root: string,
  located: { file: string; config: WranglerConfig },
  env: string | null,
  remote: RemoteDeps,
  stderr: (message: string) => void,
): Promise<void> {
  const report = await loadRemoteSecretStatus({
    configPath: resolve(root, located.file),
    config: located.config,
    env,
    ...(remote.fetch === undefined ? {} : { fetch: remote.fetch }),
    credentials: remote.env ?? process.env,
  });
  if (report === undefined || report.remaining === 0) return;
  stderr(renderSecretStatus(report, { style: PLAIN }));
  const n = report.remaining;
  throw new CliError(
    "invalid-args",
    `refused to ${word}: ${n} secret row${n === 1 ? "" : "s"} above not ready, so wrangler built and uploaded nothing`,
  );
}

/** Judges the arguments, the environment and the config, then the bundle a dry run builds, and only then runs wrangler's own verb. */
async function runJudged(
  { name: word, verb, forDryRun, verbHazards, args, check, root, remote }: Judged,
  ctx: CliContext | undefined,
  spawn: SpawnSync | undefined,
): Promise<void> {
  const quit: (code: number) => never = ctx?.io.exit ?? exit;
  const stderr = ctx?.io.stderr ?? ((message: string) => process.stderr.write(`${message}\n`));
  const stdout = ctx?.io.stdout ?? ((message: string) => process.stdout.write(`${message}\n`));
  const wrangler = (argv: string[]): number => {
    const outcome = runUnchecked("wrangler", argv, { cwd: root }, spawn);
    if (outcome.spawnError !== undefined) throw new CliError("external", `wrangler could not be started: ${outcome.spawnError}`);
    return outcome.code;
  };

  const parsed = parseDeployArgs(args);
  const located = locateWorkerConfig(root, parsed.config);
  const unconfigured = "message" in located;
  const judgedStatically = [
    ...argumentHazards(root, parsed),
    ...environmentHazards(root, process.env, parsed.envFiles),
    ...(unconfigured ? [located] : configHazards(root, located.file, located.config)),
    ...(unconfigured ? [] : (verbHazards?.(located.file, located.config, parsed.env ?? process.env.CLOUDFLARE_ENV) ?? [])),
  ];
  if (judgedStatically.length > 0 || unconfigured) refuse(judgedStatically, word, stderr);
  await refuseUnreadySecrets(word, root, located, parsed.env ?? (remote.env ?? process.env).CLOUDFLARE_ENV ?? null, remote, stderr);

  const tmp = mkdtempSync(join(tmpdir(), "forge-cf-deploy-"));
  let found: DeployHazard[] = [];
  let dryRunCode = 0;
  try {
    const metafile = join(tmp, "bundle-meta.json");
    dryRunCode = wrangler(["deploy", "--dry-run", "--outdir", tmp, "--metafile", metafile, ...forDryRun(args)]);
    if (dryRunCode === 0) found = bundleHazards(root, dirname(resolve(root, located.file)), tmp, metafile);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  if (dryRunCode !== 0) quit(dryRunCode);
  if (found.length > 0) refuse(found, word, stderr);

  stdout(`nothing armed in the bundle wrangler built from \`${located.file}\``);
  if (check) return;
  const code = wrangler([...verb, ...args]);
  if (code !== 0) quit(code);
}

const JUDGE_FLAGS = { check: { type: "boolean" as const, description: "Judge the bundle wrangler would upload and exit, deploying nothing" } };

function createJudgedCommand(judged: JudgedVerb, spawn: SpawnSync | undefined, cwd: string | undefined, remote: RemoteDeps = {}): CommandBase {
  return createCommand({
    name: judged.name,
    description: judged.description,
    flags: JUDGE_FLAGS,
    args: { kind: "min", min: 0 },
    run: (args, flags, ctx) => runJudged({ ...judged, args, check: flags.check, root: cwd ?? process.cwd(), remote }, ctx, spawn),
  });
}

/** Builds `forge cf deploy`: `wrangler deploy`, run only after nothing armed is found in what it would upload and, where the app declares secrets, the deployed Worker holds every one. @public */
export function createDeployCommand(
  spawn?: SpawnSync,
  cwd?: string,
  remote?: { fetch?: typeof globalThis.fetch; env?: CfCredentialEnv },
): CommandBase {
  const description =
    "Run `wrangler deploy` after refusing anything armed: a development setting in the shell, a .env file, an argument or the wrangler config, then any development module, armed file or marker in the bundle a dry run builds first. Nothing permits one. When the app declares secrets, it first refuses while the deployed Worker lacks one, as `forge cf secret status --env X` reports, reading CLOUDFLARE_API_TOKEN, and the account from the config's account_id, CLOUDFLARE_ACCOUNT_ID or the token's one account, as wrangler does. Pass wrangler's own flags after --, as in `forge cf deploy -- -e production`";
  return createJudgedCommand({ name: "deploy", verb: ["deploy"], description, forDryRun: (args) => [...args] }, spawn, cwd, remote);
}

/** Builds `forge cf upload`: `wrangler versions upload`, under the same refusals as `forge cf deploy`, its secrets pre-check included. @public */
export function createUploadCommand(
  spawn?: SpawnSync,
  cwd?: string,
  remote?: { fetch?: typeof globalThis.fetch; env?: CfCredentialEnv },
): CommandBase {
  const description =
    "Run `wrangler versions upload` after the same refusals as `forge cf deploy`, its secrets pre-check included, so no version a later `wrangler versions deploy` promotes lacks a declared secret. Nothing permits an armed upload. Pass wrangler's own flags after --, as in `forge cf upload -- --preview-alias pr-42`";
  return createJudgedCommand({ name: "upload", verb: ["versions", "upload"], description, forDryRun: withoutPreviewAlias }, spawn, cwd, remote);
}

/** A missing `previews` block for the environment wrangler selects, its own or the top level's it inherits, as `wrangler preview` resolves it. */
function previewsBlockHazards(file: string, config: WranglerConfig, envName: string | undefined): DeployHazard[] {
  const environment = envName ? config.env?.[envName] : undefined;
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

/** Builds `forge cf preview`: `wrangler preview`, under the same refusals as `forge cf deploy`, its secrets pre-check included. @public */
export function createPreviewCommand(
  spawn?: SpawnSync,
  cwd?: string,
  remote?: { fetch?: typeof globalThis.fetch; env?: CfCredentialEnv },
): CommandBase {
  const description =
    "Run `wrangler preview` after the same refusals as `forge cf deploy`, its secrets pre-check and the `previews` block's `define` and `vars` included, and refuse a config with no `previews` block for the selected environment. Nothing permits an armed or unjudged preview. Pass wrangler's own flags after --, as in `forge cf preview -- --name pr-42`";
  return createJudgedCommand(
    { name: "preview", verb: ["preview"], description, forDryRun: withoutPreviewFlags, verbHazards: previewsBlockHazards },
    spawn,
    cwd,
    remote,
  );
}
