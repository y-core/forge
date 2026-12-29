import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createConsumerInstall, entrySource, optionalPeers, peerSource, TYPECHECK_TIMEOUT } from "../assets/consumer.fixture";
import { gateFixtureRoot } from "./checks/gate.fixture";
import * as gate from "./mod";

const consumer = createConsumerInstall("forge-gate-consumer");

afterAll(() => {
  consumer.dispose();
});

describe("the tooling/gate entry, type-checked by a consumer with no optional peer installed", () => {
  it(
    "cannot resolve any optional peer, so a clean check is not one the peers made",
    () => {
      const { status, output } = consumer.typecheck(peerSource(optionalPeers));
      expect(status).not.toBe(0);
      for (const peer of optionalPeers) expect(output).toContain(`Cannot find module '${peer}'`);
    },
    TYPECHECK_TIMEOUT,
  );

  it(
    "type-checks clean",
    () => {
      const { status, output } = consumer.typecheck(entrySource("tooling/gate"));
      expect(output).not.toContain("error TS");
      expect(status).toBe(0);
    },
    TYPECHECK_TIMEOUT,
  );
});

describe("the tooling/gate barrel", () => {
  it("publishes none of the helpers the checks compose internally", () => {
    const internal = [
      "SHORTHAND_CLOSURE",
      "expandGroupProperties",
      "exportNamesFromLine",
      "renderTableRow",
      "canonicalizeModuleSource",
      "convertFileUrlToPath",
      "isModernCssSuppressed",
      "findAspectRatioPadding",
      "validateNoEnumeration",
      "diffEdgeModules",
      "isClassAnchor",
    ];

    expect(internal.filter((name) => Object.hasOwn(gate, name))).toEqual([]);
  });

  it("publishes neither the color math `ui/contracts/theme` owns nor forge's own ICC module check", () => {
    const unpublished = ["computeContrastRatio", "computeRelativeLuminance", "checkIccProfile", "renderIccModule", "createIccProfileStep"];

    expect(unpublished.filter((name) => Object.hasOwn(gate, name))).toEqual([]);
  });
});

describe("the tooling/gate entry, as a process loads it", () => {
  const PROBE = `import { createRequire } from "node:module";
const entry = await import(process.argv[2]);
const loaded = Object.keys(createRequire(import.meta.url).cache);
console.log(JSON.stringify({
  publishes: ["checkQueryBudget", "createQueryBudgetStep"].filter((name) => typeof entry[name] === "function"),
  wrangler: loaded.some((path) => path.includes("/node_modules/wrangler/")),
}));
`;
  const loading = (entry: string): unknown => {
    const root = gateFixtureRoot({ "probe.ts": PROBE }, "forge-gate-load-");
    try {
      const { stdout, stderr } = spawnSync("bun", [join(root, "probe.ts"), resolve(import.meta.dir, entry)], { encoding: "utf-8" });
      const line = stdout.trim().split("\n").at(-1) ?? "";
      if (!line.startsWith("{")) throw new Error(stderr);
      return JSON.parse(line);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it("publishes the query-budget check and its builder without loading `wrangler`, and neither does `testing/d1`", () => {
    const wrangler = fileURLToPath(import.meta.resolve("wrangler"));
    expect([loading("mod.ts"), loading("../../testing/d1/mod.ts"), loading(wrangler)]).toEqual([
      { publishes: ["checkQueryBudget", "createQueryBudgetStep"], wrangler: false },
      { publishes: [], wrangler: false },
      { publishes: [], wrangler: true },
    ]);
  });
});
