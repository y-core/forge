import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob, relative, resolve, sep } from "node:path";
import { env, exit } from "node:process";

import { version } from "bun";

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
import { planCarry } from "./carry";
import { findPass, installedForgeDigest, readReceipt, readStamps, recordRun, resolveReceiptPath, stepTableDigest } from "./receipt";
import {
  parseCommandFailures,
  mapFindingFailures,
  formatCarried,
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
  formatStepLine,
  listLabel,
  formatSummary,
  formatUntouched,
} from "./report";
import { failsWhenAbsent, holdsPass, isCheckStep, isWidenedBy, listRequirements, selectStepRuns } from "./steps";
import { defineStepsConfig, describeKnownTiers, isStepsConfig, resolveTiers } from "./tiers";
import { GATE_TIERS } from "./types";
import type {
  CheckStep,
  CommandStep,
  EveryRunCheckStep,
  Finding,
  GateFailure,
  GateRunReport,
  GateTier,
  ReceiptKey,
  StampReadings,
  Step,
  StepPass,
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
  fresh: { type: "boolean" as const, description: "Run every step of the tier, those that already passed on this exact tree included" },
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

async function stampSteps(steps: readonly Step[], cwd: string, standing: Readonly<Record<string, string>> | undefined): Promise<StampReadings> {
  const recorded: Record<string, string> = {};
  const stale = new Set<string>();
  const unreadable = new Set<string>();
  for (const step of steps) {
    if (step.stamp === undefined) continue;
    try {
      const value = await step.stamp(cwd);
      if (value === undefined) continue;
      recorded[step.label] = value;
      if (standing?.[step.label] !== value) stale.add(step.label);
    } catch {
      stale.add(step.label);
      unreadable.add(step.label);
    }
  }
  return { recorded, stale, unreadable };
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

type PassReadings = Parameters<typeof holdsPass>[2];

interface StandingPass {
  pass: StepPass;
  carriedFromHead: boolean;
}

interface StandingPasses {
  byLabel: Map<string, StandingPass>;
  headTree: string;
}

async function findStanding(cwd: string, tier: GateTier, key: ReceiptKey, steps: readonly Step[], now: PassReadings): Promise<StandingPasses> {
  const receipt = readReceipt(cwd, key);
  const byLabel = new Map<string, StandingPass>();
  for (const step of steps) {
    const pass = findPass(receipt, step.label);
    if (holdsPass(step, pass, now)) byLabel.set(step.label, { pass, carriedFromHead: false });
  }
  // A step last red on these bytes earns its pass here, not from what HEAD's tree gave.
  const rest = steps.filter((step) => !byLabel.has(step.label) && receipt?.red?.includes(step.label) !== true);
  const { tree, ...address } = key;
  const plan = await planCarry(cwd, { tier, key: address, base: now.base, steps: rest, stamps: now.stamps });
  const { tree: headTree, passes } = plan ?? { tree, passes: {} };
  for (const [label, pass] of Object.entries(passes)) byLabel.set(label, { pass, carriedFromHead: true });
  return { byLabel, headTree };
}

async function stillStands(step: Step, standing: StandingPass | undefined, now: PassReadings, cwd: string): Promise<boolean> {
  if (standing?.carriedFromHead === true && step.releaseCarries === "restamped") return true;
  // An earlier step of this run may have rewritten the input the stamp names.
  return holdsPass(step, standing?.pass, { ...now, stamps: await stampSteps([step], cwd, undefined) });
}

async function readPass(step: Step, cwd: string): Promise<StepPass | undefined> {
  const { recorded, unreadable } = await stampSteps([step], cwd, undefined);
  if (step.everyRun === true || unreadable.size > 0) return undefined;
  return { base: step.judgesChange === true ? worktreeHead(cwd) : undefined, stamp: recorded[step.label] };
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
  step: CheckStep | EveryRunCheckStep,
  tier: GateTier,
  style: Colorize,
): Promise<{ ok: boolean; ms: number; report: string; plain: string; findings: readonly Finding[] }> {
  const started = Date.now();
  try {
    const result = await (step.everyRun === true ? step.run(tier) : step.run());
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
        const clash = [flags.fix === true && "fix", flags.list === true && "list", flags.affected === true && "affected"].find(
          (name) => name !== false,
        );
        if (clash !== undefined) {
          console.error(`--report records the steps a run executes, so it takes no --${clash}.`);
          quit(1);
        }
      }
      const fresh = flags.fresh === true;
      if (fresh) {
        const clash = [
          (flags.only?.length ?? 0) > 0 && "only",
          flags.fix === true && "fix",
          flags.list === true && "list",
          flags.affected === true && "affected",
        ].find((name) => name !== false);
        if (clash !== undefined) {
          console.error(`--fresh asks for a whole run, so it takes no --${clash}.`);
          quit(1);
        }
      }
      const affected = flags.affected === true;
      const from = table.data[tier]?.from;
      const invocation = ["verify", ...(tier === DEFAULT_TIER ? [] : ["--tier", tier]), ...(affected ? ["--affected"] : [])].join(" ");
      const banner = from === undefined ? invocation : `${invocation} (as ${from})`;

      const pending = fresh ? undefined : worktreeChanges(cwd);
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
      const stamps = tierStamped ?? (await stampSteps(keepsReceipt ? steps : [], cwd, standing));
      const settle = (among: readonly Step[]): Promise<Record<string, StepReach>> =>
        settleReach(among, selection.data.reach, pending ?? [], cwd, stamps.stale);

      if (flags.list) {
        const reach = await settle(steps);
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
      const root = resolve(cwd);
      const keyNow = (): ReceiptKey | undefined => {
        const tree = keepsReceipt ? worktreeHash(cwd) : undefined;
        return tree === undefined ? undefined : { tree, root, table: stepTableDigest(table.data), forge: installedForgeDigest(), bun: version };
      };
      const key = unscoped ? keyNow() : undefined;
      const base = worktreeHead(cwd);
      // Read after the tree is hashed, so an edit made in between still counts as a change.
      const changes = keepsReceipt ? worktreeChanges(cwd) : undefined;
      const judged = base !== undefined && changes !== undefined && isWorktreeRoot(cwd) ? { commit: base, clean: changes.length === 0 } : undefined;
      const clearCommit = ({ tree, forge }: ReceiptKey): void => {
        if (tier !== "push" || judged === undefined) return;
        if (!judged.clean) {
          log(formatCommitUncleared(style));
          return;
        }
        const written = recordVerifiedCommit(cwd, judged.commit, { tree, forge, passedAt: new Date().toISOString() });
        log(written ? formatCommitCleared(judged.commit, style) : formatCommitUnrecorded(judged.commit, style));
      };

      const now: PassReadings = { stamps, base, changed: changes?.length !== 0 };
      const reuses = key !== undefined && !fresh && flags.report === undefined;
      const { byLabel: onRecord, headTree }: StandingPasses = reuses
        ? await findStanding(cwd, tier, key, steps, now)
        : { byLabel: new Map(), headTree: "" };
      const passes = new Map([...onRecord].filter(([, { carriedFromHead }]) => carriedFromHead).map(([label, { pass }]) => [label, pass]));
      if (passes.size > 0) log(formatCarried(passes.size, headTree, style));
      const reach = await settle(steps.filter((step) => !onRecord.has(step.label)));
      for (const label of onRecord.keys()) reach[label] = "reused";

      const reportDir = flags.report === undefined ? undefined : resolve(cwd, flags.report);
      if (reportDir !== undefined) mkdirSync(reportDir, { recursive: true });
      const records: StepReport[] = [];
      const logged = (label: string, output: string): { log: string } | Record<string, never> =>
        reportDir === undefined ? {} : { log: writeReportLog(reportDir, label, output) };

      const started = Date.now();
      let passed = 0;
      let skipped = 0;
      let untouched = 0;
      let reused = 0;
      let failed: string | undefined;
      let failedAt: { label: string; at: number } | undefined;
      const probed = new Map<string, boolean>();

      for (const [index, step] of steps.entries()) {
        if (reach[step.label] === "reused") {
          if (await stillStands(step, onRecord.get(step.label), now, cwd)) {
            reused++;
            continue;
          }
          passes.delete(step.label);
        }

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

        // Read just before the step runs, because an earlier step of this run may write what the stamp names.
        const pass = key === undefined ? undefined : await readPass(step, cwd);

        if (isCheckStep(step)) {
          const { ok: held, ms, report, plain, findings } = await runCheck(step, tier, style);
          log(formatStepLine(step.label, held, ms, style));
          if (report !== "") log(report);
          records.push({ label: step.label, status: held ? "passed" : "failed", durationMs: ms, ...logged(step.label, plain) });
          if (!held) {
            failures.push(...mapFindingFailures(step.label, findings));
            failed = step.label;
            failedAt = { label: step.label, at: index + 1 };
            break;
          }
          passed++;
          if (pass !== undefined) passes.set(step.label, pass);
          continue;
        }

        const [bin, ...args] = step.cmd;
        const result = captureStep(bin, args, cwd, step, reportDir === undefined ? undefined : step.results);
        log(formatStepLine(step.label, result.code === 0, result.ms, style));
        records.push({ label: step.label, durationMs: result.ms, ...commandStatus(result), ...logged(step.label, result.output) });
        if (result.code !== 0) {
          reportFailure(step.label, result.output, step.tail, cwd, log);
          failures.push(...parseCommandFailures(step.label, result.output, step.tail));
          failed = step.label;
          failedAt = { label: step.label, at: index + 1 };
          break;
        }
        passed++;
        if (pass !== undefined) passes.set(step.label, pass);
      }

      const green = failedAt === undefined && skipped === 0;
      const held = key !== undefined && worktreeHash(cwd) === key.tree;
      log(
        formatSummary(
          {
            gate: banner,
            passed,
            skipped,
            untouched,
            reused,
            selected: steps.length,
            total,
            scoped,
            ms: Date.now() - started,
            ...(failedAt !== undefined ? { failedAt } : {}),
            ...(held ? { tree: key.tree } : {}),
          },
          style,
        ),
      );

      if (reportDir !== undefined) {
        const reached = new Set(records.map((record) => record.label));
        const report: GateRunReport = {
          tier,
          ...includeIfDefined("head", base),
          ...includeIfDefined("tree", key?.tree ?? worktreeHash(cwd)),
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
      if (key !== undefined && !held) log(formatReceiptWithheld(style));
      if (held || failed !== undefined) {
        const under = key ?? keyNow();
        const run = { passed: held ? Object.fromEntries(passes) : {}, failed, tier: green ? tier : undefined };
        const stuck = under === undefined || recordRun(cwd, under, run) ? undefined : resolveReceiptPath(cwd);
        if (stuck !== undefined) log(formatReceiptStuck(stuck, style));
      }
      if (failed !== undefined && judged?.clean === true && !withdrawVerifiedCommit(cwd, judged.commit))
        log(formatCommitStuck(judged.commit, style));
      if (green && held) clearCommit(key);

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
