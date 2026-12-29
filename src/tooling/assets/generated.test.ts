import { describe, expect, it } from "bun:test";

import { BUILD_HEADER, FACES_HEADER, isBuiltAssetModule, isTypesOnlyAssetModule, TYPES_HEADER } from "./generated";

describe("isBuiltAssetModule and isTypesOnlyAssetModule", () => {
  const cases: { name: string; source: string; built: boolean; typesOnly: boolean }[] = [
    { name: "a built assets module", source: `${BUILD_HEADER}\nx;\n`, built: true, typesOnly: false },
    { name: "a faces module", source: `${FACES_HEADER}\nx;\n`, built: true, typesOnly: false },
    { name: "a types-only assets module", source: `${TYPES_HEADER}\nx;\n`, built: false, typesOnly: true },
    { name: "a header below the first line", source: `x;\n${BUILD_HEADER}\n${TYPES_HEADER}\n`, built: false, typesOnly: false },
    { name: "an empty file", source: "", built: false, typesOnly: false },
  ];

  for (const { name, source, built, typesOnly } of cases) {
    it(`reads ${name}`, () => {
      expect([isBuiltAssetModule(source), isTypesOnlyAssetModule(source)]).toEqual([built, typesOnly]);
    });
  }
});
