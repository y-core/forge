/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, findTag, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { TURNSTILE_ATTRS } from "../contracts/turnstile-contract";
import { Turnstile } from "./turnstile";

const widget = (props: Omit<Parameters<typeof Turnstile>[0], "siteKey"> = {}) => render(<Turnstile siteKey='site-123' {...props} />);

const MOUNT_ATTRS = {
  "data-slot": "turnstile",
  "data-scope": "turnstile",
  "data-ref": "turnstile",
  [TURNSTILE_ATTRS.sitekey]: "site-123",
  [TURNSTILE_ATTRS.size]: "normal",
};

const FRAME = 'data-ref="turnstile-frame"';

const messageOf = (html: string, ref: string) => new RegExp(`data-ref="${ref}"[^>]*>([^<]*)<`).exec(html)?.[1];

describe("Turnstile", () => {
  it("renders the whole mount point exactly, both messages overridden, escaped and outside the reserved frame", async () => {
    expect(
      await widget({ size: "compact", class: "mt-4", unsupported: `Use Chrome's latest`, children: `Retry & reload <now>`, "data-note": "a&b" }),
    ).toBe(
      '<div data-slot="turnstile" data-scope="turnstile" data-ref="turnstile" data-sitekey="site-123" data-size="compact"' +
        ' class="mt-4" data-note="a&amp;b">' +
        '<div data-ref="turnstile-frame" class="h-35 w-37.5"></div>' +
        '<p data-ref="turnstile-fallback" hidden class="text-sm text-destructive-text">Retry &amp; reload &lt;now&gt;</p>' +
        '<p data-ref="turnstile-unsupported" hidden class="text-sm text-destructive-text">Use Chrome&#39;s latest</p></div>',
    );
  });

  it("hands the controller the sitekey and the size, and stamps no load, challenge or appearance at its default", async () => {
    expect(readAttributes(await widget())).toEqual(MOUNT_ATTRS);
  });

  it("ships a message for each failure mode, because the controller only unhides what the server wrote", async () => {
    const html = await widget();

    expect(messageOf(html, "turnstile-fallback")).toBe(
      "The security challenge couldn&#39;t load. Please disable any ad or script blockers for this site and reload the page.",
    );
    expect(messageOf(html, "turnstile-unsupported")).toBe(
      "This browser cannot run the security challenge. Please try again in a current version of Chrome, Edge, Firefox or Safari.",
    );
  });

  it("reserves the compact widget's published box, so the form does not jump when the widget paints", async () => {
    expect(diffClasses(await widget({ size: "compact" }), await widget(), FRAME)).toEqual({
      added: ["h-35", "w-37.5"],
      dropped: ["h-16.25", "w-75"],
    });
  });

  it("reserves the flexible widget's box as a full-width band with Cloudflare's floor", async () => {
    expect(diffClasses(await widget({ size: "flexible" }), await widget(), FRAME)).toEqual({ added: ["w-full", "min-w-75"], dropped: ["w-75"] });
  });

  it("puts a consumer class on the root, never on the reserved frame", async () => {
    const html = await widget({ class: "mt-4" });

    expect({ root: readClasses(html), frame: readClasses(html, FRAME) }).toEqual({ root: ["mt-4"], frame: ["h-16.25", "w-75"] });
  });

  it("reserves nothing for an appearance that shows the widget only when it must, so no permanent hole is left", async () => {
    const html = await widget({ appearance: "interaction-only" });

    expect(findTag(html, FRAME)).toBe('<div data-ref="turnstile-frame">');
    expect(readAttribute(html, TURNSTILE_ATTRS.appearance)).toBe("interaction-only");
  });

  it("carries the deferred challenge the controller passes to Cloudflare", async () => {
    expect(readAttribute(await widget({ challenge: "submit" }), TURNSTILE_ATTRS.challenge)).toBe("submit");
  });

  it("stamps neither attribute for the defaults named explicitly, so an opted-out page renders the markup it always did", async () => {
    expect(readAttributes(await widget({ challenge: "render", appearance: "always" }))).toEqual(MOUNT_ATTRS);
  });

  it("defers the load to the trigger it was given, so a widget below the fold costs nothing until it is reached", async () => {
    expect(readAttribute(await widget({ load: "focus" }), TURNSTILE_ATTRS.load)).toBe("focus");
  });

  it("carries all three token-scoping attributes, which is what makes expectedAction, expectedCData and a second widget reachable", async () => {
    expect(readAttributes(await widget({ action: "signup", cData: "order-4821", responseFieldName: "signup-token" }))).toEqual({
      ...MOUNT_ATTRS,
      [TURNSTILE_ATTRS.action]: "signup",
      [TURNSTILE_ATTRS.cData]: "order-4821",
      [TURNSTILE_ATTRS.responseFieldName]: "signup-token",
    });
  });

  it("carries the language and the iframe tabindex the controller passes to Cloudflare", async () => {
    expect(readAttributes(await widget({ language: "en-US", tabindex: 3 }))).toEqual({
      ...MOUNT_ATTRS,
      [TURNSTILE_ATTRS.language]: "en-US",
      [TURNSTILE_ATTRS.tabindex]: "3",
    });
  });
});
