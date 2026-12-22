import { describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { forgeUiIconNames, FORGE_UI_SPRITE_FILES, loadSpriteGlyphs, parseSpriteGlyphs } from "./glyphs";

describe("forgeUiIconNames", () => {
  it("is every name in every group, in declaration order", () => {
    expect(forgeUiIconNames).toEqual([
      "spinner",
      "chevron-down",
      "chevron-left",
      "chevron-right",
      "hamburger",
      "close",
      "panel-open",
      "panel-close",
      "upload",
      "sun",
      "moon",
      "monitor",
    ]);
  });

  it("names exactly the groups the sprite files are filed under", () => {
    expect(Object.keys(FORGE_UI_SPRITE_FILES)).toEqual(["core", "theme"]);
  });

  it("is reachable from a module that imports nothing from node", () => {
    expect(/from "node:/.test(readFileSync(fileURLToPath(new URL("./glyphs.ts", import.meta.url)), "utf-8"))).toBe(false);
  });
});

describe("parseSpriteGlyphs()", () => {
  it("extracts key, viewBox, and markup with default icon- prefix", () => {
    const svg = `<svg><symbol id="icon-sun" viewBox="0 0 24 24"><circle r="10"/></symbol></svg>`;
    const result = parseSpriteGlyphs(svg);
    expect(result.sun).toEqual({ viewBox: "0 0 24 24", markup: '<circle r="10"/>' });
  });

  it("extracts multiple symbols", () => {
    const svg = `<svg>
  <symbol id="icon-sun" viewBox="0 0 24 24"><circle/></symbol>
  <symbol id="icon-moon" viewBox="0 0 24 24"><path d="M20 12"/></symbol>
</svg>`;
    const result = parseSpriteGlyphs(svg);
    expect(result.sun).toBeDefined();
    expect(result.moon).toBeDefined();
  });

  it("uses custom prefix to strip from id", () => {
    const svg = `<svg><symbol id="cursor-orbit" viewBox="0 0 32 32"><path d="M0 0"/></symbol></svg>`;
    const result = parseSpriteGlyphs(svg, "cursor-");
    expect(result.orbit).toBeDefined();
    expect(result.orbit?.viewBox).toBe("0 0 32 32");
  });

  it("does not match symbols whose prefix differs from requested prefix", () => {
    const svg = `<svg><symbol id="cursor-orbit" viewBox="0 0 32 32"><path/></symbol></svg>`;
    const result = parseSpriteGlyphs(svg, "icon-");
    expect(result).toEqual({});
  });

  it("returns empty object for empty input", () => {
    expect(parseSpriteGlyphs("")).toEqual({});
  });

  it("returns empty object for non-SVG text", () => {
    expect(parseSpriteGlyphs("not svg at all")).toEqual({});
  });

  it("handles multi-line symbol inner content", () => {
    const svg = `<svg>
  <symbol id="icon-complex" viewBox="0 0 24 24">
    <path d="M12 2"/>
    <circle r="5"/>
  </symbol>
</svg>`;
    const result = parseSpriteGlyphs(svg);
    expect(result.complex?.markup).toBe('\n    <path d="M12 2"/>\n    <circle r="5"/>\n  ');
  });
});

describe("loadSpriteGlyphs()", () => {
  it("fetches URL and parses sprite with default prefix", async () => {
    const svg = `<svg><symbol id="icon-sun" viewBox="0 0 24 24"><circle/></symbol></svg>`;
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(svg, { status: 200 }));
    try {
      const result = await loadSpriteGlyphs("https://example.com/default-prefix.svg");
      expect(result.sun).toBeDefined();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("uses custom prefix when provided", async () => {
    const svg = `<svg><symbol id="cursor-orbit" viewBox="0 0 32 32"><path/></symbol></svg>`;
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(svg, { status: 200 }));
    try {
      const result = await loadSpriteGlyphs("https://example.com/cursors.svg", "cursor-");
      expect(result.orbit).toBeDefined();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("strips a script, a handler attribute and a javascript: href from each fetched symbol", async () => {
    const svg = `<svg><symbol id="icon-evil" viewBox="0 0 24 24"><script>alert(1)</script><path onload="alert(2)" d="M0 0"/><use href="javascript:alert(3)"/></symbol></svg>`;
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(svg, { status: 200 }));
    try {
      const glyphs = await loadSpriteGlyphs("https://example.com/hostile.svg");
      expect(glyphs.evil).toEqual({ viewBox: "0 0 24 24", markup: `<path d="M0 0"/><use/>` });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects a URL that is not absolute, before any fetch", async () => {
    const fetchSpy = spyOn(globalThis, "fetch");
    try {
      for (const url of ["/assets/sprites/ui.svg", "sprites/ui.svg", ""]) {
        await expect(loadSpriteGlyphs(url)).rejects.toThrow(TypeError);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("returns empty object on network failure", async () => {
    const rejected = Promise.reject(new Error("network error"));
    rejected.catch(() => {});
    const fetchSpy = spyOn(globalThis, "fetch").mockReturnValueOnce(rejected as unknown as Promise<Response>);
    try {
      const result = await loadSpriteGlyphs("https://example.com/unreachable.svg");
      expect(result).toEqual({});
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("returns empty object on non-ok response", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("", { status: 404 }));
    try {
      const result = await loadSpriteGlyphs("https://example.com/missing.svg");
      expect(result).toEqual({});
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("shares no in-flight read between callers, and serves the first settled map to every caller after it", async () => {
    const svg = `<svg><symbol id="icon-sun" viewBox="0 0 24 24"><circle/></symbol></svg>`;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(svg, { status: 200 }));
    try {
      const [first, second] = await Promise.all([
        loadSpriteGlyphs("https://example.com/memo.svg"),
        loadSpriteGlyphs("https://example.com/memo.svg"),
      ]);
      const third = await loadSpriteGlyphs("https://example.com/memo.svg");

      expect({ fetches: fetchSpy.mock.calls.length, sun: third.sun !== undefined, shared: first === second && second === third }).toEqual({
        fetches: 2,
        sun: true,
        shared: true,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("keys the memo by prefix as well as URL, so two readings of one sprite do not collide", async () => {
    const svg = `<svg><symbol id="icon-sun" viewBox="0 0 24 24"><circle/></symbol><symbol id="cursor-orbit" viewBox="0 0 32 32"><path/></symbol></svg>`;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(new Response(svg, { status: 200 })));
    try {
      const icons = await loadSpriteGlyphs("https://example.com/both.svg");
      const cursors = await loadSpriteGlyphs("https://example.com/both.svg", "cursor-");

      expect({ icon: icons.sun !== undefined, cursor: cursors.orbit !== undefined, fetches: fetchSpy.mock.calls.length }).toEqual({
        icon: true,
        cursor: true,
        fetches: 2,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("gives the fetch 5 s, resolves a timed-out read empty, and reads again on the next call", async () => {
    const svg = `<svg><symbol id="icon-sun" viewBox="0 0 24 24"><circle/></symbol></svg>`;
    const expiry = new AbortController();
    const timeoutSpy = spyOn(AbortSignal, "timeout").mockReturnValue(expiry.signal);
    let reads = 0;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((_input: unknown, init?: RequestInit) => {
      reads += 1;
      if (reads > 1) return Promise.resolve(new Response(svg, { status: 200 }));
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")));
      });
    });
    try {
      const pending = loadSpriteGlyphs("https://example.com/slow.svg");
      expiry.abort();
      const timedOut = await pending;
      const retried = await loadSpriteGlyphs("https://example.com/slow.svg");

      expect({ timeouts: timeoutSpy.mock.calls, timedOut, retried: retried.sun !== undefined, fetches: fetchSpy.mock.calls.length }).toEqual({
        timeouts: [[5_000], [5_000]],
        timedOut: {},
        retried: true,
        fetches: 2,
      });
    } finally {
      fetchSpy.mockRestore();
      timeoutSpy.mockRestore();
    }
  });

  it("bounds the memo, so the oldest sprite is read again once 16 newer ones have settled", async () => {
    const svg = `<svg><symbol id="icon-sun" viewBox="0 0 24 24"><circle/></symbol></svg>`;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(svg, { status: 200 }));
    try {
      const urls = Array.from({ length: 17 }, (_, index) => `https://example.com/bounded-${index}.svg`);
      for (const url of urls) await loadSpriteGlyphs(url);
      await loadSpriteGlyphs(urls[16] ?? "");
      const beforeEviction = fetchSpy.mock.calls.length;
      await loadSpriteGlyphs(urls[0] ?? "");

      expect({ beforeEviction, after: fetchSpy.mock.calls.length }).toEqual({ beforeEviction: 17, after: 18 });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("does not memoize a failure, so a transient error costs one read rather than the isolate", async () => {
    const svg = `<svg><symbol id="icon-sun" viewBox="0 0 24 24"><circle/></symbol></svg>`;
    const fetchSpy = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response(svg, { status: 200 }));
    try {
      const failed = await loadSpriteGlyphs("https://example.com/flaky.svg");
      const recovered = await loadSpriteGlyphs("https://example.com/flaky.svg");

      expect({ failed, recovered: recovered.sun !== undefined, fetches: fetchSpy.mock.calls.length }).toEqual({
        failed: {},
        recovered: true,
        fetches: 2,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
