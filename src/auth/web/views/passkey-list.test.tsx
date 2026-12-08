/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import type { AuthCredential } from "../../types";
import { createAuthPaths } from "../paths";
import { defineAccountRoutes } from "../routes";
import { attrOf, attrsOf, elementOf, elementsOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, tagOf, textOf, valuesOf } from "../web.fixture";
import { AUTH_PASSKEY_LIST_ID, PasskeyListView } from "./passkey-list";
import type { PasskeyListViewProps, PasskeyRow } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

const ACCOUNT = createAuthPaths(defineAccountRoutes("/account"));

const CREATED_AT = 1735689600000;
const USED_AT = 1738368000000;

const MANDATORY_REASON = "Your account requires a passkey. Add another before you remove this one.";

function credential(overrides: Partial<AuthCredential> = {}): AuthCredential {
  return {
    id: "c1",
    userId: "u1",
    credentialId: "cid-1",
    publicKey: new Uint8Array(0) as Uint8Array<ArrayBuffer>,
    algorithm: -7,
    signCount: 0,
    transports: [],
    backupEligible: false,
    backedUp: false,
    label: "Work laptop",
    lastUsedAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function row(held: AuthCredential, csrfToken = "csrf-1"): PasskeyRow {
  return { credential: held, csrfToken };
}

function passkeys(props: Partial<PasskeyListViewProps> = {}) {
  return render(
    <PasskeyListView
      rows={[row(credential())]}
      mandatory={false}
      paths={ACCOUNT}
      enrollPath={ACCOUNT.passkeyEnroll()}
      backupPrompt={false}
      icon={AppIcon}
      {...props}
    />,
  );
}

describe("PasskeyListView", () => {
  it("names each credential, escaping whatever the visitor called it", async () => {
    const html = await passkeys({ rows: [row(credential({ label: HOSTILE_TEXT }))] });
    expect(elementOf(html, "span", 'data-ref="credential-label"')).toBe(
      `<span data-ref="credential-label" class="text-sm font-medium text-foreground">${HOSTILE_TEXT_ESCAPED}</span>`,
    );
  });

  it("renders the name enrollment stored, rather than the placeholder meant for a credential with none", async () => {
    const html = await passkeys({ rows: [row(credential({ label: "Work laptop" }))] });
    expect(textOf(html, "span", 'data-ref="credential-label"')).toBe("Work laptop");
  });

  it("falls back to a placeholder name for a credential the visitor never labelled", async () => {
    const html = await passkeys({ rows: [row(credential({ label: null }))] });
    expect(textOf(html, "span", 'data-ref="credential-label"')).toBe("Unnamed passkey");
  });

  it("dates the credential from its stored millisecond, machine-readable beside the text", async () => {
    const html = await passkeys();
    expect(elementOf(html, "time", 'datetime="2025-01-01T00:00:00.000Z"')).toBe(
      '<time datetime="2025-01-01T00:00:00.000Z" class="tabular-nums">2025-01-01</time>',
    );
  });

  it("says a credential was never used rather than dating it from nothing", async () => {
    expect(textOf(await passkeys(), "span", 'data-ref="credential-used"')).toBe("Never used");
  });

  it("dates the last use when there has been one", async () => {
    const html = await passkeys({ rows: [row(credential({ lastUsedAt: USED_AT }))] });
    expect(textOf(html, "span", 'data-ref="credential-used"')).toBe(
      'Last used <time datetime="2025-02-01T00:00:00.000Z" class="tabular-nums">2025-02-01</time>',
    );
  });

  it("renders one list item per credential", async () => {
    const html = await passkeys({ rows: [row(credential()), row(credential({ id: "c2", label: "Phone" }), "csrf-2")] });
    expect(elementsOf(html, "li", 'data-ref="credential"').length).toBe(2);
  });

  it("designs the empty state rather than rendering an empty list", async () => {
    const html = await passkeys({ rows: [] });
    expect(tagOf(html, 'data-ref="credential-list"')).toBe("");
    expect(textOf(html, "h2", 'data-slot="empty-state-title"')).toBe("No passkeys yet");
    expect(attrOf(html, 'data-ref="passkey-enroll-empty"', "href")).toBe("/account/passkeys/new");
  });

  it("puts the empty state's title one level below the view's heading", async () => {
    const html = await passkeys({ rows: [], level: 3 });
    expect(textOf(html, "h3", 'class="text-xl"')).toBe("Your passkeys");
    expect(textOf(html, "h4", 'data-slot="empty-state-title"')).toBe("No passkeys yet");
  });

  it("points the header action and the empty state's action at the one enrollment path it was handed", async () => {
    const html = await passkeys({ rows: [], enrollPath: "/settings/keys/add" });
    expect([attrOf(html, 'data-ref="passkey-enroll"', "href"), attrOf(html, 'data-ref="passkey-enroll-empty"', "href")]).toEqual([
      "/settings/keys/add",
      "/settings/keys/add",
    ]);
  });
});

describe("PasskeyListView and a mandatory passkey", () => {
  it("disables the remove control and names the reason as its description", async () => {
    const html = await passkeys({ mandatory: true });
    expect({
      disabled: attrsOf(html, 'data-ref="credential-remove"')["disabled"],
      describedBy: attrOf(html, 'data-ref="credential-remove"', "aria-describedby"),
      id: attrOf(html, 'data-ref="credential-mandatory"', "id"),
      reason: textOf(html, "span", 'data-ref="credential-mandatory"'),
    }).toEqual({ disabled: "", describedBy: "passkey-mandatory-c1", id: "passkey-mandatory-c1", reason: MANDATORY_REASON });
  });

  it("gives each row's reason its own id, so a list of several repeats none and each control is described by its own row's", async () => {
    const html = await passkeys({ mandatory: true, rows: [row(credential()), row(credential({ id: "c2" }), "csrf-2")] });
    const ids = valuesOf(html, "id");
    expect({ unique: new Set(ids).size === ids.length, describedBy: valuesOf(html, "aria-describedby") }).toEqual({
      unique: true,
      describedBy: ["passkey-mandatory-c1", "passkey-mandatory-c2"],
    });
  });

  it("leaves the remove control live and gives no reason when passkeys are optional", async () => {
    const html = await passkeys({ mandatory: false });
    expect({
      disabled: attrsOf(html, 'data-ref="credential-remove"')["disabled"],
      describedBy: attrOf(html, 'data-ref="credential-remove"', "aria-describedby"),
      reason: tagOf(html, 'data-ref="credential-mandatory"'),
    }).toEqual({ disabled: undefined, describedBy: "", reason: "" });
  });

  it("states a refused removal in a destructive alert", async () => {
    const html = await passkeys({ error: "Add another first." });
    expect({
      tone: attrsOf(html, 'data-ref="passkey-error"')["data-tone"],
      title: textOf(html, "div", 'data-slot="alert-title"'),
      description: textOf(html, "div", 'data-slot="alert-description"'),
    }).toEqual({ tone: "destructive", title: "We could not remove that passkey", description: "Add another first." });
  });

  it("calls a passkey a second factor, never a way to sign in", async () => {
    const listed = await passkeys();
    const empty = await passkeys({ rows: [] });
    expect({
      listed: textOf(listed, "div", 'data-slot="card-description"'),
      empty: textOf(empty, "p", 'data-slot="empty-state-description"'),
    }).toEqual({
      listed: "Each passkey is a second factor that works on the device it was created on.",
      empty: "A passkey is a second factor that checks it&#39;s you with this device&#39;s screen lock.",
    });
  });
});

describe("PasskeyListView and the backup prompt", () => {
  it("names the recovery code as the way back, as a neutral notice rather than a warning", async () => {
    const html = await passkeys({ backupPrompt: true });
    expect(attrsOf(html, 'data-ref="passkey-backup"')["data-tone"]).toBe("neutral");
    expect(textOf(html, "div", 'data-slot="alert-title"')).toBe("Add a backup passkey");
    expect(textOf(html, "div", 'data-slot="alert-description"').split(" <a ")[0]).toBe(
      "This is your only passkey. If you lose this device, you&#39;ll need a recovery code to finish signing in.",
    );
    expect(textOf(html, "a", 'data-ref="passkey-backup-enroll"')).toBe("Add a second passkey on another device or a security key");
  });

  it("links the prompt to the enrollment path it was handed", async () => {
    const html = await passkeys({ backupPrompt: true, enrollPath: "/settings/keys/add" });
    expect(attrOf(html, 'data-ref="passkey-backup-enroll"', "href")).toBe("/settings/keys/add");
  });

  it("renders no prompt when the resolver did not ask for one", async () => {
    expect(tagOf(await passkeys(), 'data-ref="passkey-backup"')).toBe("");
  });
});

describe("PasskeyListView paths", () => {
  it("reads the rename and remove paths off the route map, credential id and all", async () => {
    const html = await passkeys();
    expect(attrOf(html, 'data-ref="credential-rename"', "href")).toBe("/account/passkeys/c1/edit");
    expect(attrOf(html, 'data-slot="form"', "hx-delete")).toBe("/account/passkeys/c1");
  });

  it("follows the mount point, so no path in the markup is a literal", async () => {
    const html = await passkeys({ paths: createAuthPaths(defineAccountRoutes("/settings")) });
    expect(attrOf(html, 'data-ref="credential-rename"', "href")).toBe("/settings/passkeys/c1/edit");
    expect(attrOf(html, 'data-slot="form"', "hx-delete")).toBe("/settings/passkeys/c1");
  });

  it("carries the CSRF token into the header htmx sends the delete on", async () => {
    expect(attrOf(await passkeys(), 'data-slot="form"', "hx-headers")).toBe("{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}");
  });

  it("renders no hidden token field, which htmx would serialize into the DELETE's URL", async () => {
    expect(await passkeys()).not.toContain('name="_csrf"');
  });

  it("marks its root with the id every row's remove form swaps the re-rendered list over", async () => {
    const html = await passkeys({ rows: [row(credential()), row(credential({ id: "c2" }), "csrf-2")] });
    expect(attrOf(html, 'data-slot="card"', "id")).toBe(AUTH_PASSKEY_LIST_ID);
    expect(valuesOf(html, "hx-target")).toEqual([`#${AUTH_PASSKEY_LIST_ID}`, `#${AUTH_PASSKEY_LIST_ID}`]);
    expect(valuesOf(html, "hx-swap")).toEqual(["outerHTML", "outerHTML"]);
  });
});

// A token is bound to one path, so a page-level token would 403 every row it was not minted for.
describe("PasskeyListView and the per-row token", () => {
  it("stamps each row's own token into that row's delete form", async () => {
    const html = await passkeys({ rows: [row(credential()), row(credential({ id: "c2" }), "csrf-2")] });
    expect(valuesOf(html, "hx-headers")).toEqual([
      "{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}",
      "{&quot;X-CSRF-Token&quot;:&quot;csrf-2&quot;}",
    ]);
  });

  // Pinned rather than assumed: the CSRF policy keys on the pathname, so one token per row
  // authorizes both writes only while both routes stay on the one path.
  it("holds the rename and the remove to one pathname, which is what lets one token cover both", () => {
    expect(ACCOUNT.passkeyRename({ id: "c1" })).toBe(ACCOUNT.passkeyRemove({ id: "c1" }));
  });
});
