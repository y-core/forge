import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { env, execPath } from "node:process";
import { fileURLToPath } from "node:url";

import { version } from "bun";

import { worktreeGitPath } from "../../cli/worktree";
import { isFields, writeRecord } from "../receipt";
import { runGroup } from "./run";
import type { Alteration, Checkpoint, NoticingTest } from "./types";

const RECORD_FILE = "forge-red-proof.json";

const PROVED_KEPT = 200;

const STATE = /^[0-9a-f]{40,64} [0-9a-f]{64}$/;

const stateBin = fileURLToPath(new URL("tree-state-bin.ts", import.meta.url));

// The modules that decide a verdict, so what other ones said is not trusted.
const JUDGING = ["judge.ts", "run.ts", "preload.ts"];

const TREE_FIELDS = ["tree", "root", "scope"] as const;

const CAUGHT_TEXTS = ["root", "judge", "bun", "file", "text", "code", "change", "source", "test", "testSource"] as const;

const CAUGHT_OFFSETS = ["start", "end"] as const;

type ProvedTree = Record<(typeof TREE_FIELDS)[number], string>;

type CaughtEntry = Record<(typeof CAUGHT_TEXTS)[number], string> & Record<(typeof CAUGHT_OFFSETS)[number], number> & Pick<NoticingTest, "name">;

interface RedProofRecord {
  proved: ProvedTree[];
  caught: CaughtEntry[];
}

function isProvedTree(value: unknown): value is ProvedTree {
  return isFields(value) && TREE_FIELDS.every((field) => typeof value[field] === "string");
}

function isCaughtEntry(value: unknown): value is CaughtEntry {
  return (
    isFields(value) &&
    CAUGHT_TEXTS.every((field) => typeof value[field] === "string") &&
    CAUGHT_OFFSETS.every((field) => typeof value[field] === "number") &&
    ["string", "undefined"].includes(typeof value.name)
  );
}

function readRecord(path: string | undefined): RedProofRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path ?? "", "utf-8"));
  } catch {
    // No run has saved yet, or the file is damaged.
  }
  const { proved, caught } = isFields(parsed) ? parsed : {};
  return { proved: Array.isArray(proved) ? proved.filter(isProvedTree) : [], caught: Array.isArray(caught) ? caught.filter(isCaughtEntry) : [] };
}

function digest(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

function digestFile(root: string, file: string): string | undefined {
  try {
    return digest(readFileSync(resolve(root, file)));
  } catch {
    return undefined;
  }
}

function kindOf({ file, text, code, change }: Alteration | CaughtEntry): string {
  // Without its place, because an edit above an alteration moves it.
  return JSON.stringify([file, text, code, change]);
}

function placeOf(tried: Alteration | CaughtEntry): string {
  return JSON.stringify([kindOf(tried), tried.start, tried.end]);
}

function mergeCaught(standing: readonly CaughtEntry[], added: readonly CaughtEntry[], asked: readonly Alteration[]): CaughtEntry[] {
  const byPlace = new Map([...standing, ...added].map((entry) => [placeOf(entry), entry]));
  const places = new Set(asked.map(placeOf));
  // One not caught again where it stands now still needs the entry of where it stood.
  const moved = new Set(asked.filter((alteration) => !byPlace.has(placeOf(alteration))).map(kindOf));
  return [...byPlace.values()].filter((entry) => places.has(placeOf(entry)) || moved.has(kindOf(entry)));
}

async function readState(root: string): Promise<string | undefined> {
  // In a process of its own, because a blocked event loop reads an ended test run as one past its deadline, which counts as noticed.
  const run = runGroup([execPath, stateBin], { cwd: root, env, signal: new AbortController().signal });
  // It rejects where the process cannot start.
  const { output } = await run.catch(() => ({ output: "" }));
  return STATE.exec(output)?.[0];
}

/** Digests the modules that decide a verdict, each as `read` gives it. @internal */
export function digestJudging(read = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf-8")): string {
  return digest(JUDGING.map(read).join("\0"));
}

/** Opens the checkpoint of the gate root `root`, empty outside a work tree; `onProgress` hears once that it stopped saving. @internal */
export async function openCheckpoint(root: string, onProgress: (line: string) => void = () => {}): Promise<Checkpoint> {
  const opened = await readState(root);
  const path = worktreeGitPath(root, RECORD_FILE);
  const judge = digestJudging();
  const isOwn = (entry: CaughtEntry): boolean => entry.root === root && entry.judge === judge;

  let asked: readonly Alteration[] = [];
  let added: { caught: Alteration; by: NoticingTest }[] = [];
  let stopped = false;

  const update = async (change: (record: RedProofRecord) => RedProofRecord): Promise<boolean> => {
    if (stopped || opened === undefined || path === undefined) return false;
    const now = await readState(root);
    stopped = now !== undefined && now !== opened;
    if (stopped) onProgress("saving stopped, because a file was changed, added or removed during the run");
    // A failed read or write says nothing of the tree, so the next save tries again.
    return now === opened && writeRecord(path, change(readRecord(path)));
  };

  const saveCaught = async (): Promise<void> => {
    if (added.length === 0) return;
    // Only what was added before the state is read, digests included, because the tree may change right after it.
    const batch = added;
    added = [];
    const entries = batch.map(({ caught: { file, start, end, text, code, change }, by: { test, name } }) => {
      const digests = { source: digestFile(root, file) ?? "", testSource: digestFile(root, test) ?? "" };
      return { root, judge, bun: version, file, start, end, text, code, change, test, name, ...digests };
    });
    const isSaved = await update(({ proved, caught }) => {
      const others = caught.filter((entry) => entry.root !== root);
      return { proved, caught: [...others, ...mergeCaught(caught.filter(isOwn), entries, asked)] };
    });
    if (!isSaved) added.push(...batch);
  };

  const saveProved = async (scope: string): Promise<void> => {
    const tree = opened?.split(" ")[0] ?? "";
    await update(({ proved, caught }) => {
      const newestFirst = [{ tree, root, scope }, ...proved];
      const distinct = new Map(newestFirst.map((entry) => [JSON.stringify([entry.tree, entry.root, entry.scope]), entry]));
      return { proved: [...distinct.values()].slice(0, PROVED_KEPT), caught };
    });
  };

  let last = Promise.resolve();
  return {
    proved: (scope) => new Set(readRecord(path).proved.flatMap((entry) => (entry.root === root && entry.scope === scope ? [entry.tree] : []))),
    prove: (scope) => (last = last.then(() => saveProved(scope))),
    recall: (alterations) => {
      asked = alterations;
      const own = readRecord(path).caught.filter(isOwn);
      const digests = new Map([...new Set(own.flatMap(({ file, test }) => [file, test]))].map((file) => [file, digestFile(root, file)]));
      const byKind = Map.groupBy(
        own.filter(({ test }) => digests.get(test) !== undefined),
        kindOf,
      );
      return new Map(
        asked.flatMap((alteration) => {
          const distanceOf = (entry: CaughtEntry): number => Math.abs(entry.start - alteration.start);
          const [found] = [...(byKind.get(kindOf(alteration)) ?? [])].sort((a, b) => distanceOf(a) - distanceOf(b));
          if (found === undefined) return [];
          const { bun, source, test, testSource, name } = found;
          const isUnchanged = bun === version && source === digests.get(found.file) && testSource === digests.get(test);
          const kept = isUnchanged && placeOf(found) === placeOf(alteration);
          return [[alteration, { kept, by: { test, name } }] as const];
        }),
      );
    },
    add: (caught, by) => void added.push({ caught, by }),
    save: () => (last = last.then(saveCaught)),
  };
}
