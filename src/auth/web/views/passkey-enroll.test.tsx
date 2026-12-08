/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import {
  PASSKEY,
  PASSKEY_CSRF_HEADER_ATTR,
  PASSKEY_MODE_ATTR,
  PASSKEY_OPTIONS_PATH_ATTR,
  PASSKEY_OPTIONS_TOKEN_ATTR,
  PASSKEY_REDIRECT_ATTR,
  PASSKEY_SCOPE,
  PASSKEY_VERIFY_PATH_ATTR,
  PASSKEY_VERIFY_TOKEN_ATTR,
} from "../../passkey-contract";
import {
  attrOf,
  attrsOf,
  authFactorGrid,
  elementOf,
  factorDemand,
  HOSTILE_TEXT,
  HOSTILE_TEXT_ESCAPED,
  tagOf,
  textOf,
  valuesOf,
} from "../web.fixture";
import { PasskeyEnrollView } from "./passkey-enroll";
import type { AuthPasskeyContract, PasskeyEnrollViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert" | "key">;

const CONTRACT: AuthPasskeyContract = {
  mode: "registration",
  optionsPath: "/auth/enroll/passkey/register/begin",
  verifyPath: "/auth/enroll/passkey/register/finish",
  optionsToken: "opt-tok",
  verifyToken: "ver-tok",
};

function enroll(props: Partial<PasskeyEnrollViewProps> = {}) {
  return render(
    <PasskeyEnrollView
      contract={CONTRACT}
      exit={{ kind: "signout", path: "/auth/signout", csrfToken: "csrf-signout" }}
      email='ada@example.com'
      icon={AppIcon}
      {...props}
    />,
  );
}

describe("PasskeyEnrollView contract attributes", () => {
  it("emits both CSRF tokens as their own attributes, with different values", async () => {
    expect(attrsOf(await enroll(), `data-scope="${PASSKEY_SCOPE}"`)).toEqual({
      "data-scope": PASSKEY_SCOPE,
      [PASSKEY_MODE_ATTR]: "registration",
      [PASSKEY_OPTIONS_PATH_ATTR]: "/auth/enroll/passkey/register/begin",
      [PASSKEY_VERIFY_PATH_ATTR]: "/auth/enroll/passkey/register/finish",
      [PASSKEY_OPTIONS_TOKEN_ATTR]: "opt-tok",
      [PASSKEY_VERIFY_TOKEN_ATTR]: "ver-tok",
      class: "flex flex-col gap-3",
    });
  });

  // A ceremony spans two endpoints and the CSRF policy binds a token to one path, so one token
  // used twice is a 403 on whichever endpoint it was not minted for.
  it("never emits the same token for both endpoints", async () => {
    const attrs = attrsOf(await enroll(), `data-scope="${PASSKEY_SCOPE}"`);
    expect(attrs[PASSKEY_OPTIONS_TOKEN_ATTR]).not.toBe(attrs[PASSKEY_VERIFY_TOKEN_ATTR]);
    expect([attrs[PASSKEY_OPTIONS_TOKEN_ATTR], attrs[PASSKEY_VERIFY_TOKEN_ATTR]]).toEqual(["opt-tok", "ver-tok"]);
  });

  it("carries the app's own CSRF header name only when it differs from the default", async () => {
    expect(attrsOf(await enroll(), `data-scope="${PASSKEY_SCOPE}"`)[PASSKEY_CSRF_HEADER_ATTR]).toBeUndefined();
    const named = await enroll({ contract: { ...CONTRACT, csrfHeader: "X-App-Csrf" } });
    expect(attrsOf(named, `data-scope="${PASSKEY_SCOPE}"`)[PASSKEY_CSRF_HEADER_ATTR]).toBe("X-App-Csrf");
  });

  it("carries the post-ceremony destination only when the loader supplied one", async () => {
    expect(attrsOf(await enroll(), `data-scope="${PASSKEY_SCOPE}"`)[PASSKEY_REDIRECT_ATTR]).toBeUndefined();
    const routed = await enroll({ contract: { ...CONTRACT, redirect: "/account/passkeys" } });
    expect(attrsOf(routed, `data-scope="${PASSKEY_SCOPE}"`)[PASSKEY_REDIRECT_ATTR]).toBe("/account/passkeys");
  });
});

describe("PasskeyEnrollView markup", () => {
  it("gives the nickname field a label and an accessible name derived from the field helpers", async () => {
    const html = await enroll();
    expect(tagOf(html, `data-ref="${PASSKEY.nickname}"`)).toBe(
      '<input data-slot="input" data-size="md" class="state-busy state-disabled state-invalid field-chrome focus-ring h-control-md text-sm" ' +
        `data-ref="${PASSKEY.nickname}" autocomplete="off" id="field-nickname" name="nickname" aria-describedby="field-nickname-description">`,
    );
    expect(elementOf(html, "label", 'for="field-nickname"')).toBe(
      '<label data-slot="field-label" class="flex w-fit items-center gap-2 text-sm leading-snug font-medium text-foreground ' +
        'group-data-[disabled]/field:opacity-50" for="field-nickname">Name this passkey</label>',
    );
  });

  it("names the account the enrollment is for, escaped", async () => {
    expect(textOf(await enroll({ email: HOSTILE_TEXT }), "div", 'data-slot="card-description"')).toBe(
      `Your account needs a second factor before you can continue. Signed in as ${HOSTILE_TEXT_ESCAPED}.`,
    );
  });

  it("renders the unsupported fallback hidden, so a browser without WebAuthn is told rather than stuck", async () => {
    expect(elementOf(await enroll(), "p", `data-ref="${PASSKEY.unsupported}"`)).toBe(
      `<p data-ref="${PASSKEY.unsupported}" hidden class="max-w-prose text-sm text-pretty text-muted-foreground">` +
        "This browser cannot create passkeys. Open this page in a current Chrome, Edge, Firefox or Safari.</p>",
    );
  });

  it("opens no second live region", async () => {
    expect(valuesOf(await enroll(), "aria-live")).toEqual([]);
  });

  it("names a refusal in a titled destructive alert", async () => {
    const html = await enroll({ error: "That passkey is already registered." });
    expect(textOf(html, "div", 'data-slot="alert-title"')).toBe("Enrollment failed");
    expect(textOf(html, "div", 'data-slot="alert-description"')).toBe("That passkey is already registered.");
  });

  it("renders no alert at all when nothing was refused", async () => {
    expect(elementOf(await enroll(), "div", 'data-slot="alert"')).toBe("");
  });
});

// The other half of the distinction `verify.test.tsx` pins: this is the page an *enrollment* demand
// lands on, and nothing about it reads as a step-up.
describe("PasskeyEnrollView and the step-up/enrollment distinction", () => {
  it("is the page for an enrollment demand, and renders a registration ceremony rather than a code field", async () => {
    const cell = authFactorGrid([]).find((entry) => entry.label === "passkey+totp-app / mandatory:passkey");
    expect(await factorDemand(cell as never)).toEqual({ status: "enrollment-required", kinds: ["passkey"], stepUpKinds: [] });

    const html = await enroll();
    expect(textOf(html, "h1", 'class="text-xl"')).toBe("Add a passkey");
    expect(attrsOf(html, `data-scope="${PASSKEY_SCOPE}"`)[PASSKEY_MODE_ATTR]).toBe("registration");
    expect(tagOf(html, 'id="field-code"')).toBe("");
  });
});

describe("PasskeyEnrollView sign-out", () => {
  it("submits the sign-out rather than linking it, since only the POST ends a session", async () => {
    const html = await enroll();
    expect(attrOf(html, 'data-ref="signout"', "type")).toBe("submit");
    expect(tagOf(html, 'href="/auth/signout"')).toBe("");
  });

  it("posts to the sign-out path with the token the route needs, so the CSRF policy admits it", async () => {
    const html = await enroll();
    expect(attrOf(html, 'data-slot="form"', "method")).toBe("post");
    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/auth/signout");
    expect(attrOf(html, 'data-slot="form-csrf"', "value")).toBe("csrf-signout");
  });
});

describe("PasskeyEnrollView exit", () => {
  const back = { kind: "back", path: "/account/passkeys" } as const;

  it("tells a visitor owing the factor that the account needs it, and offers a sign-out form as the way off the page", async () => {
    const html = await enroll();
    expect(textOf(html, "div", 'data-slot="card-description"')).toBe(
      "Your account needs a second factor before you can continue. Signed in as ada@example.com.",
    );
    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/auth/signout");
    expect(tagOf(html, 'data-slot="link"')).toBe("");
  });

  it("tells a visitor adding another passkey what one is, with no claim that anything is owed", async () => {
    expect(textOf(await enroll({ exit: back }), "div", 'data-slot="card-description"')).toBe(
      "Use this device&#39;s screen lock or a security key as a second factor. Signed in as ada@example.com.",
    );
  });

  it("links a visitor adding another passkey back to the list, and renders no sign-out form that would end their session", async () => {
    const html = await enroll({ exit: back });
    expect(attrOf(html, 'data-slot="link"', "href")).toBe("/account/passkeys");
    expect(textOf(html, "a", 'data-slot="link"')).toBe("Back to your passkeys");
    expect(tagOf(html, 'data-slot="form"')).toBe("");
    expect(tagOf(html, 'data-ref="signout"')).toBe("");
  });

  it("keeps the heading and the registration ceremony whichever way off the page it offers", async () => {
    for (const exit of [undefined, back]) {
      const html = await enroll(exit === undefined ? {} : { exit });
      expect([textOf(html, "h1", 'class="text-xl"'), attrsOf(html, `data-scope="${PASSKEY_SCOPE}"`)[PASSKEY_MODE_ATTR]]).toEqual([
        "Add a passkey",
        "registration",
      ]);
    }
  });
});
