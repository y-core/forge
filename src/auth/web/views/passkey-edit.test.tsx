/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import type { AuthCredential } from "../../types";
import { attrOf, attrsOf, elementOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, tagOf, textOf, valuesOf } from "../web.fixture";
import { AUTH_PASSKEY_EDIT_ID, PasskeyEditView } from "./passkey-edit";
import type { PasskeyEditViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

const CREATED_AT = 1735689600000;

const FIELD_REFUSAL = "Use a shorter name for this passkey.";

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

function edit(props: Partial<PasskeyEditViewProps> = {}) {
  return render(
    <PasskeyEditView
      credential={credential()}
      renamePath='/account/passkeys/c1'
      cancelPath='/account/passkeys'
      csrfToken='csrf-1'
      icon={AppIcon}
      {...props}
    />,
  );
}

describe("PasskeyEditView", () => {
  it("patches the rename path, with the CSRF token merged into `hx-headers`, swapping the answer over the view's own root", async () => {
    expect(tagOf(await edit(), 'data-slot="form"')).toBe(
      '<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}" class="flex flex-col gap-6" ' +
        'hx-patch="/account/passkeys/c1" hx-target="#auth-passkey-edit" hx-swap="outerHTML">',
    );
  });

  it("marks its page's <main> with the id its rename form targets, holding one h1 naming the passkey", async () => {
    const html = await edit();
    expect({
      main: attrOf(html, 'data-slot="auth-layout"', "id"),
      h1: [...html.matchAll(/<h1[^>]*>(.*?)<\/h1>/g)].map((match) => match[1]?.replace(/<[^>]+>/g, "")),
    }).toEqual({ main: AUTH_PASSKEY_EDIT_ID, h1: ["Work laptop"] });
  });

  it("renders the bare step with the id below level 1, for a host page holding its own <main>", async () => {
    const html = await edit({ level: 2 });
    expect({
      step: attrOf(html, 'data-slot="auth-step"', "id"),
      mains: html.match(/<main[\s>]/g),
      heading: textOf(html, "span", 'data-ref="credential-label"'),
    }).toEqual({ step: AUTH_PASSKEY_EDIT_ID, mains: null, heading: "Work laptop" });
  });

  it("sums up a refused name in the error summary, linking to the field", async () => {
    const html = await edit({ fieldError: FIELD_REFUSAL });
    expect([
      textOf(html, "div", 'data-slot="alert-title"'),
      attrOf(elementOf(html, "div", 'data-ref="auth-error-summary"'), 'data-slot="link"', "href"),
    ]).toEqual(["1 problem to fix", "#field-label"]);
  });

  it("renders exactly one submitted field beyond the CSRF input", async () => {
    expect(valuesOf(await edit(), "name")).toEqual(["_csrf", "label"]);
  });

  it("prefills the field with the name the credential carries, escaped", async () => {
    const html = await edit({ credential: credential({ label: HOSTILE_TEXT }) });
    expect(attrOf(html, 'id="field-label"', "value")).toBe(HOSTILE_TEXT_ESCAPED);
  });

  it("names an unlabeled credential in the heading and leaves the field empty", async () => {
    const html = await edit({ credential: credential({ label: null }) });
    expect(textOf(html, "span", 'data-ref="credential-label"')).toBe("Unnamed passkey");
    expect(attrOf(html, 'id="field-label"', "value")).toBe("");
  });

  it("dates the credential from its stored millisecond, machine-readable beside the text", async () => {
    expect(textOf(await edit(), "span", 'data-ref="credential-created"')).toBe(
      'Added <time datetime="2025-01-01T00:00:00.000Z" class="tabular-nums">2025-01-01</time>',
    );
  });

  it("carries the invalid triple on a refused name", async () => {
    const html = await edit({ fieldError: FIELD_REFUSAL });
    expect(attrsOf(html, 'data-slot="field"')["data-invalid"]).toBe("");
    expect(attrOf(html, 'id="field-label"', "aria-invalid")).toBe("true");
    expect(elementOf(html, "p", 'id="field-label-error"')).toBe(
      '<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-label-error">' +
        '<svg data-slot="icon" class="me-2 inline-block size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>' +
        `${FIELD_REFUSAL}</p>`,
    );
  });

  it("says nothing about the field until a submission was refused", async () => {
    const html = await edit();
    expect(tagOf(html, 'id="field-label-error"')).toBe("");
    expect(attrsOf(html, 'data-slot="field"')["data-invalid"]).toBe(undefined);
  });

  it("leaves the list reachable without a write, and submits from the one primary control", async () => {
    const html = await edit();
    expect(attrOf(html, 'data-ref="credential-rename-cancel"', "href")).toBe("/account/passkeys");
    expect([attrOf(html, 'data-ref="credential-rename-submit"', "type"), textOf(html, "button", 'data-ref="credential-rename-submit"')]).toEqual([
      "submit",
      "Save name",
    ]);
  });
});
