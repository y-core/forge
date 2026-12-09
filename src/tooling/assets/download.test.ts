import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { file, write } from "bun";

import { fetchURL } from "./download";

function pin(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

type Answer = (url: string, init?: RequestInit) => Response | Promise<Response>;

function createFakeFetch(answer: Answer): { fetch: typeof fetch; asked: string[] } {
  const asked: string[] = [];
  const fake = (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(String(input));
    return Promise.resolve(answer(String(input), init));
  };
  return { fetch: fake as typeof fetch, asked };
}

describe("fetchURL()", () => {
  let dest: string;

  afterEach(() => {
    if (dest) {
      rmSync(dest, { recursive: true, force: true });
      dest = "";
    }
  });

  it("does not call fetch when the file on disk already matches the pin", async () => {
    dest = join(tmpdir(), `forge-assets-skip-${Date.now()}`);
    // `write` from "bun" bypasses any node:fs.writeFileSync mock left installed by another test file.
    await write(dest, "existing content");

    const { fetch, asked } = createFakeFetch(() => new Response("fresh", { status: 200 }));

    await fetchURL("https://cdn.example.com/file", dest, { sha256: pin("existing content"), fetch });
    expect(asked).toEqual([]);
  });

  it("re-fetches a file on disk whose digest no longer matches the pin", async () => {
    dest = join(tmpdir(), `forge-assets-poisoned-${Date.now()}`);
    await write(dest, "poisoned by an earlier build");

    const { fetch, asked } = createFakeFetch(() => new Response("clean", { status: 200 }));
    await fetchURL("https://cdn.example.com/file", dest, { sha256: pin("clean"), fetch });
    expect(asked).toEqual(["https://cdn.example.com/file"]);
    expect(await file(dest).text()).toBe("clean");
  });

  it("calls fetch when force:true even if the file matches", async () => {
    dest = join(tmpdir(), `forge-assets-force-${Date.now()}`);
    await write(dest, "stale");

    const { fetch, asked } = createFakeFetch(() => new Response("stale", { status: 200 }));
    await fetchURL("https://cdn.example.com/file", dest, { sha256: pin("stale"), force: true, fetch });
    expect(asked).toEqual(["https://cdn.example.com/file"]);
  });

  it("refuses an http:// URL without fetching it", async () => {
    dest = join(tmpdir(), `forge-assets-cleartext-${Date.now()}`);
    const { fetch, asked } = createFakeFetch(() => new Response("x", { status: 200 }));
    await expect(fetchURL("http://cdn.example.com/font.woff2", dest, { sha256: pin("x"), fetch })).rejects.toThrow(
      "[forge-assets] http://cdn.example.com/font.woff2: only https:// URLs may be downloaded",
    );
    expect(asked).toEqual([]);
  });

  function chain(hops: readonly [Response, ...Response[]]): { fetch: typeof fetch; asked: string[] } {
    let at = 0;
    return createFakeFetch(() => {
      const hop = hops[Math.min(at, hops.length - 1)] ?? hops[0];
      at += 1;
      return hop.clone();
    });
  }

  function redirect(location: string): Response {
    return new Response(null, { status: 302, headers: { location } });
  }

  it("refuses a redirect off https rather than following it", async () => {
    dest = join(tmpdir(), `forge-assets-downgrade-${Date.now()}`);
    const { fetch, asked } = chain([redirect("http://cdn.example.com/font.woff2")]);
    await expect(fetchURL("https://cdn.example.com/font.woff2", dest, { sha256: pin("x"), fetch })).rejects.toThrow(
      "[forge-assets] https://cdn.example.com/font.woff2: redirected to http://cdn.example.com/font.woff2 — only https:// URLs may be downloaded",
    );
    expect(asked).toEqual(["https://cdn.example.com/font.woff2"]);
    expect(await file(dest).exists()).toBe(false);
  });

  it("refuses a cleartext hop in the middle of a chain that ends back on https", async () => {
    dest = join(tmpdir(), `forge-assets-bounce-${Date.now()}`);
    const { fetch, asked } = chain([redirect("http://mirror.example.com/hop"), redirect("https://cdn.example.com/font.woff2")]);
    await expect(fetchURL("https://cdn.example.com/font.woff2", dest, { sha256: pin("x"), fetch })).rejects.toThrow(
      "redirected to http://mirror.example.com/hop",
    );
    expect(asked).toEqual(["https://cdn.example.com/font.woff2"]);
  });

  it("follows a redirect that stays on https, resolving a relative Location", async () => {
    dest = join(tmpdir(), `forge-assets-redirect-${Date.now()}`);
    const { fetch, asked } = chain([redirect("/mirror/font.woff2"), new Response("trusted", { status: 200 })]);
    await fetchURL("https://cdn.example.com/font.woff2", dest, { sha256: pin("trusted"), fetch });
    expect(await file(dest).text()).toBe("trusted");
    expect(asked).toEqual(["https://cdn.example.com/font.woff2", "https://cdn.example.com/mirror/font.woff2"]);
  });

  it("refuses a redirect loop rather than following it forever", async () => {
    dest = join(tmpdir(), `forge-assets-loop-${Date.now()}`);
    const { fetch, asked } = chain([redirect("https://cdn.example.com/font.woff2")]);
    await expect(fetchURL("https://cdn.example.com/font.woff2", dest, { sha256: pin("x"), fetch })).rejects.toThrow("more than 10 redirects");
    expect(asked).toEqual(Array.from({ length: 11 }, () => "https://cdn.example.com/font.woff2"));
  });

  it("refuses a digest that is not a full SHA-256", async () => {
    dest = join(tmpdir(), `forge-assets-shortpin-${Date.now()}`);
    const { fetch, asked } = createFakeFetch(() => new Response("x", { status: 200 }));
    await expect(fetchURL("https://cdn.example.com/x", dest, { sha256: "deadbeef", fetch })).rejects.toThrow(/sha256 must be 64 hex characters/);
    expect(asked).toEqual([]);
  });

  it("writes nothing when the fetched bytes do not match the pin", async () => {
    dest = join(tmpdir(), `forge-assets-mismatch-${Date.now()}`);
    const { fetch, asked } = createFakeFetch(() => new Response("tampered", { status: 200 }));
    await expect(fetchURL("https://cdn.example.com/icon.svg", dest, { sha256: pin("expected"), fetch })).rejects.toThrow(/sha256 mismatch/);
    expect(asked).toEqual(["https://cdn.example.com/icon.svg"]);
    expect(await file(dest).exists()).toBe(false);
  });

  it("writes the bytes when they match the pin", async () => {
    dest = join(tmpdir(), `forge-assets-ok-${Date.now()}`);
    const { fetch, asked } = createFakeFetch(() => new Response("trusted", { status: 200 }));
    await fetchURL("https://cdn.example.com/icon.svg", dest, { sha256: pin("trusted"), fetch });
    expect(asked).toEqual(["https://cdn.example.com/icon.svg"]);
    expect(await file(dest).text()).toBe("trusted");
  });

  it("stops reading an undeclared oversize body instead of buffering it whole", async () => {
    dest = join(tmpdir(), `forge-assets-stream-${Date.now()}`);
    let emitted = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        emitted += 1;
        controller.enqueue(new Uint8Array(8));
      },
    });
    const { fetch } = createFakeFetch(() => new Response(body, { status: 200 }));
    await expect(fetchURL("https://cdn.example.com/endless", dest, { sha256: "a".repeat(64), maxBytes: 32, fetch })).rejects.toThrow(
      /over the 32-byte cap/,
    );
    expect(emitted).toBeLessThan(16);
    expect(await file(dest).exists()).toBe(false);
  });

  it("refuses a body over the size cap, and the declared length before reading one", async () => {
    dest = join(tmpdir(), `forge-assets-toobig-${Date.now()}`);
    const body = "x".repeat(64);
    const declared = createFakeFetch(() => new Response(body, { status: 200, headers: { "content-length": "999999" } }));
    await expect(fetchURL("https://cdn.example.com/big", dest, { sha256: pin(body), maxBytes: 16, fetch: declared.fetch })).rejects.toThrow(
      /declares 999999 bytes/,
    );

    const undeclared = createFakeFetch(() => new Response(body, { status: 200 }));
    await expect(fetchURL("https://cdn.example.com/big", dest, { sha256: pin(body), maxBytes: 16, fetch: undeclared.fetch })).rejects.toThrow(
      /over the 16-byte cap/,
    );
    expect(await file(dest).exists()).toBe(false);
  });

  it("applies a size cap when the caller passes no maxBytes", async () => {
    dest = join(tmpdir(), `forge-assets-defaultcap-${Date.now()}`);
    const { fetch } = createFakeFetch(() => new Response("x", { status: 200, headers: { "content-length": String(2 ** 30) } }));
    await expect(fetchURL("https://cdn.example.com/huge", dest, { sha256: pin("x"), fetch })).rejects.toThrow(
      /^\[forge-assets\] https:\/\/cdn\.example\.com\/huge: declares 1073741824 bytes, over the \d+-byte cap$/,
    );
    expect(await file(dest).exists()).toBe(false);
  });

  function settleAfter(answer: Response | null, ms: number, signal: AbortSignal | null | undefined): Promise<Response> {
    return new Promise((resolve, reject) => {
      const timer = answer === null ? undefined : setTimeout(() => resolve(answer), ms);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });
  }

  it("rejects a fetch that never answers once the deadline passes, writing nothing", async () => {
    dest = join(tmpdir(), `forge-assets-hang-${Date.now()}`);
    const { fetch } = createFakeFetch((_url, init) => settleAfter(null, 0, init?.signal));
    await expect(fetchURL("https://cdn.example.com/slow.woff2", dest, { sha256: pin("x"), timeoutMs: 5, fetch })).rejects.toThrow(
      "[forge-assets] https://cdn.example.com/slow.woff2: timed out after 5ms",
    );
    expect(await file(dest).exists()).toBe(false);
  });

  it("rejects a body that stalls after the headers once the deadline passes", async () => {
    dest = join(tmpdir(), `forge-assets-stall-${Date.now()}`);
    const { fetch } = createFakeFetch((_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
        },
      });
      return new Response(body, { status: 200 });
    });
    await expect(fetchURL("https://cdn.example.com/stall.woff2", dest, { sha256: pin("x"), timeoutMs: 5, fetch })).rejects.toThrow(
      "[forge-assets] https://cdn.example.com/stall.woff2: timed out after 5ms",
    );
    expect(await file(dest).exists()).toBe(false);
  });

  it("holds one deadline across every redirect hop, so a chain of hops each inside it still times out", async () => {
    dest = join(tmpdir(), `forge-assets-slowchain-${Date.now()}`);
    const signals: (AbortSignal | null | undefined)[] = [];
    const { fetch, asked } = createFakeFetch((url, init) => {
      signals.push(init?.signal);
      const answer = url.endsWith("/start") ? redirect("https://cdn.example.com/end") : new Response("trusted", { status: 200 });
      return settleAfter(answer, 100, init?.signal);
    });
    await expect(fetchURL("https://cdn.example.com/start", dest, { sha256: pin("trusted"), timeoutMs: 150, fetch })).rejects.toThrow(
      "[forge-assets] https://cdn.example.com/start: timed out after 150ms",
    );
    expect(asked).toEqual(["https://cdn.example.com/start", "https://cdn.example.com/end"]);
    expect(signals[1]).toBe(signals[0]);
    expect(await file(dest).exists()).toBe(false);
  });
});
