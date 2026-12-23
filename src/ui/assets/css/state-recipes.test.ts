import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";

import { deriveUtilitySignature } from "../../../tooling/gate/checks/class-groups-parse";
import { loadDesignSystem } from "../../../tooling/gate/checks/design-system";

const system = loadDesignSystem(resolve(import.meta.dir, "tailwind.css"));

const compile = async (candidate: string): Promise<string> => {
  const [css] = (await system).candidatesToCss([candidate]);
  if (typeof css !== "string") throw new Error(`\`${candidate}\` compiles to nothing`);
  return css;
};

const firstSelector = (css: string): string => css.slice(0, css.indexOf(" {"));

const nestedSelectors = (css: string): string[] =>
  css
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("&") && line.endsWith(" {"))
    .map((line) => line.slice(0, -" {".length));

describe("the state recipes reach a wrapped control through :has()", () => {
  for (const [utility, selector] of [
    ["state-busy", '.state-busy:is([aria-busy="true"], [data-busy], :has([aria-busy="true"]), :has([data-busy]))'],
    ["state-invalid", '.state-invalid[aria-invalid="true"], .state-invalid[data-invalid], .state-invalid:has([aria-invalid="true"])'],
    [
      "state-disabled",
      '.state-disabled:is(:disabled, [aria-disabled="true"], :has(:disabled), :has( > [aria-disabled="true"])), fieldset:disabled .state-disabled',
    ],
  ] as const) {
    it(`${utility} matches its own element and a descendant carrying the state`, async () => {
      expect(firstSelector(await compile(utility))).toBe(selector);
    });
  }
});

describe("the @utility recipes claim the scope they paint at", () => {
  const signatureOf = async (utility: string): Promise<string> => deriveUtilitySignature((await system).candidatesToAst([utility])[0] ?? []);

  for (const [utility, expected] of [
    ["border-field", "border-width"],
    [
      "field-chrome",
      "background-color,border-color,border-radius,border-width,color,color@&::placeholder,font-size,height,line-height,padding-inline,width",
    ],
    ["otp-cells", "background-image,background-position,background-repeat,background-size,max-width,min-width,width"],
    ["otp-editor", "box-sizing,letter-spacing,padding-inline,width"],
  ] as const) {
    it(`${utility} paints its whole signature unconditionally, so the claim is honest`, async () => {
      expect(await signatureOf(utility)).toBe(expected);
      expect(firstSelector(await compile(utility))).toBe(`.${utility}`);
    });
  }

  for (const [utility, ring, nested] of [
    [
      "focus-ring",
      "--tw-inset-ring-color@&:focus-visible|&:has(:focus-visible),--tw-inset-ring-color@@supports (hanging-punctuation: first) and (-webkit-hyphens: none);&:has(:focus),--tw-inset-ring-shadow@&:focus-visible|&:has(:focus-visible),--tw-inset-ring-shadow@@supports (hanging-punctuation: first) and (-webkit-hyphens: none);&:has(:focus),--tw-outline-style,box-shadow@&:focus-visible|&:has(:focus-visible),box-shadow@@supports (hanging-punctuation: first) and (-webkit-hyphens: none);&:has(:focus),outline-offset@&:focus-visible|&:has(:focus-visible),outline-offset@@supports (hanging-punctuation: first) and (-webkit-hyphens: none);&:has(:focus),outline-style,outline@&:focus-visible|&:has(:focus-visible),outline@@supports (hanging-punctuation: first) and (-webkit-hyphens: none);&:has(:focus)",
      ["&:focus-visible, &:has(:focus-visible)", "&:has(:focus)"],
    ],
    [
      "focus-ring-outset",
      "--tw-outline-style,--tw-ring-color@&:focus-visible|&:has(:focus-visible),--tw-ring-shadow@&:focus-visible|&:has(:focus-visible),box-shadow@&:focus-visible|&:has(:focus-visible),outline-style,outline@&:focus-visible|&:has(:focus-visible)",
      ["&:focus-visible, &:has(:focus-visible)"],
    ],
  ] as const) {
    it(`${utility} writes its ring only under :focus-visible, which is what makes it a near miss`, async () => {
      expect(await signatureOf(utility)).toBe(ring);
      expect(nestedSelectors(await compile(utility))).toEqual(nested);
    });
  }
});
