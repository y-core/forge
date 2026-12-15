/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { readClasses, diffClasses } from "../../../testing/markup";
import { render } from "../../../testing/render";
import type { AuthFactorKind, AuthSecurityEvent, AuthSecurityEventType } from "../../types";
import { FACTOR_LABEL } from "../content";
import { attrOf, createFakeAuthIcon, elementsOf, textOf, valuesOf } from "../web.fixture";
import { AUTH_SECURITY_EVENT_LIST_ID, SecurityEventListView } from "./security-events";
import type { SecurityEventListViewProps } from "./types";

const SESSION = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const ADMIN = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
const AT = 1735689600000;

const EVERY_TYPE = [
  "signed-in",
  "stepped-up",
  "sessions-revoked",
  "factor-added",
  "factor-removed",
  "factor-replaced",
  "factor-locked",
  "factor-guesses",
  "otp-locked",
  "locks-cleared",
  "recovery-codes-issued",
  "recovery-code-used",
  "email-changed",
  "admin-granted",
  "admin-revoked",
  "factors-reset",
  "account-deactivated",
  "account-reactivated",
] as const satisfies readonly AuthSecurityEventType[];

const EVERY_TYPE_LISTED: [Exclude<AuthSecurityEventType, (typeof EVERY_TYPE)[number]>] extends [never] ? true : false = true;

const EVERY_FACTOR = ["email-otp", "passkey", "recovery-code", "totp-app"] as const satisfies readonly AuthFactorKind[];

const EVERY_FACTOR_LISTED: [Exclude<AuthFactorKind, (typeof EVERY_FACTOR)[number]>] extends [never] ? true : false = true;

function event(overrides: Partial<AuthSecurityEvent> = {}): AuthSecurityEvent {
  return {
    id: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d",
    userId: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5e",
    type: "signed-in",
    factorKind: "email-otp",
    sessionId: SESSION,
    adminId: null,
    at: AT,
    ...overrides,
  };
}

const PAGE = { olderPath: null, newestPath: null, icon: createFakeAuthIcon() } as const;

const ROOT = `id="${AUTH_SECURITY_EVENT_LIST_ID}"`;
const rowsOf = (html: string) => elementsOf(html, "tr", 'data-ref="security-event"');
const plain = (html: string) => html.replace(/<[^>]+>/g, "");
const labelsOf = (html: string) => rowsOf(html).map((row) => textOf(row, "span", 'data-ref="security-event-type"'));
const occurrences = (html: string, needle: string) => html.split(needle).length - 1;
const headingsOf = (html: string) =>
  [...html.matchAll(/<(h[1-6])[^>]*>(.*?)<\/\1>/g)].map((match) => [match[1], match[2]?.replace(/<[^>]+>/g, "")]);

describe("SecurityEventListView", () => {
  it("renders one row per event under the list's id, naming each by its type and factor and dating it", async () => {
    const html = await render(
      <SecurityEventListView {...PAGE} rows={[event(), event({ id: "b", type: "factors-reset", factorKind: null, at: AT + 1 })]} />,
    );
    expect({
      id: attrOf(html, ROOT, "id"),
      types: rowsOf(html).map((row) => textOf(row, "span", 'data-ref="security-event-type"')),
      factors: rowsOf(html).map((row) => textOf(row, "span", 'data-ref="security-event-factor"')),
      times: rowsOf(html).flatMap((row) => valuesOf(row, "datetime")),
    }).toEqual({
      id: AUTH_SECURITY_EVENT_LIST_ID,
      types: ["Signed in", "Factors reset"],
      factors: ["Emailed code", ""],
      times: [new Date(AT).toISOString(), new Date(AT + 1).toISOString()],
    });
  });

  it("gives every security event type its own readable label, never its stored slug", async () => {
    const html = await render(<SecurityEventListView {...PAGE} rows={EVERY_TYPE.map((type, index) => event({ id: `e${index}`, type }))} />);
    const labels = labelsOf(html);
    expect({
      listed: EVERY_TYPE_LISTED,
      rows: labels.length,
      blank: labels.filter((label) => label.trim() === ""),
      slugs: labels.filter((label, index) => label === EVERY_TYPE[index]),
      distinct: new Set(labels).size,
    }).toEqual({ listed: true, rows: EVERY_TYPE.length, blank: [], slugs: [], distinct: EVERY_TYPE.length });
  });

  it("draws the events as one table of event and time, each row dated by a right-aligned, tabular, machine-readable <time>", async () => {
    const html = await render(<SecurityEventListView {...PAGE} rows={[event({ id: "a" }), event({ id: "b", at: AT + 86_400_000 + 3_900_000 })]} />);
    expect({
      tables: elementsOf(html, "table", 'data-slot="table"').length,
      label: attrOf(html, 'data-slot="table-scroll"', "aria-label"),
      heads: elementsOf(html, "th", 'scope="col"').map(plain),
      cards: elementsOf(html, "div", 'data-slot="card"').length,
      timelines: elementsOf(html, "ol", 'data-slot="timeline"').length,
      tabular: rowsOf(html).map((row) => attrOf(row, 'data-ref="security-event-at"', "class").split(" ").includes("tabular-nums")),
      end: rowsOf(html).map((row) =>
        attrOf(elementsOf(row, "td", 'data-slot="table-cell"').at(-1) ?? "", 'data-slot="table-cell"', "class")
          .split(" ")
          .includes("text-end"),
      ),
      dates: rowsOf(html).map((row) => [
        attrOf(row, 'data-ref="security-event-at"', "datetime"),
        plain(elementsOf(row, "time", 'data-ref="security-event-at"')[0] ?? ""),
      ]),
    }).toEqual({
      tables: 1,
      label: "Recent activity",
      heads: ["Event", "When"],
      cards: 0,
      timelines: 0,
      tabular: [true, true],
      end: [true, true],
      dates: [
        ["2025-01-01T00:00:00.000Z", "2025-01-0100:00 UTC"],
        ["2025-01-02T01:05:00.000Z", "2025-01-0201:05 UTC"],
      ],
    });
  });

  it("keeps every cell at text-sm, the event in the foreground and its factor and administrator on one muted line", async () => {
    const [row = ""] = rowsOf(
      await render(<SecurityEventListView {...PAGE} rows={[event({ adminId: ADMIN, type: "factors-reset", factorKind: "passkey" })]} />),
    );
    expect({
      type: attrOf(row, 'data-ref="security-event-type"', "class"),
      meta: [attrOf(row, 'data-ref="security-event-meta"', "class"), plain(elementsOf(row, "span", 'data-ref="security-event-meta"')[0] ?? "")],
    }).toEqual({ type: "text-sm font-medium text-foreground", meta: ["text-sm text-muted-foreground", "Passkey · by an administrator"] });
  });

  it("names an emailed-code lock and the unlock that clears it in words of their own", async () => {
    const html = await render(
      <SecurityEventListView {...PAGE} rows={[event({ id: "a", type: "otp-locked" }), event({ id: "b", type: "locks-cleared", at: AT + 1 })]} />,
    );
    expect(rowsOf(html).map(plain)).toEqual([
      "Sign-in codes lockedEmailed code2025-01-0100:00 UTC",
      "Locks clearedEmailed code2025-01-0100:00 UTC",
    ]);
  });

  it("names every factor kind in the words the factors panel uses for it", async () => {
    const html = await render(
      <SecurityEventListView {...PAGE} rows={EVERY_FACTOR.map((factorKind, index) => event({ id: `f${index}`, factorKind }))} />,
    );
    expect({ listed: EVERY_FACTOR_LISTED, factors: rowsOf(html).map((row) => textOf(row, "span", 'data-ref="security-event-factor"')) }).toEqual({
      listed: true,
      factors: EVERY_FACTOR.map((kind) => FACTOR_LABEL[kind]),
    });
  });

  it("renders no factor line at all for an event that names no factor", async () => {
    const [row = ""] = rowsOf(await render(<SecurityEventListView {...PAGE} rows={[event({ type: "email-changed", factorKind: null })]} />));
    expect(elementsOf(row, "span", 'data-ref="security-event-factor"')).toEqual([]);
  });

  it("says an administrator acted only on the rows an administrator made, with or without a factor", async () => {
    const html = await render(
      <SecurityEventListView
        {...PAGE}
        rows={[
          event({ id: "a", type: "admin-granted", factorKind: null, adminId: ADMIN }),
          event({ id: "b" }),
          event({ id: "c", type: "factors-reset", factorKind: "passkey", adminId: ADMIN }),
          event({ id: "d", type: "account-deactivated", factorKind: null }),
        ]}
      />,
    );
    expect(rowsOf(html).map((row) => elementsOf(row, "span", 'data-ref="security-event-admin"').length)).toEqual([1, 0, 1, 0]);
  });

  it("reads each row as label, factor and the administrator marker, then its date and time, in that order", async () => {
    const html = await render(<SecurityEventListView {...PAGE} rows={[event({ adminId: ADMIN, type: "admin-granted" }), event({ id: "b" })]} />);
    expect(rowsOf(html).map(plain)).toEqual([
      "Administrator role grantedEmailed code · by an administrator2025-01-0100:00 UTC",
      "Signed inEmailed code2025-01-0100:00 UTC",
    ]);
  });

  it("names a lock started by repeated wrong codes as a locked factor, with the factor it locked", async () => {
    const html = await render(
      <SecurityEventListView {...PAGE} rows={[event({ type: "factor-locked", factorKind: "totp-app", sessionId: null })]} />,
    );
    expect(rowsOf(html).map(plain)).toEqual(["Factor lockedAuthenticator app2025-01-0100:00 UTC"]);
  });

  it("names many wrong codes before a success, with the factor they were entered against", async () => {
    const html = await render(
      <SecurityEventListView {...PAGE} rows={[event({ type: "factor-guesses", factorKind: "totp-app", sessionId: null })]} />,
    );
    expect(rowsOf(html).map(plain)).toEqual(["Many wrong codes enteredAuthenticator app2025-01-0100:00 UTC"]);
  });

  it("never prints a session id or an administrator id, in text or in any attribute", async () => {
    const html = await render(
      <SecurityEventListView
        {...PAGE}
        rows={[
          event({ adminId: ADMIN, type: "admin-revoked" }),
          event({ id: "b", type: "sessions-revoked", factorKind: null }),
          event({ id: "c", sessionId: null, adminId: ADMIN, type: "factors-reset", factorKind: null }),
        ]}
      />,
    );
    expect({ rows: rowsOf(html).length, session: occurrences(html, SESSION), admin: occurrences(html, ADMIN) }).toEqual({
      rows: 3,
      session: 0,
      admin: 0,
    });
  });

  it("shows an empty state, and no table and no pages, for an account with no events", async () => {
    const html = await render(<SecurityEventListView {...PAGE} rows={[]} />);
    expect({
      tables: elementsOf(html, "table", 'data-slot="table"'),
      pages: elementsOf(html, "nav", 'data-ref="security-event-pages"'),
      headings: headingsOf(html),
    }).toEqual({
      tables: [],
      pages: [],
      headings: [
        ["h1", "Recent activity"],
        ["h2", "No activity recorded"],
      ],
    });
  });

  const levels: { level: SecurityEventListViewProps["level"]; own: string; empty: string }[] = [
    { level: undefined, own: "h1", empty: "h2" },
    { level: 1, own: "h1", empty: "h2" },
    { level: 2, own: "h2", empty: "h3" },
    { level: 3, own: "h3", empty: "h4" },
    { level: 4, own: "h4", empty: "h5" },
    { level: 5, own: "h5", empty: "h6" },
    { level: 6, own: "h6", empty: "h6" },
  ];

  for (const { level, own, empty } of levels) {
    it(`at level ${String(level)} titles itself with an ${own} and its empty state with an ${empty}`, async () => {
      const html = await render(<SecurityEventListView {...PAGE} rows={[]} level={level} />);
      expect(headingsOf(html)).toEqual([
        [own, "Recent activity"],
        [empty, "No activity recorded"],
      ]);
    });
  }

  it("links the older page with Older and the first page with Newest, each only where it exists", async () => {
    const OLDER = "/account/activity?after=x";
    const pagesOf = async (olderPath: string | null, newestPath: string | null) => {
      const html = await render(<SecurityEventListView {...PAGE} rows={[event()]} olderPath={olderPath} newestPath={newestPath} />);
      const older = elementsOf(html, "a", 'data-ref="security-event-older"')[0];
      const newest = elementsOf(html, "a", 'data-ref="security-event-newest"')[0];
      return {
        nav: elementsOf(html, "nav", 'data-ref="security-event-pages"').length,
        older: older === undefined ? null : [attrOf(older, 'data-ref="security-event-older"', "href"), plain(older)],
        newest: newest === undefined ? null : [attrOf(newest, 'data-ref="security-event-newest"', "href"), plain(newest)],
      };
    };
    expect({
      first: await pagesOf(OLDER, null),
      middle: await pagesOf(OLDER, "/account/activity"),
      last: await pagesOf(null, "/account/activity"),
      only: await pagesOf(null, null),
    }).toEqual({
      first: { nav: 1, older: [OLDER, "OlderOlder events"], newest: null },
      middle: { nav: 1, older: [OLDER, "OlderOlder events"], newest: ["/account/activity", "Newest"] },
      last: { nav: 1, older: null, newest: ["/account/activity", "Newest"] },
      only: { nav: 0, older: null, newest: null },
    });
  });

  it("renders one <main> holding the one h1 at level 1, and no <main> below it", async () => {
    const page = await render(<SecurityEventListView {...PAGE} rows={[event()]} />);
    const nested = await render(<SecurityEventListView {...PAGE} rows={[event()]} level={2} />);
    expect({
      page: [attrOf(page, 'data-slot="auth-layout"', "id"), page.match(/<main[\s>]/g)?.length, page.match(/<h1[\s>]/g)?.length],
      nested: [attrOf(nested, 'data-slot="auth-step"', "id"), nested.match(/<main[\s>]/g), nested.match(/<h1[\s>]/g)],
    }).toEqual({ page: [AUTH_SECURITY_EVENT_LIST_ID, 1, 1], nested: [AUTH_SECURITY_EVENT_LIST_ID, null, null] });
  });

  it("composes the host's class onto the root after its own", async () => {
    const baseline = await render(<SecurityEventListView {...PAGE} rows={[event()]} />);
    const html = await render(<SecurityEventListView {...PAGE} rows={[event()]} class='pt-2' />);
    expect({ change: diffClasses(html, baseline, ROOT), last: readClasses(html, ROOT).at(-1) }).toEqual({
      change: { added: ["pt-2"], dropped: [] },
      last: "pt-2",
    });
  });
});
