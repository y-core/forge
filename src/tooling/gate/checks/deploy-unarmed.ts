import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { findForgeDeploy, listForgeVerbFlags, refusedForgeArguments, runsWranglerUpload, setsDryRun, shellSegments } from "../../cf/deploy-command";
import { DEV_ONLY_BINDINGS, isArmedDirectory, isArmedFile } from "../../cf/dev/armed";
import { DEV_CONDITION, FORGE_DEV_DEFINE } from "../../cf/dev/conditions";
import { configHazards, environmentHazards, UNARMED_DETAIL } from "../../cf/dev/unarmed";
import type { DeployHazard, ForgeDeployRun, WranglerConfig } from "../../cf/types";
import { createCheckResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { collectFiles, listFiles } from "./source-scan";
import type { DeployUnarmedCheckOptions, ShellLine } from "./types";
import { readWorkerConfig } from "./worker-config";
import { parseWorkflowLines, readShellLines } from "./workflow-parse";

const ARMED_RULE = "forge-cf-armed-never-deployed";
const THROUGH_FORGE_RULE = "forge-cf-deploy-through-forge";
const ARGS_RULE = "forge-cf-wrangler-args-forge-owned";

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

const WRANGLER_ACTION = /^cloudflare\/wrangler-action\b/;
const SHELL_FILE = /\.(?:ba|da|k|z)?sh$/;
const SHELL_SHEBANG = /^#!.*\b(?:ba|da|k|z)?sh\b/;
const ARMED_PATH = /(?:^|[^\w.-])\.forge\//;
const DEV_ARGUMENT = /\.dev\.tsx?(?![\w.])/;
const CONFIG_FLAG = /^(?:-c|--config)$/;
const GLUED_CONFIG = /^(?:-c|--config)=(.+)$/;

const BARE_DETAIL =
  "`forge cf deploy`, `forge cf upload` and `forge cf preview` refuse an armed bundle before wrangler uploads it; run them in its place";

const WORKFLOW_DETAIL =
  "deploy through Workers Builds, whose deploy command runs `forge cf deploy`; drop the step, since `forge cf deploy` uploads only as a Workers Builds command";

const DEV_SETTINGS = [DEV_CONDITION, FORGE_DEV_DEFINE.name, ...DEV_ONLY_BINDINGS];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function namesArmedPath(root: string, token: string): boolean {
  const path = resolve(root, token);
  if (!existsSync(path) || !relative(root, path) || relative(root, path).startsWith("..")) return false;
  return statSync(path).isDirectory() ? isArmedDirectory(root, path) : isArmedFile(root, path);
}

function wranglerDeploys(command: string): string[] {
  return shellSegments(command).filter(runsWranglerUpload);
}

function forgeDeploys(command: string): { segment: string; run: ForgeDeployRun }[] {
  return shellSegments(command).flatMap((segment) => {
    const run = findForgeDeploy(segment);
    return run === undefined ? [] : [{ segment, run }];
  });
}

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

function readScripts(root: string): Record<string, unknown> {
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
    return isRecord(manifest) && isRecord(manifest.scripts) ? manifest.scripts : {};
  } catch {
    return {};
  }
}

function workflowFiles(root: string): string[] {
  const actions = collectFiles(root, ".github/actions", (name) => /^action\.ya?ml$/.test(name));
  return [
    ...listFiles(join(root, ".github/workflows"), (name) => /\.ya?ml$/.test(name)).map((name) => `.github/workflows/${name}`),
    ...actions,
  ].sort();
}

function readShellFile(root: string, word: string): { file: string; lines: ShellLine[] } | undefined {
  const file = relative(root, resolve(root, word));
  if (file === "" || file.startsWith("..") || !existsSync(join(root, file)) || !statSync(join(root, file)).isFile()) return undefined;
  const text = readFileSync(join(root, file), "utf-8");
  return SHELL_FILE.test(file) || SHELL_SHEBANG.test(text) ? { file, lines: readShellLines(text) } : undefined;
}

function calledShellFiles(root: string, lines: readonly ShellLine[]): Map<string, ShellLine[]> {
  const called = new Map<string, ShellLine[]>();
  const queue = [...lines];
  for (const { command } of queue) {
    for (const word of shellSegments(command).flatMap((segment) => segment.split(/[\s"'`()]+/))) {
      const read = word === "" ? undefined : readShellFile(root, word);
      if (read === undefined || called.has(read.file)) continue;
      called.set(read.file, read.lines);
      queue.push(...read.lines);
    }
  }
  return called;
}

const deployMessage = (what: string): string => `${what} deploys with a development setting or an armed artifact`;
const bareMessage = (what: string): string => `${what} deploys with \`wrangler\` directly, around \`forge cf deploy\``;

function bare(message: string, at: Pick<Finding, "file" | "line">, detail: readonly string[]): Finding {
  return createFailure(message, { ...at, rule: THROUGH_FORGE_RULE, detail });
}

const exportsDevCondition = (command: string): boolean => command.includes("WRANGLER_BUILD_CONDITIONS") && command.includes(DEV_CONDITION);

interface CommandSource {
  what: string;
  file: string;
  lines: readonly (ShellLine & { key?: string })[];
  detail: string;
  numbered: boolean;
}

const runsDeploy = ({ command }: ShellLine): boolean => forgeDeploys(command).length > 0 || wranglerDeploys(command).length > 0;

function sourceFindings(root: string, source: CommandSource): Finding[] {
  const { what, file, lines, detail, numbered } = source;
  const deploys = lines.some(runsDeploy) || [...calledShellFiles(root, lines).values()].some((called) => called.some(runsDeploy));
  return lines.flatMap(({ key, command, line }): Finding[] => {
    const at = numbered ? { file, line } : { file };
    if (key === "uses" && WRANGLER_ACTION.test(command)) {
      return [bare(`${what} runs \`cloudflare/wrangler-action\`, which deploys with \`wrangler\` directly`, at, [detail, UNARMED_DETAIL])];
    }
    if (wranglerDeploys(command).length > 0) return [bare(bareMessage(what), at, [detail, UNARMED_DETAIL])];
    const uncommented = `${key ?? ""} ${shellSegments(command).join(" ")}`;
    const arms = armsDeploy(root, command) || (deploys && exportsDevCondition(uncommented) && !setsDryRun(uncommented));
    return [...(arms ? [refuse(deployMessage(what), at)] : []), ...wrongArguments(what, command, at)];
  });
}

function scriptSources(root: string): CommandSource[] {
  return Object.entries(readScripts(root)).flatMap(([name, command]) =>
    typeof command === "string"
      ? [{ what: `script \`${name}\``, file: "package.json", lines: [{ command, line: 1 }], detail: BARE_DETAIL, numbered: false }]
      : [],
  );
}

function readWorkflowSources(root: string): { sources: CommandSource[]; findings: Finding[] } {
  const sources: CommandSource[] = [];
  const findings: Finding[] = [];
  for (const file of workflowFiles(root)) {
    try {
      const lines = parseWorkflowLines(readFileSync(join(root, file), "utf-8"));
      sources.push({ what: "a workflow step", file, lines, detail: WORKFLOW_DETAIL, numbered: true });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      findings.push(createFailure(`cannot be read as YAML, so no deploy it runs is judged — ${reason}`, { file, rule: THROUGH_FORGE_RULE }));
    }
  }
  return { sources, findings };
}

function deployLineFindings(root: string): { findings: Finding[]; configs: string[] } {
  const workflows = readWorkflowSources(root);
  const sources = [...scriptSources(root), ...workflows.sources];
  const called = calledShellFiles(
    root,
    sources.flatMap(({ lines }) => lines),
  );
  for (const [file, lines] of called) sources.push({ what: `shell script \`${file}\``, file, lines, detail: BARE_DETAIL, numbered: true });
  return {
    findings: [...workflows.findings, ...sources.flatMap((source) => sourceFindings(root, source))],
    configs: sources.flatMap(({ lines }) => lines.flatMap(({ command }) => namedConfigs(command))),
  };
}

function configFindings(root: string, file: string, config: WranglerConfig): Finding[] {
  return configHazards(root, file, config).map(toFinding);
}

function otherConfigs(root: string, judged: string | null, named: readonly string[]): string[] {
  const judgedPath = judged === null ? null : resolve(root, judged);
  const paths = new Map<string, string>();
  for (const file of named) {
    const path = resolve(root, file);
    if (path !== judgedPath && existsSync(path) && !paths.has(path)) paths.set(path, file);
  }
  return [...paths.values()];
}

/** Fails a deploy that would read an armed artifact or carry a development setting: from the shell, a package script, a workflow or composite action, a shell script one of them names by its path from the root, or the worker config. @public */
export function checkDeployUnarmed(config: DeployUnarmedCheckOptions): CheckResult {
  const { root } = config;
  const lines = deployLineFindings(root);
  const findings = [...environmentHazards(root, config.env ?? process.env).map(toFinding), ...lines.findings];

  const judged = config.workerConfig === null ? null : (config.workerConfig ?? "wrangler.jsonc");
  for (const file of otherConfigs(root, judged, lines.configs)) {
    const read = readWorkerConfig(root, file, "deploy-unarmed");
    findings.push(...("config" in read ? configFindings(root, file, read.config) : read.findings));
  }
  if (judged === null) return createCheckResult(findings, "nothing a deploy reads from its scripts or its shell is armed");

  const read = readWorkerConfig(root, judged, "deploy-unarmed");
  if (!("config" in read)) return createCheckResult([...findings, ...read.findings], read.summary);
  findings.push(...configFindings(root, judged, read.config));
  return createCheckResult(findings, `nothing a deploy reads from \`${judged}\`, its scripts or its shell is armed`);
}
