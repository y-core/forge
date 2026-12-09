import { describe, expect, it } from "bun:test";

import { resourceTypes } from "../types";
import type { WranglerConfig } from "../types";
import { genKinds, RESOURCE_KINDS, syncKinds } from "./kinds";

const WRITE_BACK_KINDS = ["kv_namespaces", "d1_databases", "r2_buckets", "queues"];

function baseConfig(): WranglerConfig {
  return {
    name: "app",
    main: "src/index.ts",
    vars: { MODE: "x" },
    kv_namespaces: [{ binding: "OLD_KV" }],
    d1_databases: [{ binding: "OLD_DB" }],
    r2_buckets: [{ binding: "OLD_R2" }],
    queues: { producers: [{ binding: "OLD_Q" }], consumers: [{ queue: "jobs" }] },
  };
}

function mergeFor(key: string): NonNullable<(typeof syncKinds)[number]["sync"]["merge"]> {
  const merge = syncKinds.find((kind) => kind.key === key)?.sync.merge;
  if (merge === undefined) throw new Error(`no merge for ${key}`);
  return merge;
}

describe("RESOURCE_KINDS", () => {
  it("names each key once", () => {
    const keys = RESOURCE_KINDS.map((kind) => kind.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("gives every kind a sync part, a gen part or both, and no gen part to a sync-only kind", () => {
    for (const kind of RESOURCE_KINDS) expect("sync" in kind || "gen" in kind).toBe(true);
    const syncOnly = RESOURCE_KINDS.filter((kind) => !("gen" in kind)).map((kind) => kind.key);
    expect(syncOnly).toEqual(["vars", "secrets", "build_vars", "build_commands"]);
  });

  it("numbers the gen kinds 0..n-1, each once, and lists them in that order", () => {
    expect(genKinds.map((kind) => kind.gen.order)).toEqual(genKinds.map((_, index) => index));
  });

  it("derives RESOURCE_TYPES from the rows with a sync part, in table order", () => {
    expect([...resourceTypes]).toEqual(RESOURCE_KINDS.filter((kind) => "sync" in kind).map((kind) => kind.key));
  });

  it("gives a merge only to the kinds whose server-assigned id is written back", () => {
    const withMerge = syncKinds.filter((kind) => kind.sync.merge !== undefined).map((kind) => kind.key);
    expect(withMerge).toEqual(WRITE_BACK_KINDS);
  });

  it.each(["kv_namespaces", "d1_databases", "r2_buckets"])("merges %s entries into its own key and leaves the rest untouched", (key) => {
    const config = baseConfig();
    const entries = [{ binding: "NEW", id: "1" }];
    expect(mergeFor(key)(config, entries)).toEqual({ ...baseConfig(), [key]: entries });
    expect(config).toEqual(baseConfig());
  });

  it("replaces queue producers and keeps the queue consumers", () => {
    const entries = [{ binding: "NEW_Q", queue: "q" }];
    expect(mergeFor("queues")(baseConfig(), entries)).toEqual({ ...baseConfig(), queues: { producers: entries, consumers: [{ queue: "jobs" }] } });
  });
});
