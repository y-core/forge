import { describe, expect, it } from "bun:test";

import { readThemeTokens, resolveToken } from "./css-tokens";

const CSS = `
:root {
  --color-green: oklch(0.596 0.145 163.225);
  --signal: var(--color-green);
  --background: #ffffff;
}
.dark {
  --background: #000000;
  --signal: oklch(0.765 0.177 163.223);
}
`;

const SELECTORS = { light: ":root", dark: ".dark" };

describe("readThemeTokens() + resolveToken()", () => {
  it("resolves the light signal through the var() chain to its oklch literal", () => {
    const tokens = readThemeTokens(CSS, SELECTORS);
    expect(resolveToken("--signal", tokens.light!)).toBe("oklch(0.596 0.145 163.225)");
  });

  it("resolves the dark signal to its direct override value (not the var chain)", () => {
    const tokens = readThemeTokens(CSS, SELECTORS);
    expect(resolveToken("--signal", tokens.dark!)).toBe("oklch(0.765 0.177 163.223)");
  });

  it("dark background override wins over :root", () => {
    const tokens = readThemeTokens(CSS, SELECTORS);
    expect(resolveToken("--background", tokens.dark!)).toBe("#000000");
  });

  it("light background inherits the :root value", () => {
    const tokens = readThemeTokens(CSS, SELECTORS);
    expect(resolveToken("--background", tokens.light!)).toBe("#ffffff");
  });

  it("returns null for a missing token", () => {
    const tokens = readThemeTokens(CSS, SELECTORS);
    expect(resolveToken("--nonexistent", tokens.light!)).toBeNull();
  });
});

// Minified shape: no whitespace and no `;` after a block's last declaration.
const MINIFIED_CSS = [
  ":root,:host{--color-gray-50:oklch(98.5% .002 247.839);--color-gray-950:oklch(13% .028 261.692)}",
  ":root{--radius:.625rem;--background:var(--palette-100);--foreground:var(--palette-950)}",
  ":root{--palette-100:#f3f4f6;--palette-50:var(--color-gray-50);--palette-950:var(--color-gray-950)}",
  ".dark{--background:var(--palette-900);--foreground:var(--palette-50)}",
  ".dark{--palette-900:#1e2939}",
].join("");

describe("readThemeTokens() over minified CSS", () => {
  it("parses the last declaration of a block despite the missing trailing semicolon", () => {
    const tokens = readThemeTokens(MINIFIED_CSS, SELECTORS);
    expect(tokens.light!.get("--palette-950")).toBe("var(--color-gray-950)");
    expect(tokens.light!.get("--color-gray-950")).toBe("oklch(13% .028 261.692)");
  });

  it("resolves a light chain whose every hop is last-in-block", () => {
    const tokens = readThemeTokens(MINIFIED_CSS, SELECTORS);
    expect(resolveToken("--foreground", tokens.light!)).toBe("oklch(13% .028 261.692)");
  });

  it("resolves the dark override chain", () => {
    const tokens = readThemeTokens(MINIFIED_CSS, SELECTORS);
    expect(resolveToken("--foreground", tokens.dark!)).toBe("oklch(98.5% .002 247.839)");
    expect(resolveToken("--background", tokens.dark!)).toBe("#1e2939");
  });

  it("still reads non-final declarations of a minified block", () => {
    const tokens = readThemeTokens(MINIFIED_CSS, SELECTORS);
    expect(tokens.light!.get("--radius")).toBe(".625rem");
    expect(resolveToken("--background", tokens.light!)).toBe("#f3f4f6");
  });
});

describe("readThemeTokens() color-scheme", () => {
  it("captures color-scheme per theme, a selector override winning over :root", () => {
    const tokens = readThemeTokens(`:root { color-scheme: light; --a: #fff; } .dark { color-scheme: only dark; }`, SELECTORS);
    expect(tokens.light!.get("color-scheme")).toBe("light");
    expect(tokens.dark!.get("color-scheme")).toBe("only dark");
  });

  it("leaves color-scheme unset when no block declares it", () => {
    const tokens = readThemeTokens(CSS, SELECTORS);
    expect(tokens.dark!.has("color-scheme")).toBe(false);
  });

  it("does not read a property that merely ends in color-scheme", () => {
    const tokens = readThemeTokens(`:root { --x-color-scheme: dark; } .dark {}`, SELECTORS);
    expect(tokens.light!.has("color-scheme")).toBe(false);
    expect(tokens.light!.get("--x-color-scheme")).toBe("dark");
  });
});

describe("readThemeTokens() reads only the selector's own unconditional rules", () => {
  const SCOPED_CSS = [
    "/* .dark{--signal:#0000ff} */",
    "@layer theme{:root,:host{--signal:#111111;--edge:#222222}}",
    "@media (prefers-color-scheme: dark){:root{--signal:#eeeeee}}",
    ":root.dark{--signal:#00ff00}",
    ".dark{--signal:#ffffff;& .card{--edge:#ff00ff}}",
    ".dark .card{--signal:#ff0000}",
    ".darker{--edge:#333333}",
  ].join("\n");

  it("keeps a media-nested and a compound :root out of the light map, and reads one inside @layer", () => {
    const light = readThemeTokens(SCOPED_CSS, SELECTORS).light!;
    expect([light.get("--signal"), light.get("--edge")]).toEqual(["#111111", "#222222"]);
  });

  it("keeps a descendant, a nested and a longer selector out of the dark map", () => {
    const dark = readThemeTokens(SCOPED_CSS, SELECTORS).dark!;
    expect([dark.get("--signal"), dark.get("--edge")]).toEqual(["#ffffff", "#222222"]);
  });
});

describe("resolveToken() follows a fallback", () => {
  const tokens = new Map([
    ["--b", "#0000ff"],
    ["--via-var", "var(--missing, var(--b))"],
    ["--via-literal", "var(--missing, #ff0000)"],
    ["--dead-end", "var(--missing, var(--also-missing))"],
  ]);

  it("resolves a fallback that is itself a var() to the literal it names", () => {
    expect(resolveToken("--via-var", tokens)).toBe("#0000ff");
  });

  it("returns a literal fallback as it stands", () => {
    expect(resolveToken("--via-literal", tokens)).toBe("#ff0000");
  });

  it("resolves to null when the fallback names a missing token with no fallback of its own", () => {
    expect(resolveToken("--dead-end", tokens)).toBeNull();
  });
});

describe("readThemeTokens() refuses a theme selector it cannot read", () => {
  it("refuses a selector list, naming the theme", () => {
    expect(() => readThemeTokens(CSS, { light: ":root", dark: ".dark, [data-theme=dark]" })).toThrow(
      '[forge-assets] theme "dark" selector ".dark, [data-theme=dark]" is a selector list; name one selector',
    );
  });

  it("refuses a selector that matches no rule, naming the theme", () => {
    expect(() => readThemeTokens(CSS, { light: ":root", dark: ".drak" })).toThrow(
      '[forge-assets] theme "dark" selector ".drak" matches no rule in the compiled CSS',
    );
  });
});
