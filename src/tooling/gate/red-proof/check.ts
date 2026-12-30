import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";

import type { ChangedBlock } from "../../cli/types";
import { isWorktreeRoot, worktreeChangedBlocks, worktreeChanges, worktreeHistory, worktreePushedBase } from "../../cli/worktree";
import { resolveModuleResolution } from "../checks/module-resolution";
import { readPackageSelf } from "../checks/package-imports";
import { createEdgeReader } from "../checks/reachable-files";
import { isTestSource, resolveSources, unresolvedSourceEntries } from "../checks/source-scan";
import { createCheckResult, createEmptyScanResult, createFailure, createWarning } from "../finding";
import type { CheckResult } from "../types";
import { readVerifiedCommits } from "../verified-commit";
import { dropCovered, findAlterations, runtimeOf } from "./alterations";
import { openCheckpoint } from "./checkpoint";
import { judgeAlterations } from "./judge";
import { findNearestTests, selectTests } from "./nearest";
import { createTestRunner } from "./run";
import { withScratch } from "./scratch";
import type { AlterationVerdict, Checkpoint, JudgedAlteration, NoticingTest, OxcModule, RedProofCheckOptions, TestRunner } from "./types";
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

/** Gives each of `asked` its verdict, trying only what `checkpoint` did not keep and saving to it as it goes; returns how many it kept. @internal */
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
  const known = checkpoint.recall(asked.map(({ alteration }) => alteration));
  for (const entry of asked) {
    const earlier = known.get(entry.alteration);
    if (earlier?.kept === true) entry.verdict = "caught";
    else if (earlier !== undefined) entry.hint = earlier.by;
  }
  const left = asked.filter(({ verdict }) => verdict === "unreached");
  const kept = asked.length - left.length;
  if (kept > 0) onProgress(`${plural(kept, "alteration")} of ${asked.length} noticed in an earlier run`);
  const countLeft = (): number => left.filter(({ verdict }) => verdict === "unreached").length;

  const onVerdict = (entry: JudgedAlteration, verdict: AlterationVerdict, by?: NoticingTest): void => {
    entry.verdict = verdict;
    // One caught by its deadline alone names no test, and is tried again: a stalled machine passes a deadline too.
    if (by !== undefined) checkpoint.add(entry.alteration, by);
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
  return kept;
}

async function proveBlocks(
  config: RedProofCheckOptions,
  files: readonly string[],
  blocks: ReadonlyMap<string, readonly ChangedBlock[] | null>,
  checkpoint: Checkpoint,
): Promise<CheckResult> {
  const { root, exempt = [], maxTests = DEFAULT_MAX_TESTS, workers = Math.max(1, availableParallelism() - 1) } = config;
  const oxc = (await import(OXC)) as OxcModule;
  const alterations = [...blocks].flatMap(([file, changed]) => {
    const source = readFileSync(resolve(root, file), "utf-8");
    const found = findAlterations(oxc, file, source, changed);
    // After the exemptions, because an exempted alteration is not tried and so covers nothing.
    return dropCovered(found.filter((alteration) => !exempt.some((entry) => isExempted(entry, alteration, source))));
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
  const kept = await withScratch((temp, signal) =>
    settleAlterations(createTestRunner({ root, temp, signal }), usable, { workers, signal, checkpoint, onProgress: config.onProgress }),
  );

  const caught = judged.filter(({ verdict }) => verdict === "caught").length;
  return createCheckResult(
    [...validateVerdicts(judged), ...validateAdded(added.filter((file) => !untested.includes(file))), ...findings],
    `${plural(caught, "alteration")} of ${plural(blocks.size, "changed file")} noticed by a test${kept === 0 ? "" : `, ${kept} of them in an earlier run`}`,
  );
}

function resolveBase(root: string, proved: ReadonlySet<string>): string | undefined {
  // The push gate clears the repository as judged from its top, which says nothing of a gate root below it.
  const cleared = isWorktreeRoot(root) ? readVerifiedCommits(root) : new Set<string>();
  const nearest = worktreeHistory(root).find(({ commit, tree }) => proved.has(tree) || cleared.has(commit));
  return nearest?.commit ?? worktreePushedBase(root);
}

/** Alters the code changed since the nearest commit already proved, one piece at a time, in memory, and fails each alteration the nearest `bun test` files do not notice; warns of some of the code it leaves unproved, and records what a green run judged as proved. @public */
export async function checkRedProof(config: RedProofCheckOptions): Promise<CheckResult> {
  const { root, sources, exempt = [], maxTests = DEFAULT_MAX_TESTS } = config;
  // First, so an edit made while the rest is read leaves the tree unproved.
  const checkpoint = await openCheckpoint(root, config.onProgress);
  const files = resolveSources(root, sources, (name) => MODULE.test(name));
  if (files.length === 0) return createEmptyScanResult("`sources` matched no module", "red-proof");
  const unresolved = unresolvedSourceEntries(root, sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const listed = new Set(files);
  const read = (file: string): string => readFileSync(resolve(root, file), "utf-8");
  const stale = validateExemptions(exempt, (file) => (listed.has(file) ? read(file) : undefined));

  const scope = createHash("sha256")
    .update(JSON.stringify([sources, maxTests]))
    .digest("hex");
  const proved = resolveBase(root, checkpoint.proved(scope));
  const base = proved ?? "HEAD";
  const changed = worktreeChanges(root, base)?.filter((file) => listed.has(file) && isAltered(file));
  const blocks = changed && worktreeChangedBlocks(root, changed, base);
  if (blocks === undefined)
    return createCheckResult([...stale, createFailure("the change cannot be read, because the root is in no git work tree with a commit")], "");

  const unjudged = proved === undefined ? [createWarning("no earlier commit is proved, so only the uncommitted change was judged")] : [];
  const { findings, summary } =
    blocks.size === 0 ? createCheckResult([], "no changed source to alter") : await proveBlocks(config, files, blocks, checkpoint);
  const result = createCheckResult([...stale, ...unjudged, ...findings], summary);
  if (result.ok) await checkpoint.prove(scope);
  return result;
}
