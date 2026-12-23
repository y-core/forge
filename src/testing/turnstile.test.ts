import { describe, expect, it } from "bun:test";

import type { BrowserContext } from "@playwright/test";

import { TURNSTILE_TEST_KEYS } from "../form/turnstile-keys.dev";
import { TURNSTILE_SCRIPT_SRC, TURNSTILE_SCRIPT_URL } from "../ui/contracts/turnstile-contract";
import { TURNSTILE_STAND_IN_RENDERED, serveTurnstileStandIn } from "./turnstile";
import type { TurnstileStandInOptions } from "./turnstile";

type Fulfilled = { contentType: string; body: string };

async function routeStandIn(options?: TurnstileStandInOptions) {
  const routes: { matches: (url: URL) => boolean; fulfil: () => Promise<Fulfilled> }[] = [];
  const context = {
    route: async (matches: (url: URL) => boolean, handler: (route: { fulfill: (answer: Fulfilled) => Promise<void> }) => Promise<void>) => {
      routes.push({
        matches,
        fulfil: async () => {
          let fulfilled: Fulfilled | undefined;
          await handler({ fulfill: async (answer) => void (fulfilled = answer) });
          if (fulfilled === undefined) throw new Error("the stand-in route did not fulfil");
          return fulfilled;
        },
      });
    },
  };
  await serveTurnstileStandIn(context as unknown as BrowserContext, options);
  const [route] = routes;
  if (route === undefined || routes.length !== 1) throw new Error(`expected one route, got ${routes.length}`);
  return route;
}

function runExecute(script: string, params: Record<string, unknown>, hostname: string) {
  const input = { type: "", name: "", value: "" };
  const el = { attributes: new Map<string, string>(), appended: [] as unknown[] };
  const widgetEl = {
    setAttribute: (name: string, value: string) => el.attributes.set(name, value),
    querySelector: () => (el.appended.length === 0 ? null : input),
    appendChild: (child: unknown) => el.appended.push(child),
  };
  const page = { turnstile: undefined as { render: (el: unknown, params: unknown) => string; execute: (id: string) => void } | undefined };
  const document = { createElement: () => input };
  // eslint-disable-next-line typescript/no-implied-eval -- runs the fulfilled script string against stub globals, as a page would
  new Function("window", "document", "location", script)(page, document, { hostname });
  const id = page.turnstile?.render(widgetEl, params) ?? "";
  page.turnstile?.execute(id);
  return { attributes: Object.fromEntries(el.attributes), input };
}

describe("serveTurnstileStandIn", () => {
  it.each([
    { url: TURNSTILE_SCRIPT_SRC, matched: true },
    { url: TURNSTILE_SCRIPT_URL, matched: true },
    { url: "https://challenges.cloudflare.com/turnstile/v0/siteverify", matched: false },
    { url: "https://example.com/turnstile/v0/api.js", matched: false },
  ])("routes $url: $matched", async ({ url, matched }) => {
    const route = await routeStandIn();
    expect(route.matches(new URL(url))).toBe(matched);
  });

  it("fulfils the script as JavaScript that marks the widget rendered and hands back the testing token by default", async () => {
    const { contentType, body } = await (await routeStandIn()).fulfil();
    const callbacks: string[] = [];
    const ran = runExecute(body, { callback: (token: string) => callbacks.push(token) }, "example.com");
    expect({ contentType, ...ran, callbacks }).toStrictEqual({
      contentType: "text/javascript",
      attributes: { [TURNSTILE_STAND_IN_RENDERED]: "rendered" },
      input: { type: "hidden", name: "cf-turnstile-response", value: TURNSTILE_TEST_KEYS.token },
      callbacks: [TURNSTILE_TEST_KEYS.token],
    });
  });

  it("names the hidden input by the widget's response-field-name", async () => {
    const { body } = await (await routeStandIn({ token: "fixed" })).fulfil();
    expect(runExecute(body, { "response-field-name": "challenge" }, "example.com").input).toStrictEqual({
      type: "hidden",
      name: "challenge",
      value: "fixed",
    });
  });

  it("fills {action} and {hostname} in the token from the widget's action and the page's hostname", async () => {
    const { body } = await (await routeStandIn({ token: "stand-in:{action}@{hostname}" })).fulfil();
    expect(runExecute(body, { action: "signin" }, "localhost").input.value).toBe("stand-in:signin@localhost");
  });

  it("fills {action} with nothing for a widget that names no action", async () => {
    const { body } = await (await routeStandIn({ token: "a:{action}:b" })).fulfil();
    expect(runExecute(body, {}, "localhost").input.value).toBe("a::b");
  });

  it("fills {nonce} with a new value on each solve", async () => {
    const { body } = await (await routeStandIn({ token: "{action}#{nonce}" })).fulfil();
    const [first, second] = [1, 2].map(() => runExecute(body, { action: "signin" }, "localhost").input.value);
    expect([first, second]).toEqual([1, 2].map(() => expect.stringMatching(/^signin#[0-9a-f]{32}$/)));
    expect(first).not.toBe(second);
  });

  it("carries a token holding quotes or a $ pattern into the page verbatim", async () => {
    const token = `q"'$&\\{hostname}`;
    const { body } = await (await routeStandIn({ token })).fulfil();
    expect(runExecute(body, {}, "h").input.value).toBe(`q"'$&\\h`);
  });
});
