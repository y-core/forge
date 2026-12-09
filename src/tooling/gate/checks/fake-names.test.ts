import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { checkFakeNames, findMisnamedFakes } from "./fake-names";
import { gateFixtureRoot } from "./gate.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const names = (source: string) => findMisnamedFakes(source).map(({ name }) => name);

describe("findMisnamedFakes()", () => {
  it("reports a function named as a fake, mock or stub maker, in any spelling, at any depth", () => {
    const source = [
      "function fakeFetch() {}",
      "const stubSharp = () => ({});",
      "  const mockClock = async function () {};",
      "function makeKvStub() {}",
      "const loadFakeWrangler = (dir: string) => dir;",
      "function createMockStore() {}",
    ].join("\n");

    expect(names(source)).toEqual(["fakeFetch", "stubSharp", "mockClock", "makeKvStub", "loadFakeWrangler", "createMockStore"]);
  });

  it("passes a `createFake` factory, a value a factory returned, and a name that only contains the letters", () => {
    const source = [
      "function createFakeKV() {}",
      "const fakeKv = createFakeKV();",
      "function stubbornRetry() {}",
      "function restub() {}",
      "// function fakeFetch() {}",
    ].join("\n");

    expect(names(source)).toEqual([]);
  });
});

describe("checkFakeNames()", () => {
  it("judges specs and fixtures, and leaves shipped modules to the rest of the gate", () => {
    const root = gateFixtureRoot(
      {
        "src/a.test.ts": "function fakeFetch() {}\n",
        "src/b.fixture.ts": "export function stubDb() {}\n",
        "src/c.ts": "export function fakeTime() {}\n",
      },
      "forge-fake-names-",
    );
    roots.push(root);
    const result = checkFakeNames({ root, sources: ["src"] });

    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["src/a.test.ts", "`fakeFetch` makes a test fake — name it `createFake…`"],
      ["src/b.fixture.ts", "`stubDb` makes a test fake — name it `createFake…`"],
      [undefined, "A test fake is made by a `createFake`-prefixed factory, so a reader tells a fake from the real thing by its name."],
    ]);
  });

  it("refuses a walk that matched no spec or fixture", () => {
    const root = gateFixtureRoot({ "src/c.ts": "" }, "forge-fake-names-");
    roots.push(root);

    expect(checkFakeNames({ root, sources: ["src"] }).ok).toBe(false);
  });
});
