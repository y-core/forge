import { describe, expect, it } from "bun:test";

import type { KVNamespace } from "./types";

type Exactly<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

interface Settings {
  theme: string;
}

// Never called: each body is checked by the compiler, so a missing overload fails typecheck.
const readJson = (kv: KVNamespace, id: string) => kv.get<Settings>(id, "json");
const readJsonUntyped = (kv: KVNamespace, id: string) => kv.get(id, "json");
const readStream = (kv: KVNamespace, id: string) => kv.get(id, { type: "stream" });
const readJsonWithMetadata = (kv: KVNamespace, id: string) => kv.getWithMetadata<Settings, { v: number }>(id, "json");

describe("KVNamespace.get", () => {
  it('resolves kv.get(id, "json") to the requested value type or null', () => {
    const typed: Exactly<ReturnType<typeof readJson>, Promise<Settings | null>> = true;
    const untyped: Exactly<ReturnType<typeof readJsonUntyped>, Promise<unknown>> = true;

    expect([typed, untyped]).toEqual([true, true]);
  });

  it("resolves a stream read to a ReadableStream or null", () => {
    const stream: Exactly<ReturnType<typeof readStream>, Promise<ReadableStream | null>> = true;

    expect(stream).toBe(true);
  });
});

describe("KVNamespace.getWithMetadata", () => {
  it("types the json value and the metadata independently", () => {
    const entry: Exactly<ReturnType<typeof readJsonWithMetadata>, Promise<{ value: Settings | null; metadata: { v: number } | null }>> = true;

    expect(entry).toBe(true);
  });
});
