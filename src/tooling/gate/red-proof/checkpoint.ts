import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { env, execPath } from "node:process";
import { fileURLToPath } from "node:url";

import { version } from "bun";

import { worktreeGitPath } from "../../cli/worktree";
import { installedForgeDigest, writeRecord } from "../receipt";
import { runGroup } from "./run";
import type { Checkpoint, JudgedAlteration } from "./types";

const RECORD_FILE = "forge-red-proof.json";

const STATE = /^[0-9a-f]{40,64} [0-9a-f]{64}$/;

const stateBin = fileURLToPath(new URL("tree-state-bin.ts", import.meta.url));

async function readState(root: string): Promise<string | undefined> {
  // In a process of its own, because a blocked event loop reads an ended test run as one past its deadline, which counts as noticed.
  const run = runGroup([execPath, stateBin], { cwd: root, env, signal: new AbortController().signal });
  // It rejects where the process cannot start.
  const { output } = await run.catch(() => ({ output: "" }));
  return STATE.exec(output)?.[0];
}

function digestOf({ alteration, tests }: Pick<JudgedAlteration, "alteration" | "tests">): string {
  const { file, start, end, text } = alteration;
  return createHash("sha256")
    .update(JSON.stringify([file, start, end, text, tests]))
    .digest("hex");
}

function readCaught(path: string, key: Readonly<Record<string, string>>): string[] {
  try {
    const record = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
    const { caught } = record;
    return Object.entries(key).every(([field, value]) => record[field] === value) && Array.isArray(caught) ? caught : [];
  } catch {
    return [];
  }
}

/** Opens the checkpoint of the work tree at `root`, empty unless it was recorded for this exact tree, root, forge and Bun; `onProgress` hears once that it stopped saving. @internal */
export async function openCheckpoint(root: string, onProgress: (line: string) => void = () => {}): Promise<Checkpoint> {
  const opened = await readState(root);
  const path = worktreeGitPath(root, RECORD_FILE);
  if (opened === undefined || path === undefined) return { has: () => false, add: () => {}, save: () => Promise.resolve() };

  const key = { tree: opened.slice(0, opened.indexOf(" ")), root, forge: installedForgeDigest(), bun: version };
  const held = new Set(readCaught(path, key));
  let added: string[] = [];
  let stopped = false;
  const write = async (): Promise<void> => {
    if (stopped || added.length === 0) return;
    // Only what was added before the read, because the tree may change right after it.
    const batch = added;
    added = [];
    const now = await readState(root);
    stopped = now !== undefined && now !== opened;
    if (stopped) {
      onProgress("saving stopped, because a file was changed, added or removed during the run");
      return;
    }
    const caught = [...new Set([...readCaught(path, key), ...batch])];
    // A failed read or write says nothing of the tree, so the next save tries again.
    if (now === undefined || !writeRecord(path, { ...key, caught })) added.push(...batch);
  };
  let last = Promise.resolve();
  return { has: (tried) => held.has(digestOf(tried)), add: (caught) => void added.push(digestOf(caught)), save: () => (last = last.then(write)) };
}
