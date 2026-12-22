import { describe, expect, it } from "bun:test";

import { RequestContext } from "@remix-run/fetch-router";

import type { AppContext } from "../../context/types";
import { CSRF_FIELD_DEFAULT, CSRF_HEADER_DEFAULT } from "../../form/constants";
import { csrfMinterCtx } from "../../form/csrf";
import { csrfFieldCtx, csrfHeaderCtx } from "../../form/csrf-context";
import { cfHeadersTrustedCtx } from "../../security/request-id";
import { createTestContext } from "../../testing/context";
import { TURNSTILE_ACTION_PATTERN } from "../../ui/contracts/turnstile-contract";
import { PASSKEY_CSRF_HEADER_DEFAULT } from "../passkey-contract";
import { APPROVAL_TURNSTILE_ACTION } from "./approval";
import {
  AUTH_TURNSTILE_ACTIONS,
  authCsrfNames,
  authNow,
  authPasskeyContract,
  authReturnPath,
  authReturnQuery,
  authServices,
  authSettledPath,
  authTurnstileCheck,
  authTurnstileWidget,
  requireAuthTurnstile,
  resolveAuthPublicOrigin,
  turnstileCheckFor,
  turnstileWidgetFor,
} from "./options";
import type { AuthTurnstileFlow, AuthTurnstileOptions, AuthWebOptions } from "./types";
import { createFakeAuthServices, createFakeAuthWebOptions } from "./web.fixture";

function context(url: string): AppContext {
  const c = new RequestContext(new Request(url));
  csrfMinterCtx.set(c, (path) => Promise.resolve(`csrf-for:${path}`));
  return c as unknown as AppContext;
}

describe("authNow", () => {
  it("reads the injected clock rather than the wall clock", () => {
    expect(authNow(createFakeAuthWebOptions({ now: () => 42 }))).toBe(42);
  });
});

describe("authServices", () => {
  it("builds this request's services once, however many callers ask for them", async () => {
    let calls = 0;
    const options = createFakeAuthWebOptions({
      resolveServices: () => {
        calls++;
        return createFakeAuthServices();
      },
    });
    const c = context("https://app.example/account/passkeys");

    const first = await authServices(c, options);
    const second = await authServices(c, options);
    expect(calls).toBe(1);
    expect(second).toBe(first);
  });

  it("keeps two option sets' services apart on one request, each built by its own resolver", async () => {
    const one = createFakeAuthServices();
    const two = createFakeAuthServices();
    const first = createFakeAuthWebOptions({ resolveServices: () => one });
    const second = createFakeAuthWebOptions({ resolveServices: () => two });
    const c = context("https://app.example/account/passkeys");

    const [a, b] = [await authServices(c, first), await authServices(c, second)];
    expect([a.sessions === one.sessions, b.sessions === two.sessions, (await authServices(c, first)) === a]).toEqual([true, true, true]);
  });

  it("memoizes the promise, so two parallel callers share one build rather than racing two", async () => {
    let calls = 0;
    const options = createFakeAuthWebOptions({
      resolveServices: async () => {
        calls++;
        await Promise.resolve();
        return createFakeAuthServices();
      },
    });
    const c = context("https://app.example/account/passkeys");

    const [first, second] = await Promise.all([authServices(c, options), authServices(c, options)]);
    expect(calls).toBe(1);
    expect(second).toBe(first);
  });

  it("builds again for a second request, since a ceremony is bound to its own session", async () => {
    let calls = 0;
    const options = createFakeAuthWebOptions({
      resolveServices: () => {
        calls++;
        return createFakeAuthServices();
      },
    });
    await authServices(context("https://app.example/a"), options);
    await authServices(context("https://app.example/b"), options);
    expect(calls).toBe(2);
  });
});

describe("authSettledPath", () => {
  it("falls back to the passkey page when the consumer named none", () => {
    expect(authSettledPath(createFakeAuthWebOptions())).toBe("/account/passkeys");
  });

  it("uses the consumer's own landing page when one is named", () => {
    expect(authSettledPath(createFakeAuthWebOptions({ settledPath: "/dashboard" }))).toBe("/dashboard");
  });
});

describe("authReturnPath", () => {
  it("takes a same-origin return-to off the query string", () => {
    expect(authReturnPath(context("http://localhost/auth/verify?next=%2Faccount%2Ftotp"), createFakeAuthWebOptions())).toBe("/account/totp");
  });

  it("refuses an off-origin return-to and lands on the settled page instead", () => {
    expect(authReturnPath(context("http://localhost/auth/verify?next=https%3A%2F%2Fevil.example"), createFakeAuthWebOptions())).toBe(
      "/account/passkeys",
    );
  });

  it("reads the parameter name the consumer configured", () => {
    const options = createFakeAuthWebOptions({ returnParam: "back" });
    expect(authReturnPath(context("http://localhost/auth/verify?back=%2Faccount%2Ftotp"), options)).toBe("/account/totp");
  });
});

describe("authReturnQuery", () => {
  it("carries a same-origin return-to onto the path, encoded as one parameter", () => {
    const carried = authReturnQuery(context("http://localhost/auth/signin?next=%2Faccount%2Ftotp"), createFakeAuthWebOptions(), "/auth/signin");
    expect(carried).toBe("/auth/signin?next=%2Faccount%2Ftotp");
  });

  it("drops an off-origin return-to rather than rendering it into a form action", () => {
    const options = createFakeAuthWebOptions();
    expect(authReturnQuery(context("http://localhost/auth/signin?next=https%3A%2F%2Fevil.example"), options, "/auth/signin")).toBe("/auth/signin");
    expect(authReturnQuery(context("http://localhost/auth/signin?next=%2F%2Fevil.example"), options, "/auth/signin")).toBe("/auth/signin");
  });

  it("leaves the path alone when this request asked to return nowhere", () => {
    expect(authReturnQuery(context("http://localhost/auth/signin"), createFakeAuthWebOptions(), "/auth/signin")).toBe("/auth/signin");
  });

  it("reads the parameter name the consumer configured", () => {
    const options = createFakeAuthWebOptions({ returnParam: "back" });
    expect(authReturnQuery(context("http://localhost/auth/signin?back=%2Faccount%2Ftotp"), options, "/auth/signin")).toBe(
      "/auth/signin?back=%2Faccount%2Ftotp",
    );
  });
});

describe("authPasskeyContract", () => {
  it("mints one token per endpoint, and never the same value for both", async () => {
    const contract = await authPasskeyContract(context("http://localhost/auth/signin"), "authentication", "/begin", "/finish", "/home");

    expect(contract).toEqual({
      mode: "authentication",
      optionsPath: "/begin",
      verifyPath: "/finish",
      optionsToken: "csrf-for:/begin",
      verifyToken: "csrf-for:/finish",
      redirect: "/home",
    });
  });

  it("leaves the header off when it is the controller's own default, and names one the app renamed", async () => {
    const contractUnder = async (header: string) => {
      const c = context("http://localhost/auth/signin");
      csrfHeaderCtx.set(c, header);
      return (await authPasskeyContract(c, "authentication", "/begin", "/finish", "/home")).csrfHeader;
    };

    expect([await contractUnder(PASSKEY_CSRF_HEADER_DEFAULT), await contractUnder("X-Csrf")]).toEqual([undefined, "X-Csrf"]);
  });
});

describe("authCsrfNames", () => {
  it("answers nothing for the CSRF policy's default header, and the header for a renamed one", () => {
    const headerUnder = (header?: string) => {
      const c = context("http://localhost/auth/signin");
      if (header !== undefined) csrfHeaderCtx.set(c, header);
      return authCsrfNames(c);
    };

    expect([headerUnder(), headerUnder(CSRF_HEADER_DEFAULT), headerUnder("X-Csrf")]).toEqual([{}, {}, { csrfHeader: "X-Csrf" }]);
  });

  it("answers nothing for the CSRF policy's default field, and the field for a renamed one", () => {
    const fieldUnder = (field?: string) => {
      const c = context("http://localhost/auth/signin");
      if (field !== undefined) csrfFieldCtx.set(c, field);
      return authCsrfNames(c);
    };

    expect([fieldUnder(), fieldUnder(CSRF_FIELD_DEFAULT), fieldUnder("app_csrf")]).toEqual([{}, {}, { csrfField: "app_csrf" }]);
  });
});

const FLOWS: readonly AuthTurnstileFlow[] = ["signin", "signup", "verify", "resend", "emailChange"];

const KEYS = { siteKey: "site-key-public", secretKey: "secret-key-private" };

function boundContext(url: string, headers: Record<string, string> = {}): AppContext {
  return createTestContext(new Request(url, { headers }), {
    env: { TURNSTILE_SITE_KEY: "site-from-env", TURNSTILE_SECRET_KEY: "secret-from-env" },
  });
}

function guarded(turnstile: Partial<AuthTurnstileOptions> = {}) {
  return createFakeAuthWebOptions({ turnstile: { keys: () => KEYS, verify: () => ({ expectedHostname: "app.example" }), ...turnstile } });
}

describe("authTurnstileCheck and authTurnstileWidget", () => {
  it("throw naming `auth/web` and `turnstile` for every flow when options cast past the type carry none", async () => {
    const c = context("https://app.example/auth/signin");
    const { turnstile: _, ...untyped } = createFakeAuthWebOptions();
    const options = untyped as unknown as AuthWebOptions;
    for (const flow of FLOWS) {
      await expect(authTurnstileCheck(c, options, flow)).rejects.toThrow("auth/web: no `turnstile` was passed");
      await expect(authTurnstileWidget(c, options, flow)).rejects.toThrow("auth/web: no `turnstile` was passed");
    }
  });

  it("bind every flow to its own action", async () => {
    const c = context("https://app.example/auth/verify");
    const options = guarded();
    const bound = [];
    for (const flow of FLOWS) {
      bound.push({
        flow,
        check: (await authTurnstileCheck(c, options, flow))?.verify.expectedAction,
        widget: (await authTurnstileWidget(c, options, flow))?.action,
      });
    }
    expect(bound).toEqual([
      { flow: "signin", check: "auth-signin", widget: "auth-signin" },
      { flow: "signup", check: "auth-signup", widget: "auth-signup" },
      { flow: "verify", check: "auth-verify", widget: "auth-verify" },
      { flow: "resend", check: "auth-resend", widget: "auth-resend" },
      { flow: "emailChange", check: "auth-email-change", widget: "auth-email-change" },
    ]);
  });
});

describe("requireAuthTurnstile", () => {
  it("answers the options' own turnstile", () => {
    const options = guarded();
    expect(requireAuthTurnstile("caller", options)).toBe(options.turnstile);
  });

  it("throws naming the caller when options cast past the type carry none", () => {
    const { turnstile: _, ...untyped } = createFakeAuthWebOptions();
    expect(() => requireAuthTurnstile("createSigninActions", untyped as unknown as AuthWebOptions)).toThrow(
      "createSigninActions: no `turnstile` was passed",
    );
  });
});

describe("authTurnstileCheck", () => {
  it("binds forge's own action over one a consumer's verify slipped past the type", async () => {
    const c = context("https://app.example/auth/signin");
    const options = guarded({ verify: () => ({ expectedHostname: "app.example", expectedAction: "auth-signup" }) as never });

    expect((await authTurnstileCheck(c, options, "signin"))?.verify.expectedAction).toBe("auth-signin");
  });

  it("verifies against the secret from keys, the default token field, and the consumer's hostname and remote address", async () => {
    const c = context("https://app.example/auth/signin");
    const options = guarded({ verify: () => ({ expectedHostname: "apex.example", remoteIp: "203.0.113.7" }) });

    expect(await authTurnstileCheck(c, options, "signin")).toEqual({
      secretKey: "secret-key-private",
      verify: { expectedHostname: "apex.example", remoteIp: "203.0.113.7", expectedAction: "auth-signin", tokenField: "cf-turnstile-response" },
    });
  });

  it("with neither keys nor verify, reads the secret off the bindings and the constraints off a request whose chain trusts Cloudflare headers", async () => {
    const c = boundContext("https://app.example/auth/signin", { "CF-Connecting-IP": "203.0.113.7" });
    cfHeadersTrustedCtx.set(c, true);

    expect(await authTurnstileCheck(c, createFakeAuthWebOptions({ turnstile: {} }), "signin")).toEqual({
      secretKey: "secret-from-env",
      verify: { expectedHostname: "app.example", remoteIp: "203.0.113.7", expectedAction: "auth-signin", tokenField: "cf-turnstile-response" },
    });
  });

  it("refuses to build a check when the bindings carry no secret, naming the key", async () => {
    const c = createTestContext(new Request("https://app.example/auth/signin"), { env: { TURNSTILE_SITE_KEY: "site-from-env" } });

    await expect(authTurnstileCheck(c, createFakeAuthWebOptions({ turnstile: {} }), "signin")).rejects.toThrow(
      "Invalid environment: TURNSTILE_SECRET_KEY: missing",
    );
  });

  it("reads the keys and constraints off the request it is asked for", async () => {
    const c = context("https://app.example/auth/signin");
    const seen: unknown[] = [];
    const options = guarded({
      keys: (request) => {
        seen.push(request);
        return KEYS;
      },
      verify: (request) => {
        seen.push(request);
        return { expectedHostname: "app.example" };
      },
    });

    await authTurnstileCheck(c, options, "signin");
    expect(seen).toEqual([c, c]);
  });
});

describe("authTurnstileWidget", () => {
  it("with no keys, hands the view the site key the bindings carry", async () => {
    const widget = await authTurnstileWidget(
      boundContext("https://app.example/auth/signin"),
      createFakeAuthWebOptions({ turnstile: {} }),
      "signin",
    );

    expect(widget).toEqual({ siteKey: "site-from-env", action: "auth-signin" });
  });

  it("hands the view the site key and the action, and nothing that could carry the secret", async () => {
    const widget = await authTurnstileWidget(context("https://app.example/auth/signin"), guarded(), "signin");

    expect({ keys: Object.keys(widget ?? {}).sort(), widget }).toEqual({
      keys: ["action", "siteKey"],
      widget: { siteKey: "site-key-public", action: "auth-signin" },
    });
  });
});

describe("turnstileCheckFor and turnstileWidgetFor", () => {
  const turnstile = { keys: () => KEYS, verify: () => ({ expectedHostname: "app.example" }) };

  it("bind the action they are given, so a form outside the auth flows gets a token of its own", async () => {
    const c = context("https://app.example/approve");

    expect({ check: await turnstileCheckFor(c, turnstile, "approval"), widget: await turnstileWidgetFor(c, turnstile, "approval") }).toEqual({
      check: {
        secretKey: "secret-key-private",
        verify: { expectedHostname: "app.example", expectedAction: "approval", tokenField: "cf-turnstile-response" },
      },
      widget: { siteKey: "site-key-public", action: "approval" },
    });
  });

  it("read each key from its own binding alone when no keys override is given", async () => {
    const onlySecret = createTestContext(new Request("https://app.example/approve"), { env: { TURNSTILE_SECRET_KEY: "secret-from-env" } });
    const onlySite = createTestContext(new Request("https://app.example/approve"), { env: { TURNSTILE_SITE_KEY: "site-from-env" } });
    const defaults = { verify: () => ({ expectedHostname: "app.example" }) };

    expect({
      check: await turnstileCheckFor(onlySecret, defaults, "approval"),
      widget: await turnstileWidgetFor(onlySite, {}, "approval"),
    }).toEqual({
      check: {
        secretKey: "secret-from-env",
        verify: { expectedHostname: "app.example", expectedAction: "approval", tokenField: "cf-turnstile-response" },
      },
      widget: { siteKey: "site-from-env", action: "approval" },
    });
  });
});

describe("AUTH_TURNSTILE_ACTIONS", () => {
  it("names every flow with an action Cloudflare accepts, and no two flows alike nor alike the approval prompt's", () => {
    const actions = [...FLOWS.map((flow) => AUTH_TURNSTILE_ACTIONS[flow]), APPROVAL_TURNSTILE_ACTION];
    expect({
      outside: actions.filter((action) => !TURNSTILE_ACTION_PATTERN.test(action)),
      distinct: new Set(actions).size === actions.length,
    }).toEqual({ outside: [], distinct: true });
  });
});

describe("resolveAuthPublicOrigin", () => {
  const at = (url: string) => createTestContext(new Request(url));
  const refusal = (origin: string) =>
    new Error(
      `registerThing: \`publicOrigin\` must be the https origin browsers reach this Worker on, such as "https://example.com", with no path or trailing slash (got ${JSON.stringify(origin)}).`,
    );

  it("answers each request's own origin without one", () => {
    const read = resolveAuthPublicOrigin("registerThing", undefined);
    expect([read(at("http://localhost/authorize")), read(at("https://internal.example.test:8787/x"))]).toEqual([
      "http://localhost",
      "https://internal.example.test:8787",
    ]);
  });

  it.each(["https://auth.example.test", "https://auth.example.test:8443"])(
    "answers the configured %s whatever origin the request reached",
    (origin) => {
      const read = resolveAuthPublicOrigin("registerThing", origin);
      expect([read(at("http://localhost/authorize")), read(at("https://other.example.test/"))]).toEqual([origin, origin]);
    },
  );

  it("asks a function on every request, handing it that request's context", () => {
    const seen: string[] = [];
    const read = resolveAuthPublicOrigin("registerThing", (c) => (seen.push(c.url.host), `https://${c.url.hostname}.public.test`));
    expect({ answers: [read(at("http://a.internal/x")), read(at("http://b.internal/y"))], seen }).toEqual({
      answers: ["https://a.internal.public.test", "https://b.internal.public.test"],
      seen: ["a.internal", "b.internal"],
    });
  });

  it.each([
    { label: "an http origin", origin: "http://auth.example.test" },
    { label: "a trailing slash", origin: "https://auth.example.test/" },
    { label: "a path", origin: "https://auth.example.test/sso" },
    { label: "no scheme", origin: "auth.example.test" },
    { label: "an uppercase host", origin: "https://Auth.example.test" },
    { label: "a wildcard host", origin: "https://*.example.test" },
  ])("throws when it is built, naming publicOrigin and the operation, on $label", ({ origin }) => {
    expect(() => resolveAuthPublicOrigin("registerThing", origin)).toThrow(refusal(origin));
  });

  it("throws on the call a function answers an invalid origin on, and not before", () => {
    const answers = ["https://auth.example.test", "http://auth.example.test"];
    const read = resolveAuthPublicOrigin("registerThing", () => answers.shift() ?? "");
    expect(read(at("http://localhost/"))).toBe("https://auth.example.test");
    expect(() => read(at("http://localhost/"))).toThrow(refusal("http://auth.example.test"));
  });
});
