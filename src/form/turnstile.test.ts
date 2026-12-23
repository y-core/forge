import { afterEach, describe, expect, it } from "bun:test";

import { verifyTurnstile, verifyTurnstileWith } from "./turnstile";
import { TURNSTILE_TEST_KEYS } from "./turnstile-keys.dev";
import { isTurnstileTestingSecret } from "./turnstile-testing-secrets";

const SECRET = "test-secret-key";
const TESTING_SECRET = TURNSTILE_TEST_KEYS.secret.pass;
const HOSTNAME = "example.com";
const TURNSTILE_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

let savedFetch: typeof globalThis.fetch;

afterEach(() => {
  if (savedFetch) globalThis.fetch = savedFetch;
});

const verifyInDevelopment = (formData: FormData, secretKey: string, options: Parameters<typeof verifyTurnstile>[2]) =>
  verifyTurnstileWith(formData, secretKey, options, isTurnstileTestingSecret);

function createFakeFetch(response: object, status = 200) {
  savedFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(response), { status });
}

function withCapturedRequest(fn: (request: { url: string; body?: string; signal?: AbortSignal }) => Response | Promise<Response>) {
  savedFetch = globalThis.fetch;
  globalThis.fetch = async (url: URL | RequestInfo, init?: RequestInit) => {
    const body = init?.body as string | undefined;
    const signal = init?.signal as AbortSignal | undefined;
    return fn({ url: url.toString(), ...(body !== undefined ? { body } : {}), ...(signal !== undefined ? { signal } : {}) });
  };
}

function bodyThatNeverCompletes(signal: AbortSignal | undefined): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"success":'));
        signal?.addEventListener("abort", () => controller.error(signal.reason));
      },
    }),
  );
}

describe("verifyTurnstile", () => {
  it("returns missing-token when the token is absent", async () => {
    const result = await verifyTurnstile(new FormData(), SECRET, { expectedHostname: HOSTNAME });
    expect(result).toEqual({ ok: false, error: "missing-token" });
  });

  it("returns missing-token for an empty token field, without calling fetch", async () => {
    let fetchCalled = false;
    withCapturedRequest(() => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, hostname: HOSTNAME }));
    });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "");
    const result = await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME });
    expect({ result, fetchCalled }).toEqual({ result: { ok: false, error: "missing-token" }, fetchCalled: false });
  });

  it("returns ok:true when verification passes", async () => {
    createFakeFetch({ success: true, hostname: HOSTNAME });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME })).toEqual({ ok: true });
  });

  it("returns verification-failed when Turnstile returns success:false", async () => {
    createFakeFetch({ success: false });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "bad-token");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME })).toEqual({ ok: false, error: "verification-failed" });
  });

  it("posts the secret and token to the Turnstile endpoint", async () => {
    let capturedBody: string | undefined;
    let capturedUrl: string | undefined;

    withCapturedRequest(({ body, url }) => {
      capturedBody = body;
      capturedUrl = url;
      return new Response(JSON.stringify({ success: true, hostname: HOSTNAME }));
    });

    const fd = new FormData();
    fd.append("cf-turnstile-response", "tok");
    await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME });

    expect(capturedUrl).toBe(TURNSTILE_URL);
    expect(JSON.parse(capturedBody!)).toEqual({ response: "tok", secret: SECRET });
  });

  it("includes remoteip in the POST body when provided", async () => {
    let capturedBody: string | undefined;

    withCapturedRequest(({ body }) => {
      capturedBody = body;
      return new Response(JSON.stringify({ success: true, hostname: HOSTNAME }));
    });

    const fd = new FormData();
    fd.append("cf-turnstile-response", "tok");
    await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, remoteIp: "1.2.3.4" });

    expect(JSON.parse(capturedBody!)).toEqual({ remoteip: "1.2.3.4", response: "tok", secret: SECRET });
  });

  it("reads the token from a custom options.tokenField", async () => {
    let capturedBody: string | undefined;

    withCapturedRequest(({ body }) => {
      capturedBody = body;
      return new Response(JSON.stringify({ success: true, hostname: HOSTNAME }));
    });

    const fd = new FormData();
    fd.append("my-token-field", "custom-tok");
    const result = await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, tokenField: "my-token-field" });

    expect(result).toEqual({ ok: true });
    expect(JSON.parse(capturedBody!)).toEqual({ response: "custom-tok", secret: SECRET });
  });

  it("passes an AbortSignal to fetch", async () => {
    let capturedSignal: AbortSignal | undefined;

    withCapturedRequest(({ signal }) => {
      capturedSignal = signal;
      return new Response(JSON.stringify({ success: true, hostname: HOSTNAME }));
    });

    const fd = new FormData();
    fd.append("cf-turnstile-response", "tok");
    await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME });

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);
  });

  it("returns timeout when the request aborts", async () => {
    withCapturedRequest(
      ({ signal }) =>
        new Promise<Response>((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );

    const fd = new FormData();
    fd.append("cf-turnstile-response", "tok");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, timeoutMs: 1 })).toEqual({ ok: false, error: "timeout" });
  });

  it.each([0, -1])("still sends under a timeoutMs of %d, its signal not yet aborted", async (timeoutMs) => {
    let abortedAtSend: boolean | undefined;
    withCapturedRequest(({ signal }) => {
      abortedAtSend = signal?.aborted;
      return new Response(JSON.stringify({ success: true, hostname: HOSTNAME }));
    });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "tok");
    const result = await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, timeoutMs });
    expect({ result, abortedAtSend }).toEqual({ result: { ok: true }, abortedAtSend: false });
  });

  it("returns timeout when the response arrives but its body never completes", async () => {
    withCapturedRequest(({ signal }) => bodyThatNeverCompletes(signal));

    const fd = new FormData();
    fd.append("cf-turnstile-response", "tok");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, timeoutMs: 5 })).toEqual({ ok: false, error: "timeout" });
  });

  it("returns network-error on fetch failures", async () => {
    savedFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error("network failure");
    };

    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME })).toEqual({ ok: false, error: "network-error" });
  });

  it("returns network-error on a non-2xx answer, even one whose body claims success", async () => {
    createFakeFetch({ success: true, hostname: HOSTNAME }, 503);
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME })).toEqual({ ok: false, error: "network-error" });
  });

  it("returns parse-error when the response body is not valid JSON", async () => {
    savedFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response("not json", { status: 200 });

    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME })).toEqual({ ok: false, error: "parse-error" });
  });

  it("returns hostname-mismatch when the hostname does not match", async () => {
    createFakeFetch({ hostname: "other.example.com", success: true });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME })).toEqual({ ok: false, error: "hostname-mismatch" });
  });

  it("skips the hostname comparison when both locks are open — a development build and a testing secret", async () => {
    createFakeFetch({ hostname: "example.com", success: true });
    const fd = new FormData();
    fd.append("cf-turnstile-response", TURNSTILE_TEST_KEYS.token);
    expect(await verifyInDevelopment(fd, TESTING_SECRET, { expectedHostname: "localhost" })).toEqual({ ok: true });
  });

  it("skips it under each of the three published testing secrets", async () => {
    createFakeFetch({ hostname: "example.com", success: true });
    const fd = new FormData();
    fd.append("cf-turnstile-response", TURNSTILE_TEST_KEYS.token);
    for (const secret of Object.values(TURNSTILE_TEST_KEYS.secret)) {
      expect(await verifyInDevelopment(fd, secret, { expectedHostname: "localhost" })).toEqual({ ok: true });
    }
  });

  it("throws on each testing secret in a build not armed for development, before calling siteverify", async () => {
    let calls = 0;
    withCapturedRequest(() => {
      calls++;
      return new Response(JSON.stringify({ success: true, hostname: "example.com" }));
    });
    const fd = new FormData();
    fd.append("cf-turnstile-response", TURNSTILE_TEST_KEYS.token);
    for (const secret of Object.values(TURNSTILE_TEST_KEYS.secret)) {
      await expect(verifyTurnstile(fd, secret, { expectedHostname: "localhost" })).rejects.toThrow(
        "verifyTurnstile: the secret key is one of Cloudflare's Turnstile testing secrets, which only a build armed for development admits — set the widget's real secret key, or run an armed development build with `forge cf dev`",
      );
    }
    expect(calls).toBe(0);
  });

  it("throws on a testing secret ahead of every refusal it could otherwise answer: no token, and an empty expectedHostname", async () => {
    await expect(verifyTurnstile(new FormData(), TESTING_SECRET, { expectedHostname: "" })).rejects.toThrow(
      "Cloudflare's Turnstile testing secrets",
    );
  });

  it("does not skip in a development build alone, so a real secret is never relaxed", async () => {
    createFakeFetch({ hostname: "example.com", success: true });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    expect(await verifyInDevelopment(fd, SECRET, { expectedHostname: "localhost" })).toEqual({ ok: false, error: "hostname-mismatch" });
  });

  it("still compares the hostname under a production secret", async () => {
    createFakeFetch({ hostname: "example.com", success: true });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: "localhost" })).toEqual({ ok: false, error: "hostname-mismatch" });
  });

  it("still fails a success:false answer with both locks open", async () => {
    createFakeFetch({ success: false });
    const fd = new FormData();
    fd.append("cf-turnstile-response", TURNSTILE_TEST_KEYS.token);
    expect(await verifyInDevelopment(fd, TESTING_SECRET, { expectedHostname: "localhost" })).toEqual({ ok: false, error: "verification-failed" });
  });

  it("skips the action and cdata comparisons with both locks open", async () => {
    createFakeFetch({ success: true, hostname: HOSTNAME, metadata: { result_with_testing_key: true } });
    const fd = new FormData();
    fd.append("cf-turnstile-response", TURNSTILE_TEST_KEYS.token);
    const options = { expectedHostname: HOSTNAME, expectedAction: "contact", expectedCData: "contact-form" };
    expect(await verifyInDevelopment(fd, TESTING_SECRET, options)).toEqual({ ok: true });
  });

  it("still compares the action in a development build alone", async () => {
    createFakeFetch({ success: true, hostname: HOSTNAME });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    expect(await verifyInDevelopment(fd, SECRET, { expectedHostname: HOSTNAME, expectedAction: "contact" })).toEqual({
      ok: false,
      error: "action-mismatch",
    });
  });

  it("returns hostname-mismatch with both locks open when expectedHostname is empty, the guard being untouched", async () => {
    let fetchCalled = false;
    withCapturedRequest(() => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, hostname: HOSTNAME }));
    });
    const fd = new FormData();
    fd.append("cf-turnstile-response", TURNSTILE_TEST_KEYS.token);
    expect(await verifyInDevelopment(fd, TESTING_SECRET, { expectedHostname: "" })).toEqual({ ok: false, error: "hostname-mismatch" });
    expect(fetchCalled).toBe(false);
  });

  it("takes no `dev` option, so only a development build relaxes it", async () => {
    createFakeFetch({ hostname: "example.com", success: true });
    const fd = new FormData();
    fd.append("cf-turnstile-response", TURNSTILE_TEST_KEYS.token);
    // @ts-expect-error — `TurnstileVerifyOptions` has no `dev` field
    await expect(verifyTurnstile(fd, TESTING_SECRET, { expectedHostname: "localhost", dev: true })).rejects.toThrow(
      "Cloudflare's Turnstile testing secrets",
    );
  });

  it("returns hostname-mismatch without calling fetch when expectedHostname is empty (fail-closed runtime guard)", async () => {
    let fetchCalled = false;
    withCapturedRequest(() => {
      fetchCalled = true;
      return new Response(JSON.stringify({ success: true, hostname: HOSTNAME }));
    });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "tok");
    const result = await verifyTurnstile(fd, SECRET, { expectedHostname: "" });
    expect(result).toEqual({ ok: false, error: "hostname-mismatch" });
    expect(fetchCalled).toBe(false);
  });

  it("returns action-mismatch when the action does not match", async () => {
    createFakeFetch({ action: "other", success: true, hostname: HOSTNAME });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, expectedAction: "contact" })).toEqual({
      ok: false,
      error: "action-mismatch",
    });
  });

  it("returns cdata-mismatch when cdata does not match", async () => {
    createFakeFetch({ cdata: "other", success: true, hostname: HOSTNAME });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, expectedCData: "contact-form" })).toEqual({
      ok: false,
      error: "cdata-mismatch",
    });
  });
});

describe("verifyTurnstile — an empty expected value", () => {
  const verifying = async (answer: { action?: string; cdata?: string }, expected: { expectedAction?: string; expectedCData?: string }) => {
    createFakeFetch({ ...answer, success: true, hostname: HOSTNAME });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    return verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, ...expected });
  };

  it("refuses a token carrying an action or customer data", async () => {
    expect([await verifying({ action: "other" }, { expectedAction: "" }), await verifying({ cdata: "session-1" }, { expectedCData: "" })]).toEqual([
      { ok: false, error: "action-mismatch" },
      { ok: false, error: "cdata-mismatch" },
    ]);
  });

  it("admits a token carrying neither, whether siteverify leaves the field out or answers it empty", async () => {
    const expected = { expectedAction: "", expectedCData: "" };
    expect([(await verifying({}, expected)).ok, (await verifying({ action: "", cdata: "" }, expected)).ok]).toEqual([true, true]);
  });
});

describe("verifyTurnstile — caller cancellation", () => {
  it("combines the caller's signal with its own timeout", async () => {
    let seen: AbortSignal | undefined;
    withCapturedRequest(({ signal }) => {
      seen = signal;
      return new Response(JSON.stringify({ success: true, hostname: HOSTNAME }));
    });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    const controller = new AbortController();

    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, signal: controller.signal })).toEqual({ ok: true });
    expect(seen?.aborted).toBe(false);
    controller.abort();
    expect(seen?.aborted).toBe(true);
  });

  it("rejects rather than resolving to a Result when the caller's signal aborts", async () => {
    savedFetch = globalThis.fetch;
    globalThis.fetch = async (_url: URL | RequestInfo, init?: RequestInit) => {
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject((init.signal as AbortSignal).reason));
      });
      return new Response("unreachable");
    };
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    const controller = new AbortController();
    queueMicrotask(() => controller.abort());

    await expect(verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, signal: controller.signal })).rejects.toThrow();
  });

  it("rejects with the caller's reason when the caller aborts while the body is being read", async () => {
    const controller = new AbortController();
    withCapturedRequest(({ signal }) => {
      queueMicrotask(() => controller.abort(new Error("client disconnected")));
      return bodyThatNeverCompletes(signal);
    });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");

    await expect(verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, signal: controller.signal })).rejects.toThrow("client disconnected");
  });

  it("still returns parse-error for a malformed body while the caller's signal is live", async () => {
    savedFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response("not json", { status: 200 });
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");

    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, signal: new AbortController().signal })).toEqual({
      ok: false,
      error: "parse-error",
    });
  });

  it("still resolves to timeout when it is the timeout that fired", async () => {
    savedFetch = globalThis.fetch;
    globalThis.fetch = async (_url: URL | RequestInfo, init?: RequestInit) => {
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject((init.signal as AbortSignal).reason));
      });
      return new Response("unreachable");
    };
    const fd = new FormData();
    fd.append("cf-turnstile-response", "valid-token");
    const controller = new AbortController();

    expect(await verifyTurnstile(fd, SECRET, { expectedHostname: HOSTNAME, timeoutMs: 1, signal: controller.signal })).toEqual({
      ok: false,
      error: "timeout",
    });
  });
});
