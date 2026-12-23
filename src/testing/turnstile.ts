import type { BrowserContext } from "@playwright/test";

import { TURNSTILE_TEST_KEYS } from "../form/turnstile-keys.dev";
import { TURNSTILE_SCRIPT_SRC } from "../ui/contracts/turnstile-contract";

/** The attribute the stand-in sets to `"rendered"` on each widget element it renders, the marker a spec waits on before submitting. @public */
export const TURNSTILE_STAND_IN_RENDERED = "data-stand-in";

/** What the stand-in widget hands back on execute. @public */
export interface TurnstileStandInOptions {
  /** `TURNSTILE_TEST_KEYS.token` by default; `{action}` and `{hostname}` in it become the widget's action and the page's hostname, and `{nonce}` a new value on each solve, so a siteverify of your own can refuse a token sent twice. */
  readonly token?: string;
}

function standInScript(token: string): string {
  return `
  (() => {
    const widgets = new Map();
    let rendered = 0;
    const field = (widget) => widget.params["response-field-name"] ?? "cf-turnstile-response";
    const find = (target) => (typeof target === "string" ? widgets.get(target) : [...widgets.values()].find((widget) => widget.el === target));
    window.turnstile = {
      render(el, params) {
        rendered += 1;
        const id = "stand-in-" + rendered;
        widgets.set(id, { el, params });
        el.setAttribute(${JSON.stringify(TURNSTILE_STAND_IN_RENDERED)}, "rendered");
        return id;
      },
      execute(target) {
        const widget = find(target);
        if (widget === undefined) return;
        let input = widget.el.querySelector("input[name='" + field(widget) + "']");
        if (input === null) {
          input = document.createElement("input");
          input.type = "hidden";
          input.name = field(widget);
          widget.el.appendChild(input);
        }
        input.value = ${JSON.stringify(token)}
          .replaceAll("{action}", () => widget.params.action ?? "")
          .replaceAll("{hostname}", () => location.hostname)
          .replaceAll("{nonce}", () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join(""));
        widget.params.callback?.(input.value);
      },
      reset(id) {
        const widget = widgets.get(id);
        const input = widget?.el.querySelector("input[name='" + field(widget) + "']");
        if (input) input.value = "";
      },
      remove(id) {
        widgets.delete(id);
      },
    };
  })();
`;
}

/** Serves every page in `context` a stand-in Turnstile script whose submit-mode widgets solve without reaching Cloudflare. @public */
export async function serveTurnstileStandIn(context: BrowserContext, options: TurnstileStandInOptions = {}): Promise<void> {
  const body = standInScript(options.token ?? TURNSTILE_TEST_KEYS.token);
  await context.route(
    (url) => url.href.startsWith(TURNSTILE_SCRIPT_SRC),
    (route) => route.fulfill({ contentType: "text/javascript", body }),
  );
}
