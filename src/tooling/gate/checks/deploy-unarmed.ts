import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { DRY_RUN, findForgeDeploy, isWranglerUpload, listForgeVerbFlags, refusedForgeArguments, shellSegments } from "../../cf/deploy-command";
import { DEV_ONLY_BINDINGS, isArmedDirectory, isArmedFile } from "../../cf/dev/armed";
import { DEV_CONDITION, FORGE_DEV_DEFINE } from "../../cf/dev/conditions";
import { configHazards, environmentHazards, UNARMED_DETAIL } from "../../cf/dev/unarmed";
import type { DeployHazard, ForgeDeployRun, WranglerConfig } from "../../cf/types";
import { checkResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import type { DeployUnarmedCheckConfig } from "./types";
import { readWorkerConfig } from "./worker-config";

const ARMED_RULE = "forge-cf-armed-never-deployed";
const THROUGH_FORGE_RULE = "forge-cf-deploy-through-forge";
const ARGS_RULE = "forge-cf-wrangler-args-forge-owned";

/** A refusal under the rule no option relaxes. */
function refuse(message: string, at: Pick<Finding, "file" | "line">): Finding {
  return createFailure(message, { ...at, rule: ARMED_RULE, detail: [UNARMED_DETAIL] });
}

function toFinding(hazard: DeployHazard): Finding {
  return createFailure(hazard.message, {
    ...(hazard.file === undefined ? {} : { file: hazard.file }),
    ...(hazard.line === undefined ? {} : { line: hazard.line }),
    rule: hazard.rule,
    detail: [...hazard.detail],
  });
}

const WRANGLER_ACTION = /^\s*(?:-\s*)?uses:\s*["']?cloudflare\/wrangler-action\b/;
const COMMENT = /^\s*#/;
const ARMED_PATH = /(?:^|[^\w.-])\.forge\//;
const DEV_ARGUMENT = /\.dev\.tsx?(?![\w.])/;
const CONFIG_FLAG = /^(?:-c|--config)$/;
const GLUED_CONFIG = /^(?:-c|--config)=(.+)$/;
const FOLDED_BLOCK = /:\s*>[-+]?\d*\s*$/;

const BARE_DETAIL =
  "`forge cf deploy`, `forge cf upload` and `forge cf preview` refuse an armed bundle before wrangler uploads it; run them in its place";

const WORKFLOW_DETAIL =
  "deploy through Workers Builds, whose deploy command runs `forge cf deploy`; drop the step, since `forge cf deploy` uploads only as a Workers Builds command";

/** The strings that arm a deploy wherever a command sets them, since an exported variable outlives its own segment. */
const DEV_SETTINGS = [DEV_CONDITION, FORGE_DEV_DEFINE.name, ...DEV_ONLY_BINDINGS];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a path a deploy command names on its line is armed, skipping the root and what lies above it. */
function namesArmedPath(root: string, token: string): boolean {
  const path = resolve(root, token);
  if (!existsSync(path) || !relative(root, path) || relative(root, path).startsWith("..")) return false;
  return statSync(path).isDirectory() ? isArmedDirectory(root, path) : isArmedFile(root, path);
}

/** The segments of a command that upload with wrangler itself, a dry run aside. */
function wranglerDeploys(command: string): string[] {
  return shellSegments(command).filter((segment) => isWranglerUpload(segment) && !DRY_RUN.test(segment));
}

/** The forge deploy verbs a command runs, each with the segment that runs it. */
function forgeDeploys(command: string): { segment: string; run: ForgeDeployRun }[] {
  return shellSegments(command).flatMap((segment) => {
    const run = findForgeDeploy(segment);
    return run === undefined ? [] : [{ segment, run }];
  });
}

/** Each forge deploy verb on a command line given an argument it refuses. */
function wrongArguments(what: string, command: string, at: Pick<Finding, "file" | "line">): Finding[] {
  return forgeDeploys(command).flatMap(({ segment, run: { verb } }): Finding[] => {
    const refused = refusedForgeArguments(segment, verb);
    if (refused.length === 0) return [];
    const message = `${what} passes ${JSON.stringify(refused.join(" "))} to \`forge cf ${verb}\`, which refuses them before deploying anything`;
    return [
      createFailure(message, {
        ...at,
        rule: ARGS_RULE,
        detail: [`\`forge cf ${verb}\` takes only ${listForgeVerbFlags(verb).join(", ")}; drop the rest`],
      }),
    ];
  });
}

/** Whether a forge deploy on `command` is armed: a development setting anywhere outside a comment, or an armed path among its command's words. */
function armsDeploy(root: string, command: string): boolean {
  const deploys = forgeDeploys(command);
  if (deploys.length === 0) return false;
  const segments = shellSegments(command);
  if (DEV_SETTINGS.some((setting) => segments.some((segment) => segment.includes(setting)))) return true;
  return deploys.some(({ run }) =>
    run.command.some(
      (word) =>
        ARMED_PATH.test(word) ||
        DEV_ARGUMENT.test(word) ||
        word
          .split("=")
          .filter((part) => part !== "" && !part.startsWith("-"))
          .some((part) => namesArmedPath(root, part)),
    ),
  );
}

function namedConfigs(command: string): string[] {
  return forgeDeploys(command).flatMap(({ run }) =>
    run.arguments.flatMap((argument, at) => {
      const glued = GLUED_CONFIG.exec(argument)?.[1];
      if (glued !== undefined) return [glued];
      const next = run.arguments[at + 1];
      return CONFIG_FLAG.test(argument) && next !== undefined ? [next] : [];
    }),
  );
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

const YAML_KEY = /^\s*(?:-\s+)?[\w-]+:(?=\s|$)\s*(?:[|>][-+]?\d*(?=\s|$))?/;
const YAML_DOUBLE_QUOTED = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/;
const YAML_SINGLE_QUOTED = /^'((?:[^']|'')*)'\s*(?:#.*)?$/;
const YAML_ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t" };

/** The shell a workflow line hands a `run:` step: its YAML key and block indicator dropped, a quoted scalar unquoted. */
function shellOf(line: string): string {
  const value = line.replace(YAML_KEY, "").trim();
  const double = YAML_DOUBLE_QUOTED.exec(value)?.[1];
  if (double !== undefined) return double.replace(/\\(.)/g, (_, char: string) => YAML_ESCAPES[char] ?? char);
  const single = YAML_SINGLE_QUOTED.exec(value)?.[1];
  return single === undefined ? value : single.replaceAll("''", "'");
}

/** A workflow's lines as the commands they run, a `\` continuation or a folded `>` block joined onto the line that opens it. */
function commandUnits(text: string): { command: string; line: number }[] {
  const lines = text.split("\n");
  const units: { command: string; line: number }[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = at + 1;
    let command = lines[at] ?? "";
    if (FOLDED_BLOCK.test(command)) {
      const indent = indentOf(command);
      while (at + 1 < lines.length && (lines[at + 1] ?? "").trim() !== "" && indentOf(lines[at + 1] ?? "") > indent) {
        command = `${command} ${(lines[++at] ?? "").trim()}`;
      }
    } else {
      while (command.trimEnd().endsWith("\\") && at + 1 < lines.length) command = `${command.trimEnd().slice(0, -1)} ${(lines[++at] ?? "").trim()}`;
    }
    units.push({ command, line });
  }
  return units;
}

function readScripts(root: string): Record<string, unknown> {
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
    return isRecord(manifest) && isRecord(manifest.scripts) ? manifest.scripts : {};
  } catch {
    return {};
  }
}

function workflowFiles(root: string): string[] {
  const dir = join(root, ".github", "workflows");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name) => `.github/workflows/${name}`);
}

const deployMessage = (what: string): string => `${what} deploys with a development setting or an armed artifact`;
const bareMessage = (what: string): string => `${what} deploys with \`wrangler\` directly, around \`forge cf deploy\``;

function bare(message: string, at: Pick<Finding, "file" | "line">, detail: readonly string[] = [BARE_DETAIL, UNARMED_DETAIL]): Finding {
  return createFailure(message, { ...at, rule: THROUGH_FORGE_RULE, detail });
}

/** An exported `WRANGLER_BUILD_CONDITIONS` carrying `forge-dev`, which a later deploy step in the same workflow inherits. */
const exportsDevCondition = (command: string): boolean => command.includes("WRANGLER_BUILD_CONDITIONS") && command.includes(DEV_CONDITION);

function workflowFindings(root: string, file: string): { findings: Finding[]; configs: string[] } {
  const units = commandUnits(readFileSync(join(root, file), "utf-8")).filter(({ command }) => !COMMENT.test(command));
  const deploys = units.some(({ command }) => forgeDeploys(shellOf(command)).length > 0 || wranglerDeploys(shellOf(command)).length > 0);
  const findings = units.flatMap(({ command: raw, line }): Finding[] => {
    const command = shellOf(raw);
    if (wranglerDeploys(command).length > 0) return [bare(bareMessage("a workflow step"), { file, line }, [WORKFLOW_DETAIL, UNARMED_DETAIL])];
    if (WRANGLER_ACTION.test(raw)) {
      const message = "a workflow step runs `cloudflare/wrangler-action`, which deploys with `wrangler` directly";
      return [bare(message, { file, line }, [WORKFLOW_DETAIL, UNARMED_DETAIL])];
    }
    const uncommented = shellSegments(raw).join(" ");
    const arms = armsDeploy(root, command) || (deploys && exportsDevCondition(uncommented) && !DRY_RUN.test(uncommented));
    const armed = arms ? [refuse(deployMessage("a workflow step"), { file, line })] : [];
    return [...armed, ...wrongArguments("a workflow step", command, { file, line })];
  });
  return { findings, configs: units.flatMap(({ command }) => namedConfigs(shellOf(command))) };
}

/** Rule I: each `package.json` script and workflow line that deploys around forge, or through it armed, and the worker configs forge's deploy lines name. */
function deployLineFindings(root: string): { findings: Finding[]; configs: string[] } {
  const scripts = Object.entries(readScripts(root)).flatMap(([name, command]) => (typeof command === "string" ? [{ name, command }] : []));
  const findings = scripts.flatMap(({ name, command }): Finding[] => {
    if (wranglerDeploys(command).length > 0) return [bare(bareMessage(`script \`${name}\``), { file: "package.json" })];
    const armed = armsDeploy(root, command) ? [refuse(deployMessage(`script \`${name}\``), { file: "package.json" })] : [];
    return [...armed, ...wrongArguments(`script \`${name}\``, command, { file: "package.json" })];
  });
  const configs = scripts.flatMap(({ command }) => namedConfigs(command));
  for (const file of workflowFiles(root)) {
    const workflow = workflowFindings(root, file);
    findings.push(...workflow.findings);
    configs.push(...workflow.configs);
  }
  return { findings, configs };
}

function configFindings(root: string, file: string, config: WranglerConfig): Finding[] {
  return configHazards(root, file, config).map(toFinding);
}

/** The worker configs a deploy line names besides the judged one, kept to those that exist. */
function otherConfigs(root: string, judged: string | null, named: readonly string[]): string[] {
  const judgedPath = judged === null ? null : resolve(root, judged);
  const paths = new Map<string, string>();
  for (const file of named) {
    const path = resolve(root, file);
    if (path !== judgedPath && existsSync(path) && !paths.has(path)) paths.set(path, file);
  }
  return [...paths.values()];
}

/** Fails a deploy that would read an armed artifact or carry a development setting: from the shell, a deploy command line or the worker config. @public */
export function checkDeployUnarmed(config: DeployUnarmedCheckConfig): CheckResult {
  const { root } = config;
  const lines = deployLineFindings(root);
  const findings = [...environmentHazards(root, config.env ?? process.env).map(toFinding), ...lines.findings];

  const judged = config.workerConfig === null ? null : (config.workerConfig ?? "wrangler.jsonc");
  for (const file of otherConfigs(root, judged, lines.configs)) {
    const read = readWorkerConfig(root, file, "deploy-unarmed");
    findings.push(...("config" in read ? configFindings(root, file, read.config) : read.findings));
  }
  if (judged === null) return checkResult(findings, "nothing a deploy reads from its scripts or its shell is armed");

  const read = readWorkerConfig(root, judged, "deploy-unarmed");
  if (!("config" in read)) return checkResult([...findings, ...read.findings], read.summary);
  findings.push(...configFindings(root, judged, read.config));
  return checkResult(findings, `nothing a deploy reads from \`${judged}\`, its scripts or its shell is armed`);
}
