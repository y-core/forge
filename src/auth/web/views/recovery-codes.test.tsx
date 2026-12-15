/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { DownloadButton } from "../../../ui/core/download-button";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { attrOf, attrsOf, elementOf, elementsOf, recoveryCodesOf, tagOf, textOf, valuesOf } from "../web.fixture";
import { RecoveryCodeField, RecoveryCodesView, recoveryCodesFilename } from "./recovery-codes";
import type { RecoveryCodesViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

const ISSUED = ["AAAA-BBBB-CCCC-DDDD-EEEE-FFFF", "GGGG-HHHH-IIII-JJJJ-KKKK-LLLL", "MMMM-NNNN-OOOO-PPPP-QQQQ-RRRR"];

const CONFIRM = "/account/recovery-codes/confirm";

const GENERATE = "/account/recovery-codes";

const UNSAVED = "Select the box once you have saved your recovery codes.";

const ALERT_ICON =
  '<svg data-slot="icon" class="me-2 inline-block size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>';

function codes(props: Partial<RecoveryCodesViewProps> = {}) {
  return render(
    <RecoveryCodesView
      remaining={null}
      generatePath={GENERATE}
      generateToken='csrf-generate'
      confirmPath={CONFIRM}
      confirmToken='csrf-confirm'
      host='auth.example.com'
      icon={AppIcon}
      {...props}
    />,
  );
}

const issuing = (props: Partial<RecoveryCodesViewProps> = {}) => codes({ issued: ISSUED, stagedCode: ISSUED[0], ...props });

const headingOf = (html: string, tag = "h1") => new RegExp(`<${tag}[^>]*>(.*?)</${tag}>`, "s").exec(html)?.[1] ?? "";

const stepsOf = (html: string) =>
  elementsOf(html, "li", 'data-slot="steps-step"').map((step) => ({
    state: attrOf(step, 'data-slot="steps-step"', "data-state"),
    label: textOf(step, "span", 'data-slot="steps-label"'),
  }));

const tokenOf = (html: string, action: string) => attrOf(elementOf(html, "form", `action="${action}"`), 'name="_csrf"', "value");

const confirmFormOf = (html: string) => elementOf(html, "form", `action="${CONFIRM}"`);

const textless = (markup: string) => markup.replace(/<[^>]*>/g, "");

const ONBOARDING = { steps: ["email-otp", "totp-app", "recovery-code"] } as const;

const SETUP_TRAIL = {
  trail: "Step 3 of 3",
  steps: [
    { state: "complete", label: "Email" },
    { state: "complete", label: "Authenticator app" },
    { state: "current", label: "Recovery codes" },
  ],
};

describe("RecoveryCodesView standing", () => {
  it("heads a first set as the onboarding's last step, and offers to generate one", async () => {
    const html = await codes({ onboarding: ONBOARDING });
    expect({
      heading: headingOf(html),
      trail: attrOf(html, 'data-slot="steps"', "aria-label"),
      steps: stepsOf(html),
      about: textOf(html, "span", 'data-ref="recovery-about"'),
      button: textOf(elementOf(html, "form", `action="${GENERATE}"`), "button", 'type="submit"'),
    }).toEqual({
      heading: "Set up recovery codes",
      ...SETUP_TRAIL,
      about: "Each code works once, in place of a second factor you can&#39;t reach.",
      button: "Generate recovery codes",
    });
  });

  it("draws no trail for a first set that is no onboarding's step, as when no second factor is mandatory", async () => {
    const html = await codes();
    expect({ heading: headingOf(html), trail: tagOf(html, 'data-slot="steps"') }).toEqual({ heading: "Set up recovery codes", trail: "" });
  });

  it("names the onboarding's own factors in the trail, so a passkey-only setup shows no authenticator app", async () => {
    const html = await codes({ onboarding: { steps: ["email-otp", "passkey", "recovery-code"] } });
    expect({ trail: attrOf(html, 'data-slot="steps"', "aria-label"), steps: stepsOf(html) }).toEqual({
      trail: "Step 3 of 3",
      steps: [
        { state: "complete", label: "Email" },
        { state: "complete", label: "Passkey" },
        { state: "current", label: "Recovery codes" },
      ],
    });
  });

  it("heads a confirmed set as the account's own, with no setup trail, and offers a new set", async () => {
    const html = await codes({ remaining: 3 });
    expect({
      heading: headingOf(html),
      trail: tagOf(html, 'data-slot="steps"'),
      button: textOf(elementOf(html, "form", `action="${GENERATE}"`), "button", 'type="submit"'),
    }).toEqual({ heading: "Your recovery codes", trail: "", button: "Generate a new set" });
  });

  it("tells a first set each code stands in once for a second factor out of reach, and a confirmed set only what is left", async () => {
    const descriptionOf = async (remaining: number | null) =>
      textless(textOf(await codes({ remaining }), "p", 'data-slot="auth-step-description"'));
    expect([await descriptionOf(null), await descriptionOf(3)]).toEqual([
      "Each code works once, in place of a second factor you can&#39;t reach.",
      "You have 3 unused recovery codes left.",
    ]);
  });

  it("counts the unused codes of a confirmed set, singular and plural", async () => {
    const one = await codes({ remaining: 1 });
    const many = await codes({ remaining: 7 });
    expect([textOf(one, "span", 'data-ref="recovery-remaining"'), textOf(many, "span", 'data-ref="recovery-remaining"')]).toEqual([
      "You have 1 unused recovery code left.",
      "You have 7 unused recovery codes left.",
    ]);
  });

  it("posts the generate form with its own token, and shows no codes and no confirmation before a set is staged", async () => {
    const html = await codes({ remaining: 3 });
    expect({
      token: tokenOf(html, GENERATE),
      confirm: elementsOf(html, "form", `action="${CONFIRM}"`),
      grid: recoveryCodesOf(html),
      download: tagOf(html, 'data-ref="recovery-download"'),
    }).toEqual({ token: "csrf-generate", confirm: [], grid: [], download: "" });
  });

  it("names a lapsed set in an alert above the generate form, which stays the way on", async () => {
    const html = await codes({ remaining: 3, error: "These codes are no longer waiting to be saved. Generate a new set." });
    expect({
      title: textOf(html, "div", 'data-slot="alert-title"'),
      error: textOf(html, "div", 'data-slot="alert-description"'),
      generate: tokenOf(html, GENERATE),
      confirm: elementsOf(html, "form", `action="${CONFIRM}"`),
    }).toEqual({
      title: "Your new codes were not saved",
      error: "These codes are no longer waiting to be saved. Generate a new set.",
      generate: "csrf-generate",
      confirm: [],
    });
  });
});

describe("RecoveryCodesView with an issued set", () => {
  it("heads the page as saving the codes, step 3 of 3 of an onboarding", async () => {
    const html = await issuing({ onboarding: ONBOARDING });
    expect({ heading: headingOf(html), trail: attrOf(html, 'data-slot="steps"', "aria-label"), steps: stepsOf(html) }).toEqual({
      heading: "Save your recovery codes",
      ...SETUP_TRAIL,
    });
  });

  it("shows every issued code once, in order, each its own cell of one grid", async () => {
    const html = await issuing();
    expect({ codes: recoveryCodesOf(html), grids: elementsOf(html, "ul", 'data-ref="recovery-codes"').length }).toEqual({
      codes: ISSUED,
      grids: 1,
    });
  });

  it("downloads the set as a .txt named after the auth host, one code per line", async () => {
    const attrs = attrsOf(await issuing(), 'data-ref="recovery-download"');
    expect({
      type: attrs.type,
      scope: attrs["data-scope"],
      value: attrs["data-download-value"],
      filename: attrs["data-download-filename"],
      mediaType: attrs["data-download-type"],
    }).toEqual({
      type: "button",
      scope: "download-button",
      value: `${ISSUED[0]}\n${ISSUED[1]}\n${ISSUED[2]}\n`,
      filename: "auth.example.com-recovery-codes.txt",
      mediaType: "text/plain;charset=utf-8",
    });
  });

  it("copies the whole set, one code per line, and prints the page, each a plain button named for its action", async () => {
    const html = await issuing();
    expect({
      copy: { name: textOf(html, "button", 'data-ref="recovery-copy"'), value: attrOf(html, 'data-ref="recovery-copy"', "data-copy-value") },
      print: { name: textOf(html, "button", 'data-ref="recovery-print"'), ...attrsOf(html, 'data-ref="recovery-print"') },
      download: textOf(html, "button", 'data-ref="recovery-download"'),
    }).toEqual({
      copy: { name: "Copy", value: `${ISSUED[0]}\n${ISSUED[1]}\n${ISSUED[2]}` },
      print: expect.objectContaining({ name: "Print", type: "button", "data-scope": "print-button" }),
      download: "Download",
    });
  });

  it("names the file recovery-codes.txt when the auth host's name is not known", async () => {
    expect(attrOf(await issuing({ host: undefined }), 'data-ref="recovery-download"', "data-download-filename")).toBe("recovery-codes.txt");
  });

  it("tells the user to keep the codes safe now, because they are not shown again", async () => {
    expect(textOf(await issuing(), "span", 'data-ref="recovery-keep-safe"')).toBe(
      "Keep these codes somewhere safe, such as a password manager — they won&#39;t be shown again.",
    );
  });

  it("asks for a selected box on the confirm path with its own token, posting one staged code back to name the set", async () => {
    const form = confirmFormOf(await issuing());
    expect({
      token: attrOf(form, 'name="_csrf"', "value"),
      named: attrsOf(form, 'name="code"'),
      box: attrsOf(form, 'name="saved"'),
      label: textless(textOf(form, "label", 'data-slot="checkbox-group-item"')),
    }).toEqual({
      token: "csrf-confirm",
      named: { type: "hidden", name: "code", value: ISSUED[0] },
      box: expect.objectContaining({ type: "checkbox", id: "field-saved", name: "saved", value: "yes", required: "" }),
      label: "I have saved my recovery codes",
    });
  });

  it("asks for no code to be typed: the confirmation holds no text field", async () => {
    expect(valuesOf(confirmFormOf(await issuing()), "type").filter((type) => type === "text")).toEqual([]);
  });

  it("submits inside the form with one full-width button, Continue", async () => {
    const form = confirmFormOf(await issuing());
    expect({
      name: textOf(form, "button", 'data-ref="recovery-continue"'),
      type: attrOf(form, 'data-ref="recovery-continue"', "type"),
      wide: attrOf(form, 'data-ref="recovery-continue"', "class").split(" ").includes("w-full"),
    }).toEqual({ name: "Continue", type: "submit", wide: true });
  });

  it("offers no second set while one is on screen, so the page holds one task", async () => {
    expect(elementsOf(await issuing(), "form", `action="${GENERATE}"`)).toEqual([]);
  });

  it("hands the codes over as a file only through the download button: no link, download attribute or data: URL", async () => {
    const html = await issuing();
    const openingTags = [...html.matchAll(/<([a-z][a-z0-9-]*)((?:\s+[a-z][a-z0-9:-]*(?:="[^"]*")?)*)\s*\/?>/g)];
    expect({
      anchors: openingTags.filter(([, name]) => name === "a").length,
      downloads: openingTags
        .flatMap(([, , attrs = ""]) => [...attrs.matchAll(/\s+([a-z][a-z0-9:-]*)(?:="[^"]*")?/g)].map((attr) => attr[1]))
        .filter((name) => name === "download"),
      dataUrls: valuesOf(html, "href").filter((href) => /^\s*data:/i.test(href)),
    }).toEqual({ anchors: 0, downloads: [], dataUrls: [] });
  });
});

describe("RecoveryCodesView regenerating a confirmed set", () => {
  it("uses the same page with no setup trail, and says the old codes keep working until the user continues", async () => {
    const html = await issuing({ remaining: 4 });
    expect({
      heading: headingOf(html),
      trail: tagOf(html, 'data-slot="steps"'),
      codes: recoveryCodesOf(html),
      old: textOf(html, "p", 'data-ref="recovery-old-codes"'),
      confirm: attrOf(confirmFormOf(html), 'name="code"', "value"),
    }).toEqual({
      heading: "Save your recovery codes",
      trail: "",
      codes: ISSUED,
      old: "Your old codes keep working until you continue.",
      confirm: ISSUED[0],
    });
  });

  it("says nothing of old codes on a first set, which has none", async () => {
    expect(elementOf(await issuing(), "p", 'data-ref="recovery-old-codes"')).toBe("");
  });
});

describe("RecoveryCodesView after a confirmation refused for its cleared box", () => {
  it("keeps the confirmation naming the same set, with the refusal inline and summarized, and shows no code again", async () => {
    const html = await codes({ stagedCode: ISSUED[1], fieldError: UNSAVED });
    const form = confirmFormOf(html);
    expect({
      heading: headingOf(html),
      named: attrOf(form, 'name="code"', "value"),
      invalid: attrOf(form, 'name="saved"', "aria-invalid"),
      inline: textOf(html, "p", 'id="field-saved-error"'),
      summary: valuesOf(elementOf(html, "div", 'data-ref="auth-error-summary"'), "href").filter((href) => href.startsWith("#")),
      grid: recoveryCodesOf(html),
      actions: [tagOf(html, 'data-ref="recovery-download"'), tagOf(html, 'data-ref="recovery-copy"'), tagOf(html, 'data-ref="recovery-print"')],
    }).toEqual({
      heading: "Save your recovery codes",
      named: ISSUED[1],
      invalid: "true",
      inline: `${ALERT_ICON}${UNSAVED}`,
      summary: ["#field-saved"],
      grid: [],
      actions: ["", "", ""],
    });
  });

  it("offers a new set beside the confirmation, for a user who did not save the codes", async () => {
    const html = await codes({ stagedCode: ISSUED[1], fieldError: UNSAVED });
    expect({ token: tokenOf(html, GENERATE), button: textOf(elementOf(html, "form", `action="${GENERATE}"`), "button", 'type="submit"') }).toEqual({
      token: "csrf-generate",
      button: "Generate a new set",
    });
  });
});

describe("recoveryCodesFilename", () => {
  const LONG_HOST = `${"a".repeat(240)}.example.com`;
  it.each([
    { host: "auth.example.com", filename: "auth.example.com-recovery-codes.txt" },
    { host: "Auth.Example.COM", filename: "auth.example.com-recovery-codes.txt" },
    { host: "localhost", filename: "localhost-recovery-codes.txt" },
    { host: "[::1]", filename: "1-recovery-codes.txt" },
    { host: ".hidden.", filename: "hidden-recovery-codes.txt" },
    { host: "", filename: "recovery-codes.txt" },
    { host: undefined, filename: "recovery-codes.txt" },
    { host: LONG_HOST, filename: `${"a".repeat(200)}-recovery-codes.txt` },
  ])("names the file for $host as $filename", ({ host, filename }) => {
    expect(recoveryCodesFilename(host)).toBe(filename);
  });

  it.each(["auth.example.com", "[::1]", "a:b/c\\d", `${"a".repeat(240)}.example.com`, "\u0000x"])(
    "names a file for %p that DownloadButton accepts",
    async (host) => {
      expect(await render(<DownloadButton value='x' filename={recoveryCodesFilename(host)} />)).not.toBe("");
    },
  );
});

describe("RecoveryCodeField", () => {
  it("is a text field named code, not a digit-by-digit input", async () => {
    const html = await render(<RecoveryCodeField fieldError={undefined} icon={AppIcon} />);
    expect(attrOf(html, 'name="code"', "type")).toBe("text");
  });
});

describe("RecoveryCodesView in its page", () => {
  it("names the registered app above the step when given one, and renders no journey line otherwise", async () => {
    expect({
      named: textOf(await issuing({ appName: "Notes" }), "span", 'data-ref="journey-app-name"'),
      unnamed: elementsOf(await issuing(), "p", 'data-ref="journey-app"'),
    }).toEqual({ named: "Notes", unnamed: [] });
  });

  it("renders the bare step and no <main> under a host page's own heading", async () => {
    const html = await issuing({ level: 2 });
    expect({ main: tagOf(html, 'data-slot="auth-layout"'), h2: headingOf(html, "h2") }).toEqual({ main: "", h2: "Save your recovery codes" });
  });
});
