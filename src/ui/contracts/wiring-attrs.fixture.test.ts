import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { ANNOUNCE_FAILURE_ATTR } from "./announcer-contract";
import { BIND_ATTR_ATTR, BIND_TEXT_ATTR } from "./bind-contract";
import { ACTIVE_COMPOSITE_ITEM } from "./composite-contract";
import { DIALOG_OPEN_MODAL_ATTR } from "./dialog-contract";
import { INPUT_FORMAT_ATTR } from "./input-format-contract";
import { MENU_KEEP_OPEN_ATTR } from "./menu-contract";
import { NAVBAR_DRAWER_ATTR } from "./navbar-contract";
import { OTP_LENGTH_ATTR } from "./otp-input-contract";
import { POPOVER_COORDS_ATTR } from "./overlay-contract";
import { TABS_ACTIVATION_ATTR, TABS_MOUNTED_ATTR } from "./tabs-contract";
import { TOGGLE_GROUP_MULTIPLE_ATTR } from "./toggle-contract";
import { TOOLBAR_ITEM_ATTR } from "./toolbar-contract";
import { TOOLTIP_MOUNTED_ATTR } from "./tooltip-contract";
import { TURNSTILE_ATTRS } from "./turnstile-contract";
import { WIRING_ATTRS, WIRING_PREFIXES } from "./wiring-attrs.fixture";

const EXPECTED = [
  "data-action",
  "data-activation",
  "data-announce-failure",
  "data-bind-attr",
  "data-bind-text",
  "data-cdata",
  "data-challenge",
  "data-compact",
  "data-composite-item-active",
  "data-coords",
  "data-copy-copied",
  "data-copy-failed",
  "data-copy-value",
  "data-download-failed",
  "data-download-filename",
  "data-download-started",
  "data-download-type",
  "data-download-value",
  "data-field",
  "data-filter",
  "data-format",
  "data-hide-above",
  "data-language",
  "data-load",
  "data-menu-keep-open",
  "data-multiple",
  "data-narrow-edge",
  "data-navbar-drawer",
  "data-open-modal",
  "data-otp-length",
  "data-ref",
  "data-response-field-name",
  "data-scope",
  "data-sitekey",
  "data-slot",
  "data-tabindex",
  "data-tabs-mounted",
  "data-theme-preference",
  "data-toolbar-item",
  "data-tooltip-mounted",
  "data-value",
];

describe("WIRING_ATTRS — one declaration of the wiring vocabulary", () => {
  it("holds exactly the vocabulary the sweeps allow, so a new wiring name is a deliberate addition", () => {
    expect(Object.keys(WIRING_ATTRS).sort()).toEqual(EXPECTED);
  });

  it("gives every name a non-empty reason, so the reason travels with the name", () => {
    expect(Object.entries(WIRING_ATTRS).filter(([, reason]) => reason.trim() === "")).toEqual([]);
  });

  const declared = [
    ANNOUNCE_FAILURE_ATTR,
    BIND_ATTR_ATTR,
    BIND_TEXT_ATTR,
    ACTIVE_COMPOSITE_ITEM,
    DIALOG_OPEN_MODAL_ATTR,
    INPUT_FORMAT_ATTR,
    MENU_KEEP_OPEN_ATTR,
    NAVBAR_DRAWER_ATTR,
    OTP_LENGTH_ATTR,
    POPOVER_COORDS_ATTR,
    TABS_ACTIVATION_ATTR,
    TABS_MOUNTED_ATTR,
    TOGGLE_GROUP_MULTIPLE_ATTR,
    TOOLTIP_MOUNTED_ATTR,
    TOOLBAR_ITEM_ATTR,
    TURNSTILE_ATTRS.sitekey,
    TURNSTILE_ATTRS.load,
    TURNSTILE_ATTRS.challenge,
    TURNSTILE_ATTRS.action,
    TURNSTILE_ATTRS.cData,
    TURNSTILE_ATTRS.responseFieldName,
    TURNSTILE_ATTRS.language,
    TURNSTILE_ATTRS.tabindex,
  ];

  it("holds every name a contract constant declares as a key", () => {
    expect(declared.filter((name) => !(name in WIRING_ATTRS))).toEqual([]);
  });

  it("spells no constant-backed name as a literal key in its source, so a renamed constant carries the table with it", () => {
    const source = readFileSync(new URL("./wiring-attrs.fixture.ts", import.meta.url), "utf-8");

    expect(declared.filter((name) => source.includes(`"${name}":`))).toEqual([]);
  });

  it("matches `data-on-*` and htmx's `data-hx-*` by prefix, since neither is one name", () => {
    expect(WIRING_PREFIXES).toEqual(["data-on-", "data-hx-"]);
  });
});
