import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";

import type { ChangedBlock } from "../../cli/types";
import { worktreeChangedBlocks, worktreeChanges, worktreeCommit, worktreePushedBase } from "../../cli/worktree";
import { resolveModuleResolution } from "../checks/module-resolution";
import { readPackageSelf } from "../checks/package-imports";
import { createEdgeReader } from "../checks/reachable-files";
import { isTestSource, resolveSources, unresolvedSourceEntries } from "../checks/source-scan";
import { createCheckResult, createEmptyScanResult, createFailure, createWarning } from "../finding";
import type { CheckResult, Finding } from "../types";
import { findAlterations, runtimeOf } from "./alterations";
import { openCheckpoint } from "./checkpoint";
import { judgeAlterations } from "./judge";
import { findNearestTests, selectTests } from "./nearest";
import { createTestRunner } from "./run";
import { withScratch } from "./scratch";
import type { AlterationVerdict, Checkpoint, JudgedAlteration, OxcModule, RedProofCheckOptions, TestRunner } from "./types";
import { describeAlteration, describeInterrupt, isExempted, plural, validateAdded, validateExemptions, validateVerdicts } from "./verdicts";

const OXC = "oxc-parser";

const DEFAULT_MAX_TESTS = 16;

const SAVE_EVERY_MS = 5_000;

const REPORT_EVERY_MS = 30_000;

const MODULE = /\.tsx?$/;

const BUN_TEST = /\.test\.tsx?$/;

/** Whether the optional `oxc-parser` peer, or the package named in its place, is installed. @internal */
export function hasOxcParser(peer = OXC): boolean {
  try {
    import.meta.resolve(peer);
    return true;
  } catch {
    return false;
  }
}

function isAltered(file: string): boolean {
  return !file.endsWith(".d.ts") && !isTestSource(file);
}

/** Gives each of `asked` its verdict, trying only what `checkpoint` does not hold and saving to it as it goes; returns how many it held. @internal */
export async function settleAlterations(
  run: TestRunner,
  asked: readonly JudgedAlteration[],
  options: {
    workers: number;
    signal: AbortSignal;
    checkpoint: Checkpoint;
    onProgress?: ((line: string) => void) | undefined;
    saveEveryMs?: number;
    reportEveryMs?: number;
  },
): Promise<number> {
  const { workers, signal, checkpoint, onProgress = () => {}, saveEveryMs = SAVE_EVERY_MS, reportEveryMs = REPORT_EVERY_MS } = options;
  const held = asked.filter((entry) => checkpoint.has(entry));
  for (const entry of held) entry.verdict = "caught";
  if (held.length > 0) onProgress(`${plural(held.length, "alteration")} of ${asked.length} noticed in an earlier run of this tree`);
  const left = asked.filter((entry) => !held.includes(entry));
  const countLeft = (): number => left.filter(({ verdict }) => verdict === "unreached").length;

  const onVerdict = (entry: JudgedAlteration, verdict: AlterationVerdict, timedOut: boolean): void => {
    entry.verdict = verdict;
    // A stalled machine passes a deadline too.
    if (verdict === "caught" && !timedOut) checkpoint.add(entry);
    if (verdict === "survived") onProgress(`no test notices ${describeAlteration(entry.alteration)}`);
  };
  const timers = [
    setInterval(() => void checkpoint.save(), saveEveryMs),
    setInterval(() => onProgress(`${plural(asked.length - countLeft(), "alteration")} of ${asked.length} tried`), reportEveryMs),
  ];
  try {
    await judgeAlterations(run, left, { workers, signal, onVerdict });
  } finally {
    for (const timer of timers) clearInterval(timer);
    await checkpoint.save();
  }
  // `withScratch` ends the process before the findings are printed.
  if (signal.aborted) onProgress(describeInterrupt(countLeft(), asked.length));
  return held.length;
}

async function proveBlocks(
  config: RedProofCheckOptions,
  files: readonly string[],
  blocks: ReadonlyMap<string, readonly ChangedBlock[] | null>,
): Promise<CheckResult> {
  const { root, exempt = [], maxTests = DEFAULT_MAX_TESTS, workers = Math.max(1, availableParallelism() - 1) } = config;
  const oxc = (await import(OXC)) as OxcModule;
  const alterations = [...blocks].flatMap(([file, changed]) => {
    const source = readFileSync(resolve(root, file), "utf-8");
    return findAlterations(oxc, file, source, changed).filter((alteration) => !exempt.some((entry) => isExempted(entry, alteration, source)));
  });
  const added = [...blocks.keys()].filter(
    (file) => blocks.get(file) === null && runtimeOf(oxc, file, readFileSync(resolve(root, file), "utf-8")) !== "",
  );

  const self = readPackageSelf(root);
  const resolution = resolveModuleResolution(root, { packageName: self.name, exports: self.exports }, "hide a test that loads a changed file");
  if (!resolution.ok) return createCheckResult([resolution.error], "");
  const testsOf = findNearestTests(
    files.filter((file) => BUN_TEST.test(file)),
    createEdgeReader(resolution.data, new Map(), files),
  );
  const nearest = new Map([...blocks.keys()].map((file) => [file, testsOf(file)]));

  const untested = [...new Set([...alterations.map(({ file }) => file), ...added])].filter((file) => nearest.get(file)?.length === 0);
  const findings = untested.map((file) =>
    createWarning("unproved, because no `bun test` file loads it", {
      file,
      detail: ["prove each guard in it with `forge red-proof`, against the spec that covers it"],
    }),
  );

  const judged = alterations
    .filter(({ file }) => !untested.includes(file))
    .map((alteration): JudgedAlteration => {
      const loading = nearest.get(alteration.file) ?? [];
      return {
        alteration,
        loading: loading.length,
        tests: selectTests(loading, maxTests),
        verdict: alteration.unusable === undefined ? "unreached" : "unproved",
      };
    });
  const usable = judged.filter(({ verdict }) => verdict === "unreached");
  const checkpoint = await openCheckpoint(root, config.onProgress);
  const held = await withScratch((temp, signal) =>
    settleAlterations(createTestRunner({ root, temp, signal }), usable, { workers, signal, checkpoint, onProgress: config.onProgress }),
  );

  const caught = judged.filter(({ verdict }) => verdict === "caught").length;
  return createCheckResult(
    [...validateVerdicts(judged), ...validateAdded(added.filter((file) => !untested.includes(file))), ...findings],
    `${plural(caught, "alteration")} of ${plural(blocks.size, "changed file")} noticed by a test${held === 0 ? "" : `, ${held} of them in an earlier run of this tree`}`,
  );
}

/** The commit `since` reads the change against, or `undefined` where it names none. @internal */
export function resolveSince(root: string, since: string): string | undefined {
  return since === "pushed" ? worktreePushedBase(root) : worktreeCommit(root, since);
}

function noBase(since: string): Finding {
  if (since !== "pushed") return createFailure(`the change cannot be read, because \`${since}\` in \`since\` names no commit`);
  return createFailure(
    "there is no commit to read the change against: `origin/main` is missing or already holds `HEAD`, and no release tag comes before it",
    { detail: ["fetch `main` with its full history and tags, or name a commit in `since`"] },
  );
}

/** Alters the code changed since `config.since`, `HEAD` by default, one piece at a time, in memory, and fails each alteration the nearest `bun test` files do not notice; warns of some of the code it leaves unproved. @public */
export async function checkRedProof(config: RedProofCheckOptions): Promise<CheckResult> {
  const { root, sources, exempt = [], since } = config;
  const files = resolveSources(root, sources, (name) => MODULE.test(name));
  if (files.length === 0) return createEmptyScanResult("`sources` matched no module", "red-proof");
  const unresolved = unresolvedSourceEntries(root, sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const listed = new Set(files);
  const read = (file: string): string => readFileSync(resolve(root, file), "utf-8");
  const stale = validateExemptions(exempt, (file) => (listed.has(file) ? read(file) : undefined));

  const base = since === undefined ? "HEAD" : resolveSince(root, since);
  if (base === undefined) return createCheckResult([...stale, noBase(since ?? "HEAD")], "");
  const changed = worktreeChanges(root, base)?.filter((file) => listed.has(file) && isAltered(file));
  const blocks = changed && worktreeChangedBlocks(root, changed, base);
  if (blocks === undefined)
    return createCheckResult([...stale, createFailure("the change cannot be read, because the root is in no git work tree with a commit")], "");
  if (blocks.size === 0) return createCheckResult(stale, "no changed source to alter");

  const proved = await proveBlocks(config, files, blocks);
  return createCheckResult([...stale, ...proved.findings], proved.summary);
}
