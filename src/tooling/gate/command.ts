import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob, relative, resolve, sep } from "node:path";
import { env, exit } from "node:process";

import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { resolveAppRoot } from "../cli/app-root";
import { createCommand } from "../cli/command";
import { configExportName, loadConfigModule } from "../cli/config-module";
import { capture, hasTool, insertPath } from "../cli/proc";
import type { CaptureResult, Command } from "../cli/types";
import { isWorktreeRoot, worktreeChanges, worktreeFiles, worktreeHash, worktreeHead } from "../cli/worktree";
import { stylePlain } from "../term/color";
import type { Colorize } from "../term/types";
import {
  installedForgeDigest,
  readReceipt,
  readStamps,
  receiptCovers,
  recordReceipt,
  resolveReceiptPath,
  stepTableDigest,
  withdrawReceipt,
} from "./receipt";
import {
  parseCommandFailures,
  mapFindingFailures,
  formatCommitCleared,
  formatCommitStuck,
  formatCommitUncleared,
  formatCommitUnrecorded,
  formatFailureExcerpt,
  formatFindingBlock,
  formatFixSummary,
  formatFullLogPath,
  formatLeftInTemp,
  formatList,
  formatMissingRequirement,
  formatNothingAffected,
  formatReceiptStuck,
  formatReceiptWithheld,
  formatReused,
  formatReuseMiss,
  formatStepLine,
  listLabel,
  formatSummary,
  formatUntouched,
} from "./report";
import { failsWhenAbsent, isCheckStep, listRequirements, selectStepRuns } from "./steps";
import { defineStepsConfig, describeKnownTiers, isStepsConfig, resolveTiers } from "./tiers";
import { GATE_TIERS } from "./types";
import type {
  CheckStep,
  CommandStep,
  Finding,
  GateFailure,
  GateRunReport,
  GateTier,
  Step,
  StepReach,
  StepReport,
  StepRequirement,
  StepResults,
  TestFailure,
} from "./types";
import type { GateCommandOptions } from "./types";
import { recordVerifiedCommit, withdrawVerifiedCommit } from "./verified-commit";

/** Where `forge verify` looks for a step table when `--config` names none. @public */
export const DEFAULT_STEPS_CONFIG = "config/steps.config.ts";

const DEFAULT_TIER: GateTier = "runtime";

const GATE_FLAGS = {
  tier: { type: "string" as const, description: `Which tier to run: ${GATE_TIERS.join(", ")} (default: ${DEFAULT_TIER})` },
  only: {
    type: "string" as const,
    multiple: true as const,
    description: "Run only these steps. Repeatable, and comma-separated lists are accepted",
  },
  list: { type: "boolean" as const, description: "Print the selected steps and exit, running none" },
  fix: { type: "boolean" as const, description: "Run each selected step's fixer instead of the step" },
  reuse: { type: "boolean" as const, description: "Exit green at once when a passing run of this exact tree is on record at this tier or above" },
  affected: { type: "boolean" as const, description: "Run only the steps whose watched paths the working tree's changes touch (a scoped run)" },
  report: { type: "string" as const, description: "Write report.json and every step's whole log into this directory, whatever the verdict" },
  json: { type: "boolean" as const, description: "Print nothing but the failures, as a JSON array of { step, rule, file, line, message }" },
};

const BIN_FLAGS = {
  ...GATE_FLAGS,
  config: {
    type: "string" as const,
    description: `Step table module, exporting stepsConfig = defineStepsConfig({ tiers }) (default: ${DEFAULT_STEPS_CONFIG})`,
  },
  root: {
    type: "string" as const,
    description: "Repository root every step runs in (default: the bin's stated root, else derived from forge's install path)",
  },
};

function formatLogName(label: string): string {
  // A label such as `test:browser` carries a colon, which is not a portable filename character.
  return `${label.replace(/[^a-z0-9]+/gi, "-")}.log`;
}

const OWNER_ONLY_DIR = 0o700;
const OWNER_ONLY_FILE = 0o600;

function ownPrivateDir(path: string): boolean {
  mkdirSync(path, { recursive: true, mode: OWNER_ONLY_DIR });
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isDirectory()) return false;
  // The shared temp directory is writable by every user, and `chmod` succeeds only for the owner of what sits at the path.
  chmodSync(path, OWNER_ONLY_DIR);
  return true;
}

function writeFullLog(label: string, output: string, cwd: string): string | undefined {
  try {
    const base = join(tmpdir(), "forge-gate-logs");
    const dir = join(base, createHash("sha256").update(resolve(cwd)).digest("hex").slice(0, 12));
    if (!ownPrivateDir(base) || !ownPrivateDir(dir)) return undefined;
    const file = join(dir, formatLogName(label));
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true) return undefined;
    writeFileSync(file, output, { encoding: "utf-8", mode: OWNER_ONLY_FILE });
    chmodSync(file, OWNER_ONLY_FILE);
    return file;
  } catch {
    return undefined;
  }
}

type StepCapture = CaptureResult & { tests?: readonly TestFailure[] | "none" };

function readResults(results: StepResults, file: string): readonly TestFailure[] | "none" {
  if (!existsSync(file)) return "none";
  const text = readFileSync(file, "utf-8");
  rmSync(file, { force: true });
  return results.read(text) ?? "none";
}

function captureStep(
  bin: string,
  args: string[],
  cwd: string,
  step: Pick<CommandStep, "leavesNoTemp" | "tempCaches">,
  results?: StepResults,
): StepCapture {
  const dir = mkdtempSync(join(tmpdir(), "forge-step-"));
  try {
    const file = join(dir, "forge-results.json");
    const asked = results === undefined ? args : [...args, ...results.args];
    const stepEnv = results === undefined ? { ...env, TMPDIR: dir } : { ...env, TMPDIR: dir, [results.env]: file };
    const captured = capture(bin, asked, { cwd, env: stepEnv });
    const result: StepCapture = results === undefined ? captured : { ...captured, tests: readResults(results, file) };
    const kept = step.tempCaches ?? [];
    const left =
      step.leavesNoTemp === true
        ? readdirSync(dir)
            .filter((entry) => !kept.some((glob) => matchesGlob(entry, glob)))
            .sort()
        : [];
    if (left.length === 0) return result;
    return { ...result, code: result.code === 0 ? 1 : result.code, output: `${result.output}\n${formatLeftInTemp(left)}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function findAbsentRequirement(step: Step, probed: Map<string, boolean>): Promise<StepRequirement | undefined> {
  for (const required of listRequirements(step)) {
    const cached = probed.get(required.tool);
    const present = cached ?? (required.probe === undefined ? hasTool(required.tool) : await required.probe());
    probed.set(required.tool, present);
    if (!present) return required;
  }
  return undefined;
}

async function isWidenedBy(step: Step, pending: readonly string[], cwd: string): Promise<boolean> {
  const widen = step.widen;
  if (widen === undefined || pending.length === 0) return false;
  try {
    const paths = new Set(await widen(cwd));
    return pending.some((path) => paths.has(path));
  } catch {
    return true;
  }
}

type Stamped = { readonly recorded: Readonly<Record<string, string>>; readonly stale: ReadonlySet<string> };

async function stampSteps(steps: readonly Step[], cwd: string, standing: Readonly<Record<string, string>> | undefined): Promise<Stamped> {
  const recorded: Record<string, string> = {};
  const stale = new Set<string>();
  for (const step of steps) {
    if (step.stamp === undefined) continue;
    try {
      const value = await step.stamp(cwd);
      if (value === undefined) continue;
      recorded[step.label] = value;
      if (standing?.[step.label] !== value) stale.add(step.label);
    } catch {
      stale.add(step.label);
    }
  }
  return { recorded, stale };
}

function restrictStamps(stamped: Stamped, steps: readonly Step[]): Stamped {
  const labels = new Set(steps.map((step) => step.label));
  return {
    recorded: Object.fromEntries(Object.entries(stamped.recorded).filter(([label]) => labels.has(label))),
    stale: new Set([...stamped.stale].filter((label) => labels.has(label))),
  };
}

async function settleReach(
  steps: readonly Step[],
  reach: Readonly<Record<string, StepReach>>,
  pending: readonly string[],
  cwd: string,
  stale: ReadonlySet<string>,
): Promise<Record<string, StepReach>> {
  const settled: Record<string, StepReach> = { ...reach };
  for (const step of steps) {
    if (reach[step.label] === "untouched" && (stale.has(step.label) || (await isWidenedBy(step, pending, cwd)))) settled[step.label] = "whole";
  }
  return settled;
}

function resolveTier(flag: string | undefined): Result<GateTier, string> {
  if (flag === undefined) return ok(DEFAULT_TIER);
  const named = GATE_TIERS.find((candidate) => candidate === flag);
  if (named === undefined) return err(`Unknown --tier: "${flag}". ${describeKnownTiers([flag])}`);
  return ok(named);
}

function reportFailure(label: string, output: string, tail: number, cwd: string, log: (line: string) => void): void {
  log(formatFailureExcerpt(output, tail));
  const path = writeFullLog(label, output, cwd);
  if (path !== undefined) log(formatFullLogPath(path));
}

async function runCheck(
  step: CheckStep,
  tier: GateTier,
  style: Colorize,
): Promise<{ ok: boolean; ms: number; report: string; plain: string; findings: readonly Finding[] }> {
  const started = Date.now();
  try {
    const result = await step.run(tier);
    return {
      ok: result.ok,
      ms: Date.now() - started,
      report: formatFindingBlock(result.findings, style),
      plain: formatFindingBlock(result.findings, stylePlain),
      findings: result.findings,
    };
  } catch (error) {
    const thrown = `    ${error instanceof Error ? error.message : String(error)}`;
    return { ok: false, ms: Date.now() - started, report: thrown, plain: thrown, findings: [{ level: "fail", message: thrown.trim() }] };
  }
}

function commandStatus(result: StepCapture): Pick<StepReport, "status" | "failures"> {
  if (result.code === 0) return { status: "passed" };
  if (result.tests === "none") return { status: "setup" };
  return result.tests === undefined || result.tests.length === 0 ? { status: "failed" } : { status: "failed", failures: result.tests };
}

function writeReportLog(dir: string, label: string, output: string): string {
  const name = formatLogName(label);
  writeFileSync(join(dir, name), output, "utf-8");
  return name;
}

function includeIfDefined<K extends string>(key: K, value: string | undefined): Record<K, string> | Record<string, never> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
}

function sortFormatterLast(steps: readonly Step[]): Step[] {
  return [...steps.filter((step) => step.label !== "format"), ...steps.filter((step) => step.label === "format")];
}

/** Builds the `verify` command over a project's step table. @public */
export function createGateCommand(config: GateCommandOptions): Command<typeof GATE_FLAGS> {
  const { cwd, tiers, binDir = `${cwd}/node_modules/.bin`, gateInputs, receipt: keepsReceipt = true } = config;

  return createCommand({
    name: "verify",
    description: `Run the verification gate (--tier ${GATE_TIERS.join("|")}; default ${DEFAULT_TIER})`,
    flags: GATE_FLAGS,
    args: { kind: "none" },
    async run(_args, flags, ctx) {
      const style = ctx?.out ?? stylePlain;
      const log = flags.json === true ? (_line: string): void => {} : (line: string): void => console.log(line);
      const failures: GateFailure[] = [];
      // Annotated: TS narrows past a never-returning call only through an explicitly typed callee.
      const quit: (code: number) => never = ctx?.io.exit ?? exit;
      const resolved = resolveTier(flags.tier);
      if (!resolved.ok) {
        console.error(resolved.error);
        quit(1);
      }
      const tier = resolved.data;
      const table = resolveTiers(tiers);
      if (!table.ok) {
        console.error(table.error);
        quit(1);
      }
      if (flags.json === true) {
        const clash = [flags.fix === true && "fix", flags.list === true && "list"].find((name) => name !== false);
        if (clash !== undefined) {
          console.error(`--json prints a run's failures, so it takes no --${clash}.`);
          quit(1);
        }
      }
      if (flags.report !== undefined) {
        const clash = [
          flags.fix === true && "fix",
          flags.list === true && "list",
          flags.reuse === true && "reuse",
          flags.affected === true && "affected",
        ].find((name) => name !== false);
        if (clash !== undefined) {
          console.error(`--report records the steps a run executes, so it takes no --${clash}.`);
          quit(1);
        }
      }
      if (flags.reuse === true) {
        const clash = [
          (flags.only?.length ?? 0) > 0 && "only",
          flags.fix === true && "fix",
          flags.list === true && "list",
          flags.affected === true && "affected",
        ].find((name) => name !== false);
        if (clash !== undefined) {
          console.error(`--reuse stands in for a whole gate run, so it takes no --${clash}.`);
          quit(1);
        }
      }
      const affected = flags.affected === true;
      const from = table.data[tier]?.from;
      const invocation = ["verify", ...(tier === DEFAULT_TIER ? [] : ["--tier", tier]), ...(affected ? ["--affected"] : [])].join(" ");
      const banner = from === undefined ? invocation : `${invocation} (as ${from})`;

      const pending = affected || tier === "runtime" ? worktreeChanges(cwd) : undefined;
      const changed = affected ? pending : undefined;
      if (affected && changed === undefined) {
        console.error("--affected reads its changes from git, and this is not a git work tree.");
        quit(1);
      }

      const files = worktreeFiles(cwd);
      const standing = keepsReceipt ? readStamps(cwd, resolve(cwd)) : undefined;
      const tierStamped = affected && keepsReceipt ? await stampSteps(table.data[tier]?.steps ?? [], cwd, standing) : undefined;
      const selection = selectStepRuns(table.data, {
        tier,
        ...(flags.only === undefined ? {} : { only: flags.only }),
        ...(changed === undefined ? {} : { changed }),
        ...(pending === undefined ? {} : { pending }),
        ...(gateInputs === undefined ? {} : { gateInputs }),
        ...(files === undefined ? {} : { files }),
        ...(tierStamped === undefined ? {} : { stale: [...tierStamped.stale] }),
      });
      if (!selection.ok) {
        console.error(selection.error);
        quit(1);
      }

      const { steps, total, scoped } = selection.data;
      insertPath(binDir);
      const stamped: Stamped =
        tierStamped === undefined
          ? keepsReceipt
            ? await stampSteps(steps, cwd, standing)
            : { recorded: {}, stale: new Set() }
          : restrictStamps(tierStamped, steps);
      const settle = async (): Promise<Record<string, StepReach>> =>
        pending === undefined ? { ...selection.data.reach } : settleReach(steps, selection.data.reach, pending, cwd, stamped.stale);

      if (flags.list) {
        const reach = await settle();
        log(
          formatList(
            banner,
            steps.map((step) => listLabel(step, tier, reach[step.label])),
            { total, scoped },
            style,
          ),
        );
        return;
      }

      if (steps.length === 0) {
        log(formatNothingAffected(banner, { changed: changed?.length ?? 0, total }, style));
        if (flags.json === true) console.log("[]");
        return;
      }

      if (flags.fix) {
        let fixed = 0;
        let unfixable = 0;
        let skipped = 0;
        let broke = false;
        const probed = new Map<string, boolean>();
        for (const step of sortFormatterLast(steps)) {
          if (step.fix === undefined) {
            unfixable++;
            continue;
          }
          if (isCheckStep(step)) {
            const started = Date.now();
            let thrown: string | undefined;
            try {
              await step.fix();
            } catch (error) {
              thrown = error instanceof Error ? error.message : String(error);
            }
            log(formatStepLine(`fix:${step.label}`, thrown === undefined, Date.now() - started, style));
            if (thrown === undefined) {
              fixed++;
            } else {
              log(`    ${thrown}`);
              broke = true;
            }
            continue;
          }
          const absent = await findAbsentRequirement(step, probed);
          if (absent !== undefined) {
            log(formatMissingRequirement(step.label, absent.tool, absent.hint, tier, style));
            if (failsWhenAbsent(tier)) broke = true;
            else skipped++;
            continue;
          }
          const [bin, ...args] = step.fix;
          const result = captureStep(bin, args, cwd, step);
          log(formatStepLine(`fix:${step.label}`, result.code === 0, result.ms, style));
          if (result.code === 0) {
            fixed++;
          } else {
            reportFailure(step.label, result.output, step.tail, cwd, log);
            broke = true;
          }
        }
        log(formatFixSummary({ gate: invocation, fixed, unfixable, skipped }));
        if (broke || skipped > 0) quit(1);
        return;
      }

      const unscoped = (flags.only?.length ?? 0) === 0 && !affected;
      const tree = unscoped ? worktreeHash(cwd) : undefined;
      const base = tree === undefined ? undefined : worktreeHead(cwd);
      const root = resolve(cwd);
      const digest = stepTableDigest(table.data);
      const forge = tree === undefined || !keepsReceipt ? undefined : installedForgeDigest();
      const judged =
        base !== undefined && tree !== undefined && forge !== undefined && isWorktreeRoot(cwd)
          ? { commit: base, changes: worktreeChanges(cwd), record: { tree, forge } }
          : undefined;
      const judgesChange = (): boolean => steps.some((step) => step.judgesChange === true) && worktreeChanges(cwd)?.length !== 0;
      const clearCommit = (): void => {
        if (tier !== "push" || judged?.changes === undefined) return;
        if (judged.changes.length > 0) {
          log(formatCommitUncleared(style));
          return;
        }
        const written = recordVerifiedCommit(cwd, judged.commit, { ...judged.record, passedAt: new Date().toISOString() });
        log(written ? formatCommitCleared(judged.commit, style) : formatCommitUnrecorded(judged.commit, style));
      };
      if (flags.reuse === true) {
        const required = steps.filter((step) => selection.data.reach[step.label] !== "untouched").map((step) => step.label);
        const receipt = tree === undefined || !keepsReceipt ? undefined : readReceipt(cwd);
        if (
          receipt !== undefined &&
          tree !== undefined &&
          forge !== undefined &&
          stamped.stale.size === 0 &&
          receiptCovers(receipt, { tree, tier, root, table: digest, forge, base, labels: required, judgesChange: judgesChange() })
        ) {
          log(formatReused(banner, receipt, style));
          clearCommit();
          if (flags.json === true) console.log("[]");
          return;
        }
        log(formatReuseMiss({ tree, tier, recorded: keepsReceipt }, style));
      }

      const reach = await settle();
      const labels = steps.filter((step) => reach[step.label] !== "untouched").map((step) => step.label);

      const reportDir = flags.report === undefined ? undefined : resolve(cwd, flags.report);
      if (reportDir !== undefined) mkdirSync(reportDir, { recursive: true });
      const records: StepReport[] = [];
      const logged = (label: string, output: string): { log: string } | Record<string, never> =>
        reportDir === undefined ? {} : { log: writeReportLog(reportDir, label, output) };

      const started = Date.now();
      let passed = 0;
      let skipped = 0;
      let untouched = 0;
      let failedAt: { label: string; at: number } | undefined;
      const probed = new Map<string, boolean>();

      for (const [index, step] of steps.entries()) {
        if (reach[step.label] === "untouched") {
          log(formatUntouched(step.label, pending?.length ?? 0, style));
          records.push({ label: step.label, status: "untouched", durationMs: 0 });
          untouched++;
          continue;
        }

        const absent = await findAbsentRequirement(step, probed);
        if (absent !== undefined) {
          log(formatMissingRequirement(step.label, absent.tool, absent.hint, tier, style));
          failures.push({ step: step.label, message: `${absent.tool} is not available — ${absent.hint}` });
          if (failsWhenAbsent(tier)) {
            records.push({ label: step.label, status: "setup", durationMs: 0 });
            failedAt = { label: step.label, at: index + 1 };
            break;
          }
          records.push({ label: step.label, status: "skipped", durationMs: 0 });
          skipped++;
          continue;
        }

        if (isCheckStep(step)) {
          const { ok: held, ms, report, plain, findings } = await runCheck(step, tier, style);
          log(formatStepLine(step.label, held, ms, style));
          if (report !== "") log(report);
          records.push({ label: step.label, status: held ? "passed" : "failed", durationMs: ms, ...logged(step.label, plain) });
          if (!held) {
            failures.push(...mapFindingFailures(step.label, findings));
            failedAt = { label: step.label, at: index + 1 };
            break;
          }
          passed++;
          continue;
        }

        const [bin, ...args] = step.cmd;
        const result = captureStep(bin, args, cwd, step, reportDir === undefined ? undefined : step.results);
        log(formatStepLine(step.label, result.code === 0, result.ms, style));
        records.push({ label: step.label, durationMs: result.ms, ...commandStatus(result), ...logged(step.label, result.output) });
        if (result.code !== 0) {
          reportFailure(step.label, result.output, step.tail, cwd, log);
          failures.push(...parseCommandFailures(step.label, result.output, step.tail));
          failedAt = { label: step.label, at: index + 1 };
          break;
        }
        passed++;
      }

      log(
        formatSummary(
          {
            gate: banner,
            passed,
            skipped,
            untouched,
            selected: steps.length,
            total,
            scoped,
            ms: Date.now() - started,
            ...(failedAt !== undefined ? { failedAt } : {}),
          },
          style,
        ),
      );

      const green = failedAt === undefined && passed + untouched > 0 && skipped === 0;
      if (reportDir !== undefined) {
        const reached = new Set(records.map((record) => record.label));
        const report: GateRunReport = {
          tier,
          ...(base === undefined ? includeIfDefined("head", worktreeHead(cwd)) : { head: base }),
          ...(tree === undefined ? includeIfDefined("tree", worktreeHash(cwd)) : { tree }),
          startedAt: new Date(started).toISOString(),
          durationMs: Date.now() - started,
          verdict: green ? "pass" : "fail",
          steps: [
            ...records,
            ...steps
              .filter((step) => !reached.has(step.label))
              .map((step): StepReport => ({ label: step.label, status: "unreached", durationMs: 0 })),
          ],
        };
        writeFileSync(join(reportDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf-8");
      }
      if (unscoped && tree !== undefined && forge !== undefined) {
        if (!green) {
          const stuck = resolveReceiptPath(cwd);
          if (!withdrawReceipt(cwd) && stuck !== undefined) log(formatReceiptStuck(stuck, style));
          if (failedAt !== undefined && judged?.changes?.length === 0 && !withdrawVerifiedCommit(cwd, judged.commit))
            log(formatCommitStuck(judged.commit, style));
        } else if (worktreeHash(cwd) === tree) {
          const receipt = {
            tree,
            tier,
            root,
            table: digest,
            forge,
            ...(base === undefined ? {} : { base }),
            labels,
            ...(Object.keys(stamped.recorded).length === 0 ? {} : { stamps: stamped.recorded }),
          };
          recordReceipt(cwd, receipt, judgesChange());
          clearCommit();
        } else log(formatReceiptWithheld(style));
      }

      if (flags.json === true) console.log(JSON.stringify(failures, null, 2));
      if (!green) quit(1);
    },
  });
}

/** Builds the `forge verify` CLI `Command`, which loads its step table from a config module under `--root`, else `root`, else the app forge is installed into. @public */
export function createGateBinCommand(root?: string): Command<typeof BIN_FLAGS> {
  return createCommand({
    name: "verify",
    description: "Run the verification gate over the step table a config module exports as stepsConfig",
    flags: BIN_FLAGS,
    args: { kind: "none" },
    async run(args, flags, ctx) {
      const quit: (code: number) => never = ctx?.io.exit ?? exit;
      const appRoot = resolveAppRoot(flags.root ?? root);
      const path = flags.config ?? DEFAULT_STEPS_CONFIG;
      const loaded = await loadConfigModule<unknown>({
        root: appRoot,
        path,
        explicit: flags.config !== undefined,
        what: "step table",
        exportName: configExportName(defineStepsConfig.name),
      });

      if (loaded === undefined) {
        console.error(`No step table at \`${path}\` — create it, or pass --config to name one elsewhere.`);
        quit(1);
      }
      if (!isStepsConfig(loaded.value)) {
        console.error(`\`${path}\` must export \`stepsConfig = defineStepsConfig({ tiers: { … } })\`.`);
        quit(1);
      }

      const declared = loaded.value.inputs;
      if (declared !== undefined && !(Array.isArray(declared) && declared.every((entry) => typeof entry === "string"))) {
        console.error(`\`${path}\` declares \`inputs\`, which must be an array of glob strings.`);
        quit(1);
      }
      const tablePath = relative(appRoot, resolve(appRoot, path)).split(sep).join("/");

      await createGateCommand({
        cwd: appRoot,
        tiers: loaded.value.tiers,
        gateInputs: [...(declared ?? []), tablePath],
        receipt: tablePath === DEFAULT_STEPS_CONFIG,
      }).run?.(args, flags, ctx);
    },
  });
}
