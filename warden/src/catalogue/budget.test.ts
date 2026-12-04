import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";

import { DEFAULT_APPS_ROOT } from "../cli/bench";
import { discover } from "../corpus/source";
import { build } from "../index/build";
import { openDatabase } from "../index/db";
import { MAP_TOKENS, tokensOf } from "../mcp/truncate";
import { WARDEN_ROOT } from "../paths";
import type { Kind } from "../types";
import { renderMap } from "./render";

const ROOT = resolve(WARDEN_ROOT, "..");

/** The map forge's own index serves in `kind`'s tree, measured; an `apps` tree reads forge's documents as a dependency. */
function measured(kind: Kind): string {
  const sources = kind === "libs" ? discover(ROOT, "libs") : discover(resolve(ROOT, DEFAULT_APPS_ROOT), "apps", { dependencyRoot: ROOT });
  const db = openDatabase(":memory:");
  try {
    build(db, sources, "test", undefined, new Map());
    const map = renderMap(db);
    const tokens = tokensOf(map);
    return tokens <= MAP_TOKENS
      ? "within budget"
      : `the ${kind} map is ${map.length.toLocaleString()} characters, ~${tokens.toLocaleString()} tokens — over its ${MAP_TOKENS.toLocaleString()}-token budget`;
  } finally {
    db.close();
  }
}

// The map is the one response meant to be read whole; one that outgrows its cap is cut short with
// the documents at its end missing, and no question asked of those is answered from it.
describe("the map's budget", () => {
  it("holds for forge's own index", () => {
    expect(measured("libs")).toBe("within budget");
  });

  it("holds for an application reading forge's documents as a dependency", () => {
    expect(measured("apps")).toBe("within budget");
  });
});
