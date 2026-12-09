import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type { BuildState } from "./types";

/** Reads the build state from `statePath`, returning an empty state when it is missing or unreadable. @public */
export function loadState(statePath: string): BuildState {
  if (!existsSync(statePath)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(statePath, "utf-8"));
  } catch {
    return {};
  }
  return isBuildState(parsed) ? parsed : {};
}

function isBuildState(value: unknown): value is BuildState {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((hash) => typeof hash === "string");
}

/** Writes the build state to `statePath`. @public */
export function saveState(statePath: string, state: BuildState): void {
  writeFileSync(statePath, JSON.stringify(state, null, 2));
}

/** Whether `key` was last built from a different input than `currentHash`. @public */
export function hasChanged(state: BuildState, key: string, currentHash: string): boolean {
  return state[key] !== currentHash;
}

/** Records that `key` was built from the input `hash`. @public */
export function markBuilt(state: BuildState, key: string, hash: string): void {
  state[key] = hash;
}
