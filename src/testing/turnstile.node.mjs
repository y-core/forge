// Generated from src/testing/turnstile.ts by `bun run gen:bundles` — do not edit.

// src/form/turnstile-testing-secrets.ts
var TURNSTILE_TESTING_SECRETS = Object.freeze({
  pass: "1x0000000000000000000000000000000AA",
  fail: "2x0000000000000000000000000000000AA",
  spent: "3x0000000000000000000000000000000AA"
});

// src/form/turnstile-keys.dev.ts
var TURNSTILE_TEST_KEYS = Object.freeze({
  site: Object.freeze({
    pass: "1x00000000000000000000AA",
    block: "2x00000000000000000000AB",
    invisible: "1x00000000000000000000BB",
    interactive: "3x00000000000000000000FF"
  }),
  secret: TURNSTILE_TESTING_SECRETS,
  token: "XXXX.DUMMY.TOKEN.XXXX"
});

// src/ui/contracts/turnstile-contract.ts
var TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js";
var TURNSTILE_SCRIPT_URL = `${TURNSTILE_SCRIPT_SRC}?render=explicit`;

// src/testing/turnstile.ts
var TURNSTILE_STAND_IN_RENDERED = "data-stand-in";
function standInScript(token) {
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
async function serveTurnstileStandIn(context, options = {}) {
  const body = standInScript(options.token ?? TURNSTILE_TEST_KEYS.token);
  await context.route(
    (url) => url.href.startsWith(TURNSTILE_SCRIPT_SRC),
    (route) => route.fulfill({ contentType: "text/javascript", body })
  );
}
export {
  TURNSTILE_STAND_IN_RENDERED,
  serveTurnstileStandIn
};
