import { describe, expect, it } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadState, saveState } from "./state";

function makeTmpDir(label: string): string {
  const dir = join(tmpdir(), `forge-state-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe("loadState()", () => {
  it("returns an empty object when the state file does not exist", () => {
    const dir = makeTmpDir("missing");
    try {
      expect(loadState(join(dir, "state.json"))).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns an empty object when the state file is malformed JSON", () => {
    const dir = makeTmpDir("malformed");
    try {
      const statePath = join(dir, "state.json");
      writeFileSync(statePath, "{ not: valid json");
      expect(loadState(statePath)).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const text of ["null", "42", "[]", '"state"', '{ "css/main.css": 1 }']) {
    it(`returns an empty object when the state file holds ${text}`, () => {
      const dir = makeTmpDir("shape");
      try {
        const statePath = join(dir, "state.json");
        writeFileSync(statePath, text);
        expect(loadState(statePath)).toEqual({});
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it("parses a previously written state file", () => {
    const dir = makeTmpDir("parse");
    try {
      const statePath = join(dir, "state.json");
      writeFileSync(statePath, JSON.stringify({ "app.css": "abc123" }));
      expect(loadState(statePath)).toEqual({ "app.css": "abc123" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("saveState() / loadState() round-trip", () => {
  it("persists state that loadState reads back identically", () => {
    const dir = makeTmpDir("roundtrip");
    try {
      const statePath = join(dir, "state.json");
      const state = { "app.css": "hash1", "main.js": "hash2" };
      saveState(statePath, state);
      expect(loadState(statePath)).toEqual(state);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
