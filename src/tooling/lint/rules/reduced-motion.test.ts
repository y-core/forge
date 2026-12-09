import { describe, expect, it } from "bun:test";

import { attribute, call, literal, other, runRule } from "../lint.fixture.ts";
import { reducedMotion } from "./reduced-motion.ts";

const PREFIX = "[forge-ui-reduced-motion] ";

const detail = (token: string): string =>
  `${PREFIX}\`${token}\` runs whatever the reader has asked for — author it inside \`motion-safe:\` and give \`motion-reduce:\` either the settled state or an opacity fade`;

describe("reduced-motion", () => {
  for (const [text, token] of [
    ["rounded-md bg-muted animate-pulse", "animate-pulse"],
    ["hover:animate-bounce", "hover:animate-bounce"],
    ["max-md:transition-[opacity,visibility]", "max-md:transition-[opacity,visibility]"],
    ["transition-colors duration-200", "transition-colors"],
    ["animate-bounce motion-safe:opacity-50", "animate-bounce"],
    ["animate-spin motion-reduce:transition-none", "animate-spin"],
  ] as const) {
    it(`reports \`${token}\` in \`${text}\``, () => {
      expect(runRule(reducedMotion, attribute("class", literal(text)))).toEqual([detail(token)]);
    });
  }

  for (const text of [
    "rounded-field bg-muted motion-safe:animate-pulse",
    "motion-reduce:animate-none",
    "animate-none",
    "transition-none",
    "max-md:transition-[transform,visibility] motion-reduce:max-md:transition-none",
    "motion-safe:transition-[opacity,translate] motion-reduce:transition-opacity",
    "max-md:transition-[transform,visibility] motion-reduce:max-md:transition-opacity",
    "max-md:transition-[translate,opacity] motion-safe:max-md:translate-x-0 motion-reduce:max-md:opacity-0",
  ]) {
    it(`leaves \`${text}\` alone`, () => {
      expect(runRule(reducedMotion, attribute("class", literal(text)))).toEqual([]);
    });
  }

  it("reads the gate out of a sibling `cn()` argument, which is why it joins the expression", () => {
    expect(runRule(reducedMotion, call("cn", literal("transition"), literal("motion-reduce:transition-none")))).toEqual([]);
  });

  it("reports each distinct token in one expression once", () => {
    expect(runRule(reducedMotion, attribute("class", literal("animate-spin animate-spin animate-pulse")))).toEqual([
      detail("animate-spin"),
      detail("animate-pulse"),
    ]);
  });

  it("leaves a class name mentioned in prose alone", () => {
    expect(runRule(reducedMotion, other("VariableDeclarator", literal("animate-pulse is what the skeleton uses")))).toEqual([]);
  });
});
