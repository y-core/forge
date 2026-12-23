/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { FC } from "../render/jsx/types";
import { barrelComponents } from "../testing/coverage/components";
import { render } from "../testing/render";
import { ISLAND_STATE_ATTR } from "./contracts/island-contract";
import { STATE_ATTRS } from "./contracts/state-attrs";
import { PRESENTATION_ATTRS } from "./contracts/vocabulary";
import { WIRING_ATTRS, WIRING_PREFIXES } from "./contracts/wiring-attrs.fixture";
import * as controls from "./controls/mod";
import { createIcon } from "./core/icon";
import * as core from "./core/mod";
import { createFieldAttr } from "./server/field-attr";

const icon = createIcon("/sprite.svg", { "icon-chevron-down": "0 0 16 16", "icon-spinner": "0 0 16 16" });

// Deliberately ugly: every character in TESTING.md §3a's encoding map that is legal in an attribute value.
const PROBE_RAW = `R&D's "n" <x>`;
const PROBE_ESCAPED = "R&amp;D&#39;s &quot;n&quot; &lt;x&gt;";
const LABEL_RAW = `R&D's`;
const LABEL_ESCAPED = "R&amp;D&#39;s";

const CALLER_CLASS = "p-99";

const STATE_OVERRIDE = "caller-wins";

const MESSAGE_INVALID = { invalid: undefined, error: "x" };

const BIND_FIELD = "b";

const fieldAttr = Object.keys(createFieldAttr(BIND_FIELD))[0] as string;

interface Participant {
  readonly props?: Record<string, unknown>;
  readonly stateProps?: Record<string, unknown>;
  readonly slot: string;
  readonly classSlot?: string;
  readonly split?: string;
  readonly stateAttr?: string;
  readonly noForward?: string;
}

const CORE_PARTICIPANTS: Record<string, Participant> = {
  Accordion: { slot: "accordion" },
  Alert: { slot: "alert" },
  Announcer: { slot: "announcer" },
  Avatar: { slot: "avatar" },
  Badge: { slot: "badge" },
  Breadcrumbs: { slot: "breadcrumbs" },
  Button: { slot: "button" },
  Card: { slot: "card" },
  Carousel: { slot: "carousel" },
  CheckboxGroup: { props: { name: "cg" }, stateProps: MESSAGE_INVALID, slot: "checkbox-group", stateAttr: "data-orientation" },
  Collapsible: { slot: "collapsible" },
  CopyButton: { props: { value: "JBSWY3DPEHPK3PXP" }, slot: "copy-button" },
  Dialog: { props: { id: "d1" }, slot: "dialog" },
  DownloadButton: { props: { value: "AAAA-BBBB", filename: "codes.txt" }, slot: "download-button" },
  Drawer: { props: { id: "dr1" }, slot: "drawer", stateAttr: "data-side" },
  EmptyState: { slot: "empty-state" },
  Field: { props: { label: "L" }, slot: "field-stack", stateAttr: "data-orientation" },
  FileInput: { slot: "file-input" },
  Filter: { slot: "filter" },
  Form: { slot: "form" },
  FormField: { props: { name: "ff" }, slot: "field", stateAttr: "data-orientation" },
  Icon: { props: { symbol: "x" }, slot: "icon", noForward: "closed prop list — see IconProps" },
  Indicator: { slot: "indicator" },
  Input: { slot: "input" },
  Join: { slot: "join", stateAttr: "data-orientation" },
  Kbd: { slot: "kbd" },
  Label: { slot: "label" },
  Link: { slot: "link" },
  Menu: { slot: "menu" },
  Meter: { slot: "meter" },
  NumberField: { slot: "number-field" },
  OtpInput: {
    slot: "otp-input",
    classSlot: "otp-input-wrapper",
    split: "the root is the frame that paints the cells; props reach the native field laid onto it",
  },
  Pagination: { slot: "pagination" },
  Popover: { slot: "popover" },
  PrintButton: { slot: "print-button" },
  Progress: { slot: "progress" },
  QrCode: { props: { value: "otpauth://totp/A?secret=AB", label: "Setup code" }, slot: "qr-code" },
  RadioGroup: { props: { name: "rg" }, stateProps: MESSAGE_INVALID, slot: "radio-group", stateAttr: "data-orientation" },
  ScrollArea: { slot: "scroll-area" },
  Select: {
    props: { icon },
    slot: "select",
    classSlot: "select-wrapper",
    split: "the root is the wrapper the chevron is positioned against; props reach the native select",
  },
  Separator: { slot: "separator" },
  Skeleton: { slot: "skeleton" },
  Slider: { slot: "slider" },
  Spinner: { props: { icon }, slot: "spinner" },
  Stack: { slot: "stack" },
  Stat: { slot: "stat" },
  Status: { props: { label: "S" }, slot: "status" },
  Steps: { slot: "steps" },
  Switch: {
    slot: "switch-input",
    classSlot: "switch",
    split: "the root is the label carrying the track and thumb; props reach the sr-only checkbox the `peer-*` rules key off",
  },
  Table: { slot: "table" },
  Tabs: { slot: "tabs", stateAttr: "data-orientation" },
  Timeline: { slot: "timeline", stateAttr: "data-orientation" },
  Textarea: { slot: "textarea" },
  Toast: { slot: "toast" },
  Toggle: {
    slot: "toggle-input",
    classSlot: "toggle",
    split: "same shape as Switch: the root is the label, props reach the sr-only checkbox inside it",
  },
  ToggleGroup: { slot: "toggle-group", stateAttr: "data-orientation" },
  Toolbar: { slot: "toolbar", stateAttr: "data-orientation" },
  Tooltip: { slot: "tooltip" },
  Turnstile: { props: { siteKey: "sk" }, slot: "turnstile" },
};

const CONTROL_PARTICIPANTS: Record<string, Participant> = {
  CheckboxGroup: { props: { name: "cg" }, stateProps: MESSAGE_INVALID, slot: "checkbox-group", stateAttr: "data-orientation" },
  FileInput: { props: { bind: BIND_FIELD }, slot: "file-input" },
  Input: { props: { bind: BIND_FIELD }, slot: "input" },
  NumberField: { slot: "number-field" },
  OtpInput: {
    props: { bind: BIND_FIELD },
    slot: "otp-input",
    classSlot: "otp-input-wrapper",
    split: "the root is the frame that paints the cells; props reach the native field laid onto it",
  },
  RadioGroup: { props: { name: "rg" }, stateProps: MESSAGE_INVALID, slot: "radio-group", stateAttr: "data-orientation" },
  Select: {
    props: { bind: BIND_FIELD, icon },
    slot: "select",
    classSlot: "select-wrapper",
    split: "the root is the wrapper the chevron is positioned against; props reach the native select",
  },
  Slider: { props: { bind: BIND_FIELD }, slot: "slider" },
  Switch: {
    props: { bind: BIND_FIELD },
    slot: "switch-input",
    classSlot: "switch",
    split: "the root is the label carrying the track and thumb; props reach the sr-only checkbox the `peer-*` rules key off",
  },
  Textarea: { props: { bind: BIND_FIELD }, slot: "textarea" },
  Toggle: {
    props: { bind: BIND_FIELD },
    slot: "toggle-input",
    classSlot: "toggle",
    split: "same shape as Switch: the root is the label, props reach the sr-only checkbox inside it",
  },
  ToggleGroup: { slot: "toggle-group", stateAttr: "data-orientation" },
};

interface Tier {
  readonly barrel: Record<string, unknown>;
  readonly participants: Record<string, Participant>;
  readonly floor: number;
}

const TIERS: Record<string, Tier> = {
  controls: { barrel: controls as Record<string, unknown>, participants: CONTROL_PARTICIPANTS, floor: 10 },
  core: { barrel: core as Record<string, unknown>, participants: CORE_PARTICIPANTS, floor: 30 },
};

const tierNames = Object.keys(TIERS).sort();

const fixedComponents = barrelComponents({ controls, core });

const fixedKeys: string[] = fixedComponents.map((entry) => entry.key);

function componentNames(tier: string): string[] {
  return fixedComponents.filter((entry) => entry.barrel === tier).map((entry) => entry.component);
}

function tierOf(key: string): Tier {
  return TIERS[key.slice(0, key.indexOf("/"))] as Tier;
}

function participantOf(key: string): Participant | undefined {
  return tierOf(key).participants[key.slice(key.indexOf("/") + 1)];
}

function openTags(html: string): { readonly tag: string; readonly attrs: Record<string, string> }[] {
  return [...html.matchAll(/<([a-z][a-z0-9-]*)((?:\s[^<>]*)?)\/?>/g)].map((match) => {
    const attrs: Record<string, string> = {};
    for (const attr of (match[2] ?? "").matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:="([^"]*)")?/g)) {
      attrs[attr[1] as string] = attr[2] ?? "";
    }
    return { tag: match[1] as string, attrs };
  });
}

function elementBySlot(html: string, slot: string): Record<string, string> | undefined {
  return openTags(html).find((el) => (el.attrs["data-slot"] ?? "").split(" ")[0] === slot)?.attrs;
}

async function renderProbe(key: string, participant: Participant, extra: Record<string, unknown> = {}): Promise<string> {
  const Component = tierOf(key).barrel[key.slice(key.indexOf("/") + 1)] as FC<Record<string, unknown>>;
  return await render(
    <Component
      {...(participant.props ?? {})}
      data-probe={PROBE_RAW}
      aria-label={LABEL_RAW}
      style='color:red'
      class={CALLER_CLASS}
      data-slot='inherited'
      {...extra}>
      kid
    </Component>,
  );
}

const STATEFUL_PROPS = { pressed: true, checked: true, selected: true, disabled: true, invalid: true, busy: true };

const fixedForwarding = fixedKeys.filter((key) => !participantOf(key)?.noForward);

const RENDERED: Record<string, string> = {};
for (const key of fixedKeys) {
  const participant = participantOf(key);
  if (participant) RENDERED[key] = await renderProbe(key, participant);
}

const RENDERED_STATEFUL: Record<string, string> = {};
for (const key of fixedKeys) {
  const participant = participantOf(key);
  if (participant) RENDERED_STATEFUL[key] = await renderProbe(key, participant, { ...STATEFUL_PROPS, ...participant.stateProps });
}

const STATE_ATTR_NAMES = new Set<string>(Object.values(STATE_ATTRS));

function computedStateAttrs(key: string): string {
  const el = elementBySlot(RENDERED[key] ?? "", participantOf(key)?.slot ?? "");
  return Object.keys(el ?? {})
    .filter((attr) => STATE_ATTR_NAMES.has(attr))
    .sort()
    .join(" ");
}

const computedState: Record<string, string> = Object.fromEntries(
  fixedKeys.map((key) => [key, computedStateAttrs(key)] as const).filter(([, attrs]) => attrs !== ""),
);

const stateParticipants: Record<string, string> = Object.fromEntries(
  fixedKeys
    .map((key) => [key, participantOf(key)?.stateAttr] as const)
    .filter((entry): entry is readonly [string, string] => entry[1] !== undefined),
);

const OVERRIDDEN: Record<string, string> = {};
for (const [key, attr] of Object.entries(stateParticipants)) {
  OVERRIDDEN[key] = await renderProbe(key, participantOf(key) as Participant, { [attr]: STATE_OVERRIDE });
}

const ARIA_STATES = new Set(["aria-invalid", "aria-busy"]);

function statefulAttrs(key: string): string[] {
  const el = elementBySlot(RENDERED_STATEFUL[key] ?? "", participantOf(key)?.slot ?? "");
  return Object.keys(el ?? {}).filter((attr) => STATE_ATTR_NAMES.has(attr) || ARIA_STATES.has(attr));
}

const OVERRIDDEN_STATEFUL: Record<string, string> = {};
for (const key of fixedForwarding) {
  const participant = participantOf(key);
  if (!participant) continue;
  const overrides = Object.fromEntries(statefulAttrs(key).map((attr) => [attr, STATE_OVERRIDE]));
  OVERRIDDEN_STATEFUL[key] = await renderProbe(key, participant, { ...STATEFUL_PROPS, ...participant.stateProps, ...overrides });
}

function expected(keys: string[], value: string): Record<string, string> {
  return Object.fromEntries(keys.map((key) => [key, value]));
}

const RENDER_SWEEP_ONLY = new Set(["data-probe"]);

describe("ui conformance — the sweep is derived from the barrels", () => {
  it("declares a participation entry for every component each barrel exports", () => {
    expect(Object.fromEntries(tierNames.map((tier) => [tier, componentNames(tier)]))).toEqual(
      Object.fromEntries(tierNames.map((tier) => [tier, Object.keys((TIERS[tier] as Tier).participants).sort()])),
    );
  });

  it("sweeps a meaningful number of components in every tier", () => {
    expect(tierNames.filter((tier) => componentNames(tier).length <= (TIERS[tier] as Tier).floor)).toEqual([]);
  });

  it("declares every component that stamps a state attribute onto its forwarding element", () => {
    expect(computedState).toEqual(stateParticipants);
  });

  it("emits no data-* attribute that no declaration carries", () => {
    const declared = new Set<string>([...Object.values(STATE_ATTRS), ...Object.values(PRESENTATION_ATTRS), ISLAND_STATE_ATTR]);
    const offenders = new Set<string>();
    for (const html of [...Object.values(RENDERED), ...Object.values(RENDERED_STATEFUL)]) {
      for (const { attrs } of openTags(html)) {
        for (const name of Object.keys(attrs)) {
          if (!name.startsWith("data-")) continue;
          if (declared.has(name) || name in WIRING_ATTRS || RENDER_SWEEP_ONLY.has(name)) continue;
          if (WIRING_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
          offenders.add(name);
        }
      }
    }

    expect([...offenders].sort()).toEqual([]);
  });

  it("gives a reason for every component whose class target and prop target differ", () => {
    const undeclared = fixedKeys.filter((key) => participantOf(key)?.classSlot !== undefined && !participantOf(key)?.split);
    expect(undeclared).toEqual([]);
  });

  it("declares no split reason for a component whose two targets are the same element", () => {
    const spurious = fixedKeys.filter((key) => participantOf(key)?.split !== undefined && participantOf(key)?.classSlot === undefined);
    expect(spurious).toEqual([]);
  });

  it("gives every component in a tier a root slot token no sibling in that tier claims", () => {
    const duplicates = tierNames.flatMap((tier) => {
      const slots = Object.values((TIERS[tier] as Tier).participants)
        .map((participant) => participant.slot)
        .filter((slot) => slot !== "");
      return slots.filter((slot, i) => slots.indexOf(slot) !== i).map((slot) => `${tier}/${slot}`);
    });
    expect(duplicates).toEqual([]);
  });
});

function componentSources(): Record<string, string> {
  const root = import.meta.dir;
  const out: Record<string, string> = {};
  for (const dir of ["core", "chrome", "controls"]) {
    for (const name of readdirSync(resolve(root, dir))) {
      if (!name.endsWith(".tsx") || name.endsWith(".test.tsx")) continue;
      out[`${dir}/${name}`] = readFileSync(resolve(root, dir, name), "utf-8");
    }
  }
  return out;
}

const FOREIGN_SIZE: Record<string, string> = {
  "core/turnstile.tsx": "Cloudflare's widget sizes (`compact` / `flexible` / `normal`) pass through verbatim",
};

const FOREIGN_APPEARANCE: Record<string, string> = {
  "core/turnstile.tsx": "Cloudflare's widget render modes (`always` / `execute` / `interaction-only`) pass through verbatim",
};

const RATIFIED: Record<string, RegExp> = {
  tone: /Tone\b|ButtonProps\["tone"\]/,
  appearance: /Appearance\b|ButtonProps\["appearance"\]/,
  size: /Size\b|ButtonProps\["size"\]/,
  shape: /Shape\b|ButtonProps\["shape"\]/,
  orientation: /Orientation\b|"horizontal" \| "vertical"/,
  invalid: /\bboolean\b/,
  busy: /\bboolean\b/,
};

const BANNED_PROP_NAMES = ["variant", "intent", "color", "emphasis", "look"];

describe("ui conformance — the prop vocabulary (UI_SSR_COMPONENTS.md §1m)", () => {
  const sources = componentSources();

  it("declares no presentational prop outside the ratified names", () => {
    const offenders = Object.entries(sources).flatMap(([file, source]) =>
      BANNED_PROP_NAMES.filter((name) => new RegExp(`^\\s*${name}\\??:`, "m").test(source)).map((name) => `${file}: ${name}`),
    );
    expect(offenders).toEqual([]);
  });

  it("types every ratified prop on the union its name is ratified for", () => {
    const exempt: Record<string, Record<string, string>> = { size: FOREIGN_SIZE, appearance: FOREIGN_APPEARANCE };
    const offenders = Object.entries(sources).flatMap(([file, source]) =>
      Object.entries(RATIFIED).flatMap(([name, union]) =>
        exempt[name]?.[file] !== undefined
          ? []
          : [...source.matchAll(new RegExp(`^\\s*${name}\\?:\\s*([^;\\n]+)`, "gm"))]
              .map((match) => `${file}: ${name}?: ${match[1]}`)
              .filter((decl) => !union.test(decl)),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("gives every *Props optional an explicit | undefined", () => {
    const offenders = Object.entries(sources).flatMap(([file, source]) =>
      [...source.matchAll(/(?:^|\n)(?:export )?(?:interface|type) (\w*(?:Props|Action|Item))\b[^{]*\{([^}]*)\}/g)].flatMap((block) =>
        [...(block[2] ?? "").matchAll(/^\s*(\w+)\?:\s*([^;\n]+);/gm)]
          .filter((prop) => !/\|\s*undefined\s*$/.test((prop[2] ?? "").trim()))
          .map((prop) => `${file}: ${block[1]}.${prop[1]}`),
      ),
    );
    expect(offenders).toEqual([]);
  });
});

describe("ui conformance — the pass-through contracts", () => {
  it("forwards arbitrary data-* and aria-* props to the target element, HTML-escaped", () => {
    expect(
      Object.fromEntries(
        fixedForwarding.map((key) => {
          const el = elementBySlot(RENDERED[key] as string, participantOf(key)?.slot as string);
          return [key, `${el?.["data-probe"] ?? "MISSING"} / ${el?.["aria-label"] ?? "MISSING"}`];
        }),
      ),
    ).toEqual(expected(fixedForwarding, `${PROBE_ESCAPED} / ${LABEL_ESCAPED}`));
  });

  it("emits its own data-slot token first and composes an inherited one after it", () => {
    expect(
      Object.fromEntries(
        fixedForwarding.map((key) => {
          const slot = participantOf(key)?.slot as string;
          return [key, elementBySlot(RENDERED[key] as string, slot)?.["data-slot"] ?? "MISSING"];
        }),
      ),
    ).toEqual(Object.fromEntries(fixedForwarding.map((key) => [key, `${participantOf(key)?.slot} inherited`])));
  });

  it("merges a caller class through cn so it evicts the component's own conflicting default", () => {
    const classed = fixedKeys.filter((key) => participantOf(key)?.slot !== "");
    expect(
      Object.fromEntries(
        classed.map((key) => {
          const participant = participantOf(key) as Participant;
          const el = elementBySlot(RENDERED[key] as string, participant.classSlot ?? participant.slot);
          const padding = (el?.class ?? "")
            .split(" ")
            .filter((token) => !token.includes(":"))
            .filter((token) => /^p([xytrbl]|[se])?-/.test(token));
          return [key, padding.join(" ")];
        }),
      ),
    ).toEqual(expected(classed, CALLER_CLASS));
  });

  it("drops style outright while still forwarding the props alongside it", () => {
    expect(
      Object.fromEntries(
        fixedForwarding.map((key) => {
          const el = elementBySlot(RENDERED[key] as string, participantOf(key)?.slot as string);
          const forwarded = el?.["data-probe"] === PROBE_ESCAPED ? "forwarded" : "NOT-FORWARDED";
          return [key, `${forwarded} / ${el && "style" in el ? `style=${el.style}` : "no-style"}`];
        }),
      ),
    ).toEqual(expected(fixedForwarding, "forwarded / no-style"));
  });

  it("lets a caller's explicit state attribute beat the one the component computed", () => {
    const resolved = Object.entries(stateParticipants).map(([key, attr]) => {
      const el = elementBySlot(OVERRIDDEN[key] as string, participantOf(key)?.slot as string);
      return `${key}: ${el?.[attr] ?? "MISSING"}`;
    });

    expect(resolved.filter((row) => !row.endsWith(`: ${STATE_OVERRIDE}`))).toEqual([]);
    expect(resolved.length).toBeGreaterThan(8);
  });

  it("lets a caller's data and ARIA state beat the ones a control's own state props set", () => {
    const resolved = fixedForwarding.flatMap((key) => {
      const el = elementBySlot(OVERRIDDEN_STATEFUL[key] ?? "", participantOf(key)?.slot as string);
      return statefulAttrs(key).map((attr) => `${key} ${attr}: ${el?.[attr] ?? "MISSING"}`);
    });

    expect(resolved.filter((row) => !row.endsWith(`: ${STATE_OVERRIDE}`))).toEqual([]);
    expect(resolved.filter((row) => row.includes(" aria-")).length).toBeGreaterThan(15);
  });

  it.each([
    ["CheckboxGroup.Item", "checkbox-group-input", core.CheckboxGroup.Item],
    ["RadioGroup.Item", "radio-group-input", core.RadioGroup.Item],
    ["NumberField.Input", "number-field-input", core.NumberField.Input],
  ])("lets a caller's state beat the one %s sets, a part no barrel lists", async (_name, slot, part) => {
    const Part = part as unknown as FC<Record<string, unknown>>;
    const state = { "data-invalid": "false", "data-busy": "false", "aria-invalid": "grammar", "aria-busy": "false" };
    const el = elementBySlot(await render(<Part name='n' value='1' invalid busy {...state} />), slot);

    expect(el).toMatchObject(state);
  });

  it("keeps a control's own state where a caller passes the attribute as undefined", async () => {
    const unset = { "data-invalid": undefined, "data-busy": undefined, "aria-invalid": undefined, "aria-busy": undefined };
    const stateful = fixedForwarding.filter((key) => statefulAttrs(key).includes("aria-busy") && key.startsWith("core/") && !key.endsWith("Group"));
    const kept = await Promise.all(
      stateful.map(async (key) => {
        const el = elementBySlot(
          await renderProbe(key, participantOf(key) as Participant, { invalid: true, busy: true, ...unset }),
          participantOf(key)?.slot ?? "",
        );
        return `${key}: ${el?.["data-invalid"]}|${el?.["data-busy"]}|${el?.["aria-invalid"]}|${el?.["aria-busy"]}`;
      }),
    );

    expect(kept.filter((row) => !row.endsWith(": ||true|true"))).toEqual([]);
    expect(kept.length).toBeGreaterThan(7);
  });
});

const PART_PROPS = {
  for: "x",
  id: "x",
  label: "L",
  name: "n",
  value: "v",
  icon,
  siteKey: "k",
  filename: "a.txt",
  symbol: "x",
  children: "c",
  ids: ["a"],
};

// Their props types take no `type`, so a caller has none to forward.
const FIXED_TYPE_BUTTONS = ["CopyButton", "DownloadButton", "PrintButton"];

function buttonParts(): [string, FC<Record<string, unknown>>][] {
  return Object.entries(core as Record<string, unknown>).flatMap(([name, component]) => {
    if (typeof component !== "function" || !/^[A-Z]/.test(name) || FIXED_TYPE_BUTTONS.includes(name)) return [];
    const parts = Object.entries(component).filter(([part, value]) => /^[A-Z]/.test(part) && typeof value === "function");
    return [[name, component], ...parts.map(([part, value]) => [`${name}.${part}`, value])] as [string, FC<Record<string, unknown>>][];
  });
}

describe("ui conformance — a button part never submits a form by accident", () => {
  it("keeps type='button' on every part whose own element is a button when the caller forwards type={undefined}", async () => {
    const swept: Record<string, string> = {};
    for (const [name, Part] of buttonParts()) {
      const own = openTags(await render(<Part {...PART_PROPS} />))[0];
      if (own?.tag !== "button" || own.attrs["type"] !== "button") continue;
      swept[name] = openTags(await render(<Part {...PART_PROPS} type={undefined} />))[0]?.attrs["type"] ?? "MISSING";
    }

    expect(Object.entries(swept).filter(([, type]) => type !== "button")).toEqual([]);
    expect(Object.keys(swept).length).toBeGreaterThanOrEqual(15);
  });
});

const controlKeys = fixedKeys.filter((key) => key.startsWith("controls/"));

describe("ui/controls conformance — the bound tier", () => {
  it("stamps the bound field on the element that receives forwarded props, and on no unbound root", () => {
    expect(
      Object.fromEntries(
        controlKeys.map((key) => {
          const el = elementBySlot(RENDERED[key] as string, participantOf(key)?.slot as string);
          return [key, el?.[fieldAttr] ?? "unbound"];
        }),
      ),
    ).toEqual(Object.fromEntries(controlKeys.map((key) => [key, participantOf(key)?.props?.["bind"] === undefined ? "unbound" : BIND_FIELD])));
  });

  it("emits its ui/core twin's markup verbatim, adding the bound field and nothing else", () => {
    expect(Object.fromEntries(controlKeys.map((key) => [key, (RENDERED[key] as string).replace(` ${fieldAttr}="${BIND_FIELD}"`, "")]))).toEqual(
      Object.fromEntries(controlKeys.map((key) => [key, RENDERED[`core/${key.slice("controls/".length)}`]])),
    );
  });
});

describe("ui conformance — forge's default English has one home, never a literal in a component", () => {
  const sources = componentSources();

  it("defaults no label-shaped prop to a string literal, which would be a second home for the name", () => {
    const offenders = Object.entries(sources).flatMap(([file, source]) =>
      [...source.matchAll(/\b\w*[Ll]abel\s*=\s*["'][^"']*["']/g)].map((match) => `${file}: ${match[0]}`),
    );
    expect(offenders).toEqual([]);
  });

  it("flags literal text under sr-only wherever the token sits in the class, so the scan below is proof and not decoration", () => {
    expect(
      srOnlyLiterals(
        [
          "<span class='peer sr-only' id='x'>Close</span>",
          '<span class="sr-only">Open</span>',
          '<span class={cn("sr-only", tone)}>Next</span>',
          "<span class='sr-only'>{label}</span>",
          "<span class='not-sr-only'>Shown</span>",
        ].join("\n"),
      ),
    ).toEqual(["Close", "Open", "Next"]);
  });

  it("writes no literal text into an sr-only span, which is a name the table cannot reach", () => {
    const offenders = Object.entries(sources).flatMap(([file, source]) => srOnlyLiterals(source).map((text) => `${file}: ${text}`));
    expect(offenders).toEqual([]);
  });

  it("flags a literal passed by object spread, so the scan below catches the form the carousel shipped in", () => {
    expect(literalNames(`{...(label !== undefined ? { role: "region", "aria-roledescription": "carousel", "aria-label": label } : {})}`)).toEqual([
      `"aria-roledescription": "carousel"`,
    ]);
    expect(literalNames(`aria-label='Close'`)).toEqual([`aria-label='Close'`]);
  });

  it("writes no literal aria-label or aria-roledescription, so every word a consumer must translate is a key they can see", () => {
    const offenders = Object.entries(sources).flatMap(([file, source]) => literalNames(source).map((hit) => `${file}: ${hit}`));
    expect(offenders).toEqual([]);
  });

  it("flags a template-literal name when there is one, so the scan below is proof and not decoration", () => {
    expect(templateNames("aria-label={`Slide ${index + 1}`} aria-label={`${caller.name}`}")).toEqual(["aria-label={`Slide ${index + 1}`}"]);
    expect(templateNames('{ "aria-roledescription": `slide ${n}` }')).toEqual(['"aria-roledescription": `slide ${n}`']);
  });

  it("leaves a template-literal name to the template scan, because the quoted-literal scan cannot see one", () => {
    expect(literalNames("aria-label={`Slide ${index + 1}`}")).toEqual([]);
  });

  it("writes no English inside a template-literal name either, where a quoted-literal scan is blind", () => {
    const offenders = Object.entries(sources).flatMap(([file, source]) => templateNames(source).map((hit) => `${file}: ${hit}`));
    expect(offenders).toEqual([]);
  });
});

function srOnlyLiterals(source: string): string[] {
  const token = String.raw`(?<![\w-])sr-only(?![\w-])`;
  const classValue = String.raw`(?:'[^']*${token}[^']*'|"[^"]*${token}[^"]*"|\{[^}]*["']sr-only["'][^}]*\})`;
  const tag = new RegExp(String.raw`<[a-z]+\b[^>]*\bclass=${classValue}[^>]*>\s*([^<{\s][^<{]*)`, "g");
  return [...source.matchAll(tag)].map((match) => (match[1] ?? "").trim());
}

function literalNames(source: string): string[] {
  return [...source.matchAll(/(?:aria-(?:label|roledescription)=|["']aria-(?:label|roledescription)["']\s*:\s*)['"][^'"]+['"]/g)].map(
    (match) => match[0],
  );
}

function templateNames(source: string): string[] {
  return [...source.matchAll(/(?:aria-(?:label|roledescription)=\{|["']aria-(?:label|roledescription)["']\s*:\s*)`([^`]*)`\}?/g)]
    .filter((match) => /[A-Za-z]/.test((match[1] ?? "").replaceAll(/\$\{[^}]*\}/g, "")))
    .map((match) => match[0]);
}
