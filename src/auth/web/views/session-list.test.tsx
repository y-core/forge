/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { resolveButtonClasses } from "../../../ui/core/button";
import type { AuthSessionRecord } from "../../types";
import { attrOf, attrsOf, elementsOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, textOf, valuesOf } from "../web.fixture";
import { AUTH_SESSION_LIST_ID, SessionListView } from "./session-list";
import type { SessionListViewProps } from "./types";

const CURRENT = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const OTHER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
const SIGNED_IN_AT = 1735689600000;
const SEEN_AT = 1738368000000;

function record(overrides: Partial<AuthSessionRecord> = {}): AuthSessionRecord {
  return {
    id: CURRENT,
    signedInAt: SIGNED_IN_AT,
    expiresAt: SIGNED_IN_AT + 1,
    lastSeenAt: SEEN_AT,
    stepUpAt: null,
    stepUpKind: null,
    device: "Firefox on macOS",
    ...overrides,
  };
}

function sessions(props: Partial<SessionListViewProps> = {}) {
  return render(
    <SessionListView
      rows={[record(), record({ id: OTHER, device: "Safari on iOS" })]}
      currentId={CURRENT}
      revokePath='/account/sessions/revoke'
      revokeToken='revoke-token'
      revokeOthersPath='/account/sessions/revoke-others'
      revokeOthersToken='others-token'
      {...props}
    />,
  );
}

const rowsOf = (html: string) => elementsOf(html, "tr", 'data-ref="session"');
const plain = (html: string) => html.replace(/<[^>]+>/g, "");

describe("SessionListView", () => {
  it("renders one row per session under the list's id, naming each by its device and escaping it", async () => {
    const html = await sessions({ rows: [record({ device: HOSTILE_TEXT }), record({ id: OTHER, device: null })] });
    expect({
      id: attrOf(html, `id="${AUTH_SESSION_LIST_ID}"`, "id"),
      devices: rowsOf(html).map((row) => textOf(row, "span", 'data-ref="session-device"')),
    }).toEqual({ id: AUTH_SESSION_LIST_ID, devices: [HOSTILE_TEXT_ESCAPED, "Unknown device"] });
  });

  it('badges only the session the page is read from "This device" and draws it first, wherever the store listed it', async () => {
    const third = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d";
    const html = await sessions({ rows: [record({ id: OTHER, device: "B" }), record({ id: third, device: "C" }), record({ device: "A" })] });
    expect({
      devices: rowsOf(html).map((row) => textOf(row, "span", 'data-ref="session-device"')),
      badges: rowsOf(html).map((row) =>
        elementsOf(row, "span", 'data-ref="session-current"').map((badge) => textOf(badge, "span", 'data-ref="session-current"').trim()),
      ),
    }).toEqual({ devices: ["A", "B", "C"], badges: [["This device"], [], []] });
  });

  it("badges no session when none of the rows is the one the page is read from", async () => {
    const html = await sessions({ rows: [record({ id: OTHER })] });
    expect(elementsOf(html, "span", 'data-ref="session-current"')).toEqual([]);
  });

  it("renders the badge as an info-toned Badge, so the mark is a word and not a color alone", async () => {
    const html = await sessions();
    const badge = attrsOf(html, 'data-ref="session-current"');
    expect({ slot: badge["data-slot"], tone: badge["data-tone"] }).toEqual({ slot: "badge", tone: "info" });
  });

  it("renders every session in one table of device, last active and action, on no card, with no heading below the h1", async () => {
    const html = await sessions();
    expect({
      tables: elementsOf(html, "table", 'data-slot="table"').length,
      label: attrOf(html, 'data-slot="table-scroll"', "aria-label"),
      heads: elementsOf(html, "th", 'scope="col"').map(plain),
      cards: elementsOf(html, "div", 'data-slot="card"').length,
      headings: [...html.matchAll(/<(h[1-6])[^>]*>(.*?)<\/\1>/g)].map((match) => [match[1], match[2]]),
      main: attrOf(html, 'data-slot="auth-layout"', "id"),
    }).toEqual({
      tables: 1,
      label: "Active sessions",
      heads: ["Device", "Last active", "Action"],
      cards: 0,
      headings: [["h1", "Your sessions"]],
      main: AUTH_SESSION_LIST_ID,
    });
  });

  it("keeps every cell at text-sm: the device in the foreground, its sign-in and step-up on one muted line, and the last activity muted and tabular", async () => {
    const [row = ""] = rowsOf(await sessions({ rows: [record({ stepUpAt: SEEN_AT, stepUpKind: "passkey" })] }));
    const [, seenCell = ""] = elementsOf(row, "td", 'data-slot="table-cell"');
    expect({
      device: attrOf(row, 'data-ref="session-device"', "class"),
      meta: plain(elementsOf(row, "span", 'class="text-sm text-muted-foreground"')[0] ?? ""),
      seen: [attrOf(seenCell, 'data-slot="table-cell"', "class").split(" "), attrOf(row, 'data-ref="session-seen"', "class")],
    }).toEqual({
      device: "text-sm font-medium text-foreground",
      meta: "Signed in 2025-01-01 · Verified with Passkey",
      seen: [expect.arrayContaining(["text-sm", "text-muted-foreground"]), "tabular-nums"],
    });
  });

  it('keeps one primary, "Sign out other sessions", with each row\'s sign-out a ghost button', async () => {
    const html = await sessions({ rows: [record(), record({ id: OTHER }), record({ id: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d" })] });
    const [others = ""] = elementsOf(html, "form", 'data-ref="sessions-revoke-others"');
    expect({
      primary: [attrOf(others, 'type="submit"', "class"), textOf(others, "button", 'type="submit"').trim()],
      rows: elementsOf(html, "form", 'data-ref="session-revoke"').map((form) => attrOf(form, 'type="submit"', "class")),
    }).toEqual({
      primary: [resolveButtonClasses({ class: "w-full" }), "Sign out other sessions"],
      rows: Array(2).fill(resolveButtonClasses({ tone: "neutral", appearance: "ghost", size: "sm" })),
    });
  });

  it("draws the top bar's up link it is handed, and no Continue", async () => {
    const html = await sessions({ topBar: { link: { href: "/account", label: "Account", kind: "up" } } });
    expect({ up: attrOf(html, 'data-ref="auth-top-link"', "href"), continues: elementsOf(html, "a", 'data-ref="auth-continue"') }).toEqual({
      up: "/account",
      continues: [],
    });
  });

  it("marks only the session the page is read from, and offers it no sign-out of its own", async () => {
    const html = await sessions();
    expect(
      rowsOf(html).map((row) => [
        elementsOf(row, "span", 'data-ref="session-current"').length,
        elementsOf(row, "form", 'data-ref="session-revoke"').length,
      ]),
    ).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });

  it("dates the sign-in and the last activity from their stored milliseconds", async () => {
    const [row = ""] = rowsOf(await sessions());
    expect(valuesOf(row, "datetime")).toEqual([new Date(SIGNED_IN_AT).toISOString(), new Date(SEEN_AT).toISOString()]);
  });

  it("names the factor a session stepped up with, and says nothing for one that never did", async () => {
    const html = await sessions({ rows: [record({ stepUpAt: SEEN_AT, stepUpKind: "totp-app" }), record({ id: OTHER })] });
    expect(rowsOf(html).map((row) => textOf(row, "span", 'data-ref="session-step-up"'))).toEqual(["Verified with Authenticator app", ""]);
  });

  it("posts each row's sign-out to one path with one token, naming its session in a field", async () => {
    const third = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d";
    const html = await sessions({ rows: [record(), record({ id: OTHER }), record({ id: third })] });
    const forms = elementsOf(html, "form", 'data-ref="session-revoke"');
    expect({
      actions: forms.map((form) => attrOf(form, 'data-ref="session-revoke"', "action")),
      tokens: forms.flatMap((form) => valuesOf(form, "value").filter((value) => value.endsWith("-token"))),
      sessions: forms.map((form) => /name="session" value="([^"]+)"/.exec(form)?.[1]),
    }).toEqual({
      actions: ["/account/sessions/revoke", "/account/sessions/revoke"],
      tokens: ["revoke-token", "revoke-token"],
      sessions: [OTHER, third],
    });
  });

  it("offers signing out everywhere else under its own token while another session exists, and not when this is the only one", async () => {
    const both = othersForm(await sessions());
    const alone = othersForm(await sessions({ rows: [record()] }));
    expect({ both, alone }).toEqual({ both: ["/account/sessions/revoke-others", "others-token"], alone: null });
  });
});

function othersForm(html: string): [string, string] | null {
  const [form] = elementsOf(html, "form", 'data-ref="sessions-revoke-others"');
  if (form === undefined) return null;
  return [attrOf(form, 'data-ref="sessions-revoke-others"', "action"), valuesOf(form, "value")[0] ?? ""];
}
