import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { build } from "esbuild";

import { stylesheetPath } from "../../tooling/assets/css-declaration";

const srcRoot = new URL("../../", import.meta.url).pathname;

interface MountOptions {
  /** Modules to publish on `window`, keyed by global name; values are specifiers resolved from `src/`. */
  expose?: Record<string, string>;
  /** Stylesheets to load into the page, as paths resolved from `src/`, served raw with no Tailwind build. */
  css?: string[];
  /** The origin the fixture is served from. Pass `SECURE_ORIGIN` where Chromium gates an API on a secure context; defaults to `ORIGIN`. */
  origin?: string;
}

export { test };

const bundles = new Map<string, Promise<string>>();

/** Bundles every requested module into one IIFE. @internal */
export function bundleModules(expose: Record<string, string>): Promise<string> {
  // One bundle, so every module shares a single copy of `signal.ts`.
  const entries = Object.entries(expose).sort(([a], [b]) => a.localeCompare(b));
  const key = JSON.stringify(entries);
  const cached = bundles.get(key);
  if (cached) return cached;

  const contents = entries
    .map(([name, specifier], i) => `import * as m${i} from ${JSON.stringify(specifier)};\nwindow[${JSON.stringify(name)}] = m${i};`)
    .join("\n");

  const pending = build({
    stdin: { contents, resolveDir: srcRoot, loader: "ts", sourcefile: "browser-test-entry.ts" },
    bundle: true,
    format: "iife",
    target: "chrome120",
    write: false,
    logLevel: "silent",
  }).then((result) => result.outputFiles[0]?.text ?? "");

  bundles.set(key, pending);
  return pending;
}

/** Loads `html` into the page, applies the requested stylesheets, then publishes the requested modules on `window`. */
export async function mount(page: Page, html: string, options: MountOptions = {}): Promise<void> {
  await givePageAnOrigin(page, options.origin ?? ORIGIN);
  await page.setContent(/^\s*<!doctype/i.test(html) ? html : `<!doctype html>${html}`);
  for (const href of options.css ?? []) {
    await page.addStyleTag({ path: new URL(href, `file://${srcRoot}`).pathname });
  }
  const expose = options.expose;
  if (expose && Object.keys(expose).length > 0) {
    await page.addScriptTag({ content: await bundleModules(expose) });
  }
}

/** Pastes `text` into the focused element through the real clipboard. */
export async function pasteText(page: Page, text: string): Promise<void> {
  // The real clipboard, so the page sees a trusted paste.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press("ControlOrMeta+V");
}

function unescapeAttribute(value: string): string {
  return value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
}

/** The rendered class list of the element carrying `slot` in its `data-slot`, un-escaped back from HTML. */
export function classesOf(html: string, slot: string): string[] {
  const match = new RegExp(`data-slot="(?:[^"]*\\s)?${slot}(?:\\s[^"]*)?"[^>]*?class="([^"]*)"`).exec(html);
  if (!match?.[1]) throw new Error(`no class attribute on [data-slot~='${slot}']`);
  return unescapeAttribute(match[1]).split(" ");
}

/** Every class any element in `html` names, un-escaped back from HTML — the candidates its stylesheet compiles from. */
export function renderedClasses(html: string): string[] {
  return [...html.matchAll(/class="([^"]*)"/g)].flatMap((match) =>
    unescapeAttribute(match[1] ?? "")
      .split(" ")
      .filter(Boolean),
  );
}

// Painted through a canvas because `light-dark()` resolves at used-value time and a non-legacy
// color serializes in its own space, so a computed `oklch()` is comparable to nothing.
/** The `#rrggbb` a CSS color value paints as — `"var(--gray-11)"`, an `oklch()`, a hex. */
export function paintedHex(page: Page, value: string): Promise<string> {
  return page.evaluate((color) => {
    const root = getComputedStyle(document.documentElement);
    for (const [, name = ""] of color.matchAll(/var\(\s*(--[\w-]+)/g)) {
      if (root.getPropertyValue(name).trim() === "") throw new Error(`paintedHex: ${name} has no computed value on the root element`);
    }
    const probe = document.createElement("div");
    probe.style.color = color;
    document.body.append(probe);
    const computed = getComputedStyle(probe).color;
    probe.remove();

    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("no 2d canvas context");
    context.fillStyle = computed;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  }, value);
}

/** The `r,g,b` key a CSS color value paints as, comparable with {@link pixelAt}. */
export async function paintedRgb(page: Page, value: string): Promise<string> {
  const hex = await paintedHex(page, value);
  return [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16)).join(",");
}

/** A screenshot decoded to RGBA: `width` and `height` in device pixels, `scale` device pixels per CSS pixel. */
export interface ScreenshotPixels {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly data: readonly number[];
}

/** Screenshots `clip`, given in CSS pixels, and decodes it to RGBA pixels. */
export async function screenshotPixels(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<ScreenshotPixels> {
  const png = Array.from(await page.screenshot({ type: "png", clip }));
  return page.evaluate(
    async ({ shot, cssWidth }) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(shot)], { type: "image/png" }));
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d") as OffscreenCanvasRenderingContext2D;
      context.drawImage(bitmap, 0, 0);
      const data = Array.from(context.getImageData(0, 0, bitmap.width, bitmap.height).data);
      return { width: bitmap.width, height: bitmap.height, scale: bitmap.width / cssWidth, data };
    },
    { shot: png, cssWidth: clip.width },
  );
}

/** The `r,g,b` key of the device pixel at (`x`, `y`) of a decoded screenshot. */
export function pixelAt(pixels: ScreenshotPixels, x: number, y: number): string {
  const i = (y * pixels.width + x) * 4;
  return `${pixels.data[i]},${pixels.data[i + 1]},${pixels.data[i + 2]}`;
}

/** `CSS.escape` for a utility class name. */
export function escapeClass(cls: string): string {
  return cls.replace(/[[\]:&~=.*>+,()#%'"^$|{}/\\?!@`\s]/g, (ch) => `\\${ch}`);
}

const ORIGIN = "http://forge.test/";

/** The same host over https, a secure context. @internal */
export const SECURE_ORIGIN = "https://forge.test/";

async function givePageAnOrigin(page: Page, origin: string): Promise<void> {
  if (page.url().startsWith(origin)) return;
  // `setContent` alone leaves the document on `about:blank`, whose opaque origin makes any
  // `localStorage` read throw `SecurityError`.
  await page.route(`${origin}**`, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" }));
  await page.goto(origin);
}

const tailwindEntry = resolve(srcRoot, "ui/assets/css/tailwind.css");

/** The stylesheet compiled against exactly `candidates`, with each of `imports` (paths resolved from `src/`) imported after forge's own. */
export async function compiledCss(candidates: readonly string[], imports: readonly string[] = []): Promise<string> {
  const { compile } = (await import("tailwindcss")) as {
    compile: (css: string, options: unknown) => Promise<{ build: (candidates: string[]) => string }>;
  };
  const loadStylesheet = async (id: string, base: string): Promise<{ path: string; base: string; content: string }> => {
    const path = stylesheetPath(id, base);
    return { path, base: dirname(path), content: readFileSync(path, "utf-8") };
  };
  const entry = [readFileSync(tailwindEntry, "utf-8"), ...imports.map((path) => `@import "${resolve(srcRoot, path)}";`)].join("\n");
  const sheet = await compile(entry, { base: dirname(tailwindEntry), loadStylesheet });
  return sheet.build([...candidates]);
}

/** `html` behind an inline `<style>` of the Tailwind build its classes compile to, preflight included, with each of `imports` as `compiledCss` takes them. */
export async function withCompiledCss(html: string, imports: readonly string[] = []): Promise<string> {
  return `<style>${await compiledCss(renderedClasses(html), imports)}</style>${html}`;
}
