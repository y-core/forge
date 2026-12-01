import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { DRY_RUN, FORGE_DEPLOY, SHELL_SEPARATOR, WRANGLER_UPLOAD } from "../../cf/deploy-command";
import { DEV_ONLY_BINDINGS, isArmedDirectory, isArmedFile } from "../../cf/dev/armed";
import { DEV_CONDITION, FORGE_DEV_DEFINE } from "../../cf/dev/conditions";
import { configHazards, environmentHazards, UNARMED_DETAIL } from "../../cf/dev/unarmed";
import type { DeployHazard, WranglerConfig } from "../../cf/types";
import { checkResult, fail } from "../finding";
import type { CheckResult, Finding } from "../types";
import type { DeployUnarmedCheckConfig } from "./types";
import { readWorkerConfig } from "./worker-config";

const ARMED_RULE = "forge-cf-armed-never-deployed";
const THROUGH_FORGE_RULE = "forge-cf-deploy-through-forge";

/** A refusal under the rule no option relaxes. */
function refuse(message: string, at: Pick<Finding, "file" | "line">): Finding {
  return fail(message, { ...at, rule: ARMED_RULE, detail: [UNARMED_DETAIL] });
}

function toFinding(hazard: DeployHazard): Finding {
  return fail(hazard.message, {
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
const CONFIG_ARGUMENT = /(?:^|\s)(?:-c|--config)(?:\s+|=)["']?([^\s"']+)/g;
const FOLDED_BLOCK = /:\s*>[-+]?\d*\s*$/;

const BARE_DETAIL =
  "`forge cf deploy`, `forge cf upload` and `forge cf preview` refuse an armed bundle before wrangler uploads it; run them in its place, with wrangler's own flags after `--`";

/** The strings that arm a deploy wherever a command sets them, since an exported variable outlives its own segment. */
const DEV_SETTINGS = [DEV_CONDITION, FORGE_DEV_DEFINE.name, ...DEV_ONLY_BINDINGS];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a path a deploy command names on its line is armed, skipping the root and what lies above it. */
function namesArmedPath(root: string, token: string): boolean {
  const path = resolve(root, token.replace(/^["']|["']$/g, ""));
  if (!existsSync(path) || !relative(root, path) || relative(root, path).startsWith("..")) return false;
  return statSync(path).isDirectory() ? isArmedDirectory(root, path) : isArmedFile(root, path);
}

/** The segments of a command that upload with wrangler itself, a dry run aside. */
function wranglerDeploys(command: string): string[] {
  return command.split(SHELL_SEPARATOR).filter((segment) => WRANGLER_UPLOAD.test(segment) && !DRY_RUN.test(segment));
}

function forgeDeploys(command: string): string[] {
  return command.split(SHELL_SEPARATOR).filter((segment) => FORGE_DEPLOY.test(segment));
}

function armsDeploy(root: string, command: string): boolean {
  const deploys = forgeDeploys(command);
  if (deploys.length === 0) return false;
  if (DEV_SETTINGS.some((setting) => command.includes(setting))) return true;
  return deploys.some(
    (segment) =>
      ARMED_PATH.test(segment) ||
      DEV_ARGUMENT.test(segment) ||
      segment
        .split(/[\s=]+/)
        .filter((token) => token !== "" && !token.startsWith("-"))
        .some((token) => namesArmedPath(root, token)),
  );
}

function namedConfigs(command: string): string[] {
  return forgeDeploys(command).flatMap((segment) => [...segment.matchAll(CONFIG_ARGUMENT)].flatMap((match) => match[1] ?? []));
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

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
  return fail(message, { ...at, rule: THROUGH_FORGE_RULE, detail });
}

/** An exported `WRANGLER_BUILD_CONDITIONS` carrying `forge-dev`, which a later deploy step in the same workflow inherits. */
const exportsDevCondition = (command: string): boolean => command.includes("WRANGLER_BUILD_CONDITIONS") && command.includes(DEV_CONDITION);

function workflowFindings(root: string, file: string): { findings: Finding[]; configs: string[] } {
  const units = commandUnits(readFileSync(join(root, file), "utf-8")).filter(({ command }) => !COMMENT.test(command));
  const deploys = units.some(({ command }) => forgeDeploys(command).length > 0 || wranglerDeploys(command).length > 0);
  const findings = units.flatMap(({ command, line }): Finding[] => {
    if (wranglerDeploys(command).length > 0) return [bare(bareMessage("a workflow step"), { file, line })];
    if (WRANGLER_ACTION.test(command)) {
      const message = "a workflow step runs `cloudflare/wrangler-action`, which deploys with `wrangler` directly";
      return [bare(message, { file, line }, ["run `forge cf deploy` in a `run:` step instead", UNARMED_DETAIL])];
    }
    const arms = armsDeploy(root, command) || (deploys && exportsDevCondition(command) && !DRY_RUN.test(command));
    return arms ? [refuse(deployMessage("a workflow step"), { file, line })] : [];
  });
  return { findings, configs: units.flatMap(({ command }) => namedConfigs(command)) };
}

/** Rule I: each `package.json` script and workflow line that deploys around forge, or through it armed, and the worker configs forge's deploy lines name. */
function deployLineFindings(root: string): { findings: Finding[]; configs: string[] } {
  const scripts = Object.entries(readScripts(root)).flatMap(([name, command]) => (typeof command === "string" ? [{ name, command }] : []));
  const findings = scripts.flatMap(({ name, command }): Finding[] => {
    if (wranglerDeploys(command).length > 0) return [bare(bareMessage(`script \`${name}\``), { file: "package.json" })];
    return armsDeploy(root, command) ? [refuse(deployMessage(`script \`${name}\``), { file: "package.json" })] : [];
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
  const findings = [...environmentHazards(root, config.env ?? process.env, []).map(toFinding), ...lines.findings];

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
