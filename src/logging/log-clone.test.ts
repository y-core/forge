import { describe, expect, it } from "bun:test";

import { cloneLogValue, LOG_REDACTED } from "./log-clone";
import { logReplacer } from "./log-value";
import type { LogKeyVerdict } from "./types";

const keepEveryKey = (): LogKeyVerdict => "keep";

function verdicts(map: Record<string, LogKeyVerdict>): (key: string) => LogKeyVerdict {
  return (key) => map[key] ?? "keep";
}

describe("cloneLogValue — JSON-stable shapes", () => {
  it("renders a Date as its ISO instant", () => {
    expect(cloneLogValue({ at: new Date("2026-05-31T10:00:00.000Z") }, keepEveryKey)).toStrictEqual({ at: "2026-05-31T10:00:00.000Z" });
  });

  it("renders a BigInt as its digits wherever one sits, so JSON.stringify never throws on the record", () => {
    const cloned = cloneLogValue({ rows: 5n, list: [6n], map: new Map([[7n, 8n]]), set: new Set([9n]), json: { toJSON: () => 10n } }, keepEveryKey);
    expect(cloned).toStrictEqual({
      rows: "5",
      list: ["6"],
      map: { type: "Map", entries: [["7", "8"]] },
      set: { type: "Set", values: ["9"] },
      json: "10",
    });
    expect(cloneLogValue(11n, keepEveryKey)).toBe("11");
  });

  it("renders an invalid Date as null rather than throwing on the log path", () => {
    expect(cloneLogValue({ at: new Date("nonsense") }, keepEveryKey)).toStrictEqual({ at: null });
  });

  it("narrows a URL to origin and path, dropping the query a toJSON would have kept", () => {
    expect(cloneLogValue({ to: new URL("https://app.example.com/reset?token=SECRET#f") }, keepEveryKey)).toStrictEqual({
      to: "https://app.example.com/reset",
    });
  });

  it("narrows a URL string under a URL key and leaves one under `to` as written", () => {
    expect(cloneLogValue({ url: "https://a.example/x?k=SECRET", to: "https://a.example/x?k=keep" }, keepEveryKey)).toStrictEqual({
      url: "https://a.example/x",
      to: "https://a.example/x?k=keep",
    });
  });

  it("narrows the URL string a value's toJSON returns under a URL key", () => {
    const href = { toJSON: () => "https://a.example/x?k=SECRET" };
    expect(cloneLogValue({ href }, keepEveryKey)).toStrictEqual({ href: "https://a.example/x" });
  });

  it("logs URL strings and URLs as the console replacer does", () => {
    const fixture = {
      url: "https://a.example/one?k=SECRET",
      nested: { referer: "https://b.example/two#f" },
      to: new URL("https://c.example/three?k=SECRET"),
      location: "/login?next=1",
      redirectUrl: "//cdn.example:8443/x?t=1",
      hrefs: ["https://d.example/four?k=SECRET", "/a/b#f", new URL("https://e.example/five#f"), 7, ["//f.example/six?t=1"]],
    };
    const expected = {
      url: "https://a.example/one",
      nested: { referer: "https://b.example/two" },
      to: "https://c.example/three",
      location: "/login",
      redirectUrl: "//cdn.example:8443/x",
      hrefs: ["https://d.example/four", "/a/b", "https://e.example/five", 7, ["//f.example/six"]],
    };
    expect(cloneLogValue(fixture, keepEveryKey)).toStrictEqual(expected);
    expect(JSON.parse(JSON.stringify(fixture, logReplacer))).toStrictEqual(expected);
  });

  it("narrows a URL two arrays deep and leaves an object in a URL array to its own keys, as the console replacer does", () => {
    const fixture = { urls: [[new URL("https://a.example/x?k=SECRET")], { note: "https://b.example/y?k=keep", url: "/a?b=1" }] };
    const expected = { urls: [["https://a.example/x"], { note: "https://b.example/y?k=keep", url: "/a" }] };
    expect(cloneLogValue(fixture, keepEveryKey)).toStrictEqual(expected);
    expect(JSON.parse(JSON.stringify(fixture, logReplacer))).toStrictEqual(expected);
  });

  it("narrows the URL string an array item's toJSON returns under a URL key, as the console replacer does", () => {
    const fixture = { hrefs: [{ toJSON: () => "https://a.example/x?k=SECRET" }, [{ toJSON: () => "/a?t=1" }]] };
    const expected = { hrefs: ["https://a.example/x", ["/a"]] };
    expect(cloneLogValue(fixture, keepEveryKey)).toStrictEqual(expected);
    expect(JSON.parse(JSON.stringify(fixture, logReplacer))).toStrictEqual(expected);
  });

  it("narrows the URL array a value's toJSON returns under a URL key", () => {
    const urls = { toJSON: () => ["https://a.example/x?k=SECRET", "/a?b=1"] };
    expect(cloneLogValue({ urls }, keepEveryKey)).toStrictEqual({ urls: ["https://a.example/x", "/a"] });
  });

  it("tags a Map and a Set with their payload", () => {
    expect(cloneLogValue({ m: new Map([["a", 1]]), s: new Set(["x"]) }, keepEveryKey)).toStrictEqual({
      m: { type: "Map", entries: [["a", 1]] },
      s: { type: "Set", values: ["x"] },
    });
  });

  it("marks a reference that reappears on its own path as circular", () => {
    const node: Record<string, unknown> = { id: 1 };
    node.self = node;
    expect(cloneLogValue(node, keepEveryKey)).toStrictEqual({ id: 1, self: "[circular]" });
  });

  it("keeps a repeated sibling reference, which is not a cycle", () => {
    const shared = { id: 1 };
    expect(cloneLogValue({ a: shared, b: shared }, keepEveryKey)).toStrictEqual({ a: { id: 1 }, b: { id: 1 } });
  });

  it("honors a value's own toJSON and then walks the result", () => {
    const holder = { toJSON: () => ({ at: new Date("2026-05-31T10:00:00.000Z") }) };
    expect(cloneLogValue({ holder }, keepEveryKey)).toStrictEqual({ holder: { at: "2026-05-31T10:00:00.000Z" } });
  });

  it("leaves the input untouched", () => {
    const input = { secret: "live", nested: { secret: "live" } };
    cloneLogValue(input, () => "mask");
    expect(input).toStrictEqual({ secret: "live", nested: { secret: "live" } });
  });
});

describe("cloneLogValue — the per-key verdict", () => {
  it("replaces a masked key's value with the fixed literal", () => {
    expect(cloneLogValue({ a: "live", b: "kept" }, verdicts({ a: "mask" }))).toStrictEqual({ a: LOG_REDACTED, b: "kept" });
  });

  it("masks a URL key's string rather than narrowing it", () => {
    expect(cloneLogValue({ url: "https://a.example/x?k=SECRET" }, verdicts({ url: "mask" }))).toStrictEqual({ url: LOG_REDACTED });
  });

  it("masks a URL array rather than narrowing it", () => {
    expect(cloneLogValue({ urls: ["https://a.example/x?k=SECRET"] }, verdicts({ urls: "mask" }))).toStrictEqual({ urls: LOG_REDACTED });
  });

  it("drops a removed key entirely rather than leaving it undefined", () => {
    const cloned = cloneLogValue({ a: "live", b: "kept" }, verdicts({ a: "remove" })) as Record<string, unknown>;
    expect("a" in cloned).toBe(false);
    expect(cloned).toStrictEqual({ b: "kept" });
  });

  it("applies the verdict at every depth, not only the top level", () => {
    expect(cloneLogValue({ user: { a: "live" } }, verdicts({ a: "mask" }))).toStrictEqual({ user: { a: LOG_REDACTED } });
  });

  it("masks a whole subtree when the key holding it matches", () => {
    expect(cloneLogValue({ a: { deep: [1, 2] } }, verdicts({ a: "mask" }))).toStrictEqual({ a: LOG_REDACTED });
  });

  it("reaches a key inside an array element", () => {
    expect(cloneLogValue({ users: [{ a: "live" }] }, verdicts({ a: "mask" }))).toStrictEqual({ users: [{ a: LOG_REDACTED }] });
  });

  it("reaches a key inside a Set's value", () => {
    expect(cloneLogValue({ users: new Set([{ a: "live" }]) }, verdicts({ a: "mask" }))).toStrictEqual({
      users: { type: "Set", values: [{ a: LOG_REDACTED }] },
    });
  });

  it("applies the verdict to a Map's string keys, masking or removing the entry", () => {
    const m = new Map([
      ["a", "live"],
      ["b", "gone"],
      ["c", "kept"],
    ]);
    expect(cloneLogValue({ m }, verdicts({ a: "mask", b: "remove" }))).toStrictEqual({
      m: {
        type: "Map",
        entries: [
          ["a", LOG_REDACTED],
          ["c", "kept"],
        ],
      },
    });
  });

  it("walks a Map's non-string key as a value, without consulting the verdict", () => {
    expect(cloneLogValue({ m: new Map([[1, "live"]]) }, verdicts({ "1": "mask" }))).toStrictEqual({ m: { type: "Map", entries: [[1, "live"]] } });
  });

  it("applies the verdict to a toJSON result's keys", () => {
    const failure = { toJSON: () => ({ message: "boom", a: "live" }) };
    expect(cloneLogValue({ failure }, verdicts({ a: "remove" }))).toStrictEqual({ failure: { message: "boom" } });
  });

  it("masks rather than recursing into a cyclic value whose key matches", () => {
    const node: Record<string, unknown> = { id: 1 };
    node.self = node;
    expect(cloneLogValue({ a: node }, verdicts({ a: "mask" }))).toStrictEqual({ a: LOG_REDACTED });
  });
});
