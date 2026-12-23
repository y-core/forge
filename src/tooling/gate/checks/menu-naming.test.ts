import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

import { gateFixtureRoot } from "./gate.fixture";
import { checkMenuNaming, findTriggeredPopupIds, findTriggerTargets, validateMenuNaming } from "./menu-naming";

const repo = resolve(import.meta.dir, "../../../..");

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const messages = (file: string, source: string) => validateMenuNaming(file, source).flatMap((finding) => finding.detail ?? []);

describe("findTriggeredPopupIds", () => {
  it("reads a literal id from the JSX spelling and from the call spelling alike", () => {
    const source = `<Menu.Popup triggered id='a' coords>x</Menu.Popup>; Menu.Popup({ triggered: true, id: "b", children: rows });`;
    expect(findTriggeredPopupIds(source)).toEqual(["a", "b"]);
  });

  it("passes over a popup named literally, which asserts no trigger at all", () => {
    expect(findTriggeredPopupIds(`<Menu.Popup label='Context actions' id='a'>x</Menu.Popup>`)).toEqual([]);
  });

  it("skips a non-literal id rather than failing it", () => {
    expect(findTriggeredPopupIds(`<Menu.Popup triggered id={id} side='inline-end'>x</Menu.Popup>`)).toEqual([]);
  });

  it("stops at the children, so a nested popup's id is not read as its parent's", () => {
    const source = `<Menu.Popup triggered id='outer'><Menu.Popup triggered id='inner'>x</Menu.Popup></Menu.Popup>`;
    expect(findTriggeredPopupIds(source)).toEqual(["outer", "inner"]);
  });

  it("reads the `id` prop, never a `data-id` written before it", () => {
    expect(findTriggeredPopupIds(`<Menu.Popup triggered data-id='x' id='m'>x</Menu.Popup>`)).toEqual(["m"]);
  });

  it("reads on past the word `children` inside an earlier prop's value, stopping only at a `children` prop", () => {
    const source = `<Menu.Popup aria-label='children list' triggered id='m'>x</Menu.Popup>; Menu.Popup({ label: "children: rows", triggered: true, id: "n" });`;
    expect(findTriggeredPopupIds(source)).toEqual(["m", "n"]);
  });
});

describe("findTriggerTargets", () => {
  it("collects both trigger kinds, in either spelling", () => {
    const source = `<Menu.Trigger for='a'>A</Menu.Trigger>; Menu.SubmenuTrigger({ for: "b", children: "B" });`;
    expect({ literal: [...findTriggerTargets(source).literal].sort(), opaque: findTriggerTargets(source).opaque }).toEqual({
      literal: ["a", "b"],
      opaque: false,
    });
  });

  it("calls a file opaque when a trigger aims through a value rather than a literal", () => {
    expect(findTriggerTargets(`<Menu.Trigger for={id}>A</Menu.Trigger>`).opaque).toBe(true);
  });
});

describe("validateMenuNaming", () => {
  it("fails a triggered popup no trigger in the file targets, naming the id it promised", () => {
    expect(messages("src/ui/gallery/menus.tsx", `<Menu.Popup triggered id='show-context-menu-popup' coords>x</Menu.Popup>`)).toEqual([
      '`triggered` on id "show-context-menu-popup" — nothing in this file renders "show-context-menu-popup-trigger"; use `label` instead',
    ]);
  });

  it("reads past an arrow-function prop to an orphaned popup's `triggered` and id", () => {
    const source = `<Menu.Popup onOpen={() => open()} data-x="a>b" triggered id='m'>x</Menu.Popup>`;

    expect(messages("f.tsx", source)).toEqual(['`triggered` on id "m" — nothing in this file renders "m-trigger"; use `label` instead']);
  });

  it("calls a file opaque when a popup's opening tag never closes, rather than reading on past it", () => {
    expect(findTriggerTargets(`<Menu.Popup triggered id='m' onOpen={() => {`).opaque).toBe(true);
  });

  it("passes a triggered popup whose trigger sits beside it", () => {
    expect(validateMenuNaming("f.tsx", `<Menu.Trigger for='m'>Open</Menu.Trigger><Menu.Popup triggered id='m'>x</Menu.Popup>`)).toEqual([]);
  });

  it("judges nothing in a file whose triggers aim through a value", () => {
    const source = `const t = (id) => Menu.Trigger({ for: id, children: "Open" }); Menu.Popup({ triggered: true, id: "m", children: rows });`;
    expect(validateMenuNaming("f.ts", source)).toEqual([]);
  });

  it("passes a submenu popup reached through a SubmenuTrigger", () => {
    const source = `Menu.SubmenuTrigger({ for: "recent-menu", children: "Recent" }); Menu.Popup({ triggered: true, id: "recent-menu", children: rows });`;
    expect(validateMenuNaming("f.ts", source)).toEqual([]);
  });
});

describe("checkMenuNaming", () => {
  it("refuses to report green over a directory holding no module", () => {
    const root = gateFixtureRoot({ "docs/a.md": "a\n" });
    roots.push(root);
    const outcome = checkMenuNaming({ root, sources: ["docs"] });
    expect({ ok: outcome.ok, message: outcome.findings[0]?.message }).toEqual({
      ok: false,
      message: "`docs` matched no module — refusing to report a green menu-naming gate that scanned nothing",
    });
  });

  it("fails on a `sources` entry naming no directory, even beside one that finds files", () => {
    const outcome = checkMenuNaming({ root: repo, sources: ["src", "no-such-directory"] });
    expect({ ok: outcome.ok, messages: outcome.findings.map((finding) => finding.message) }).toEqual({
      ok: false,
      messages: ["`sources` entry `no-such-directory` names no directory under the root"],
    });
  });

  it("fails on a `sources` entry naming a file, rather than throwing", () => {
    expect(checkMenuNaming({ root: repo, sources: ["src", "package.json"] }).findings.map((finding) => finding.message)).toEqual([
      "`sources` entry `package.json` names no directory under the root",
    ]);
  });

  it("refuses to report green over modules that hold no `triggered` popup, which judges nothing", () => {
    const root = gateFixtureRoot({ "src/menu.tsx": 'export const m = <Menu.Popup id="file" label="File" />;\n' });
    roots.push(root);

    expect(checkMenuNaming({ root, sources: ["src"] }).findings.map((finding) => finding.message)).toEqual([
      "`src` holds no `triggered` menu popup — refusing to report a green menu-naming gate that judged nothing",
    ]);
  });

  it("names a `triggered` popup with a computed id as present but unreadable, never as absent", () => {
    const root = gateFixtureRoot({ "src/menu.tsx": "export const m = (id: string) => <Menu.Popup triggered id={id} />;\n" });
    roots.push(root);

    expect(checkMenuNaming({ root, sources: ["src"] }).findings.map((finding) => finding.message)).toEqual([
      "`src` holds 1 `triggered` menu popup(s), none with a literal `id` and literal triggers the check can read — refusing to report a green menu-naming gate that judged nothing",
    ]);
  });

  it("passes a tree whose `triggered` popups each pair with their trigger, and counts them", () => {
    const root = gateFixtureRoot({
      "src/menu.tsx": 'export const m = <>\n<Menu.Trigger for="file" />\n<Menu.Popup id="file" triggered />\n</>;\n',
    });
    roots.push(root);

    expect(checkMenuNaming({ root, sources: ["src"] })).toEqual({
      ok: true,
      findings: [],
      summary: "1 `triggered` menu popups across 1 modules each pair with their trigger.",
    });
  });
});
