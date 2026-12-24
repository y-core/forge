import { describe, expect, test } from "bun:test";

import { isScriptBoost } from "./hx-config";

describe("isScriptBoost", () => {
  test("finds a script string wherever htmx's config syntax can carry one", () => {
    const scripted = [
      'confirm:"js:alert(1)"',
      "confirm:'javascript:alert(1)'",
      "confirm:js:alert(1)",
      "swap:outerHTML, confirm:JS:alert(1)",
      'request.action:"js:alert(1)"',
      '{"confirm":"js:alert(1)"}',
      '{"request":{"action":"\\u006as:alert(1)"}}',
      "confirm:'\"\\u006as:alert(1)\"'",
      'confirm:"j{}s:alert(1)"',
      "confirm:<js:alert(1)/>",
      "swap:outerHTML, confirm:<js:alert(1) / 2/>",
    ];
    expect(scripted.filter((value) => !isScriptBoost(value))).toEqual([]);
  });

  test("passes a config that carries no script, a scheme named after a value's start included", () => {
    const plain = [
      "true",
      "false",
      "swap:outerHTML target:#main",
      'confirm:"Leave js: notes?"',
      '{"swap":"innerHTML"}',
      "{not json",
      "target:<form js:x/>",
      '{"swap":null}',
    ];
    expect(plain.filter((value) => isScriptBoost(value))).toEqual([]);
  });
});
