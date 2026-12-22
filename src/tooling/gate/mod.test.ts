import { afterAll, describe, expect, it } from "bun:test";

import { createConsumerInstall, entrySource, optionalPeers, peerSource, TYPECHECK_TIMEOUT } from "../assets/consumer.fixture";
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
