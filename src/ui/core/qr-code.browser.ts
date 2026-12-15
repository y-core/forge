import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { decodeReferenceSymbol } from "../../render/qr/qr-decoder.fixture";
import { render } from "../../testing/render";
import { mount, paintedHex, withCompiledCss } from "../client/browser.fixture";
import { QrCode } from "./qr-code";

const QUIET_ZONE = 4;

const URIS = [
  "otpauth://totp/Forge:alice@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Forge",
  "otpauth://totp/Example%20Corp:jane.doe%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Example%20Corp&algorithm=SHA1&digits=6&period=30",
];

interface Sampled {
  modules: boolean[][];
  fill: string;
  plate: string;
}

async function sampleSymbol(page: Page): Promise<Sampled> {
  return page.evaluate(() => {
    const svg = document.querySelector("svg[data-slot~='qr-code']") as SVGSVGElement;
    const path = svg.querySelector("path") as SVGPathElement;
    const side = svg.viewBox.baseVal.width;
    const modules = Array.from({ length: side }, (_row, y) =>
      Array.from({ length: side }, (_column, x) => path.isPointInFill(new DOMPoint(x + 0.5, y + 0.5))),
    );
    return { modules, fill: getComputedStyle(path).fill, plate: getComputedStyle(svg).backgroundColor };
  });
}

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const uri of URIS) {
  test(
    `a rendered ${uri.length}-byte otpauth:// QrCode reads back to its URI, with a light quiet zone`,
    { tag: "@cross-engine" },
    async ({ page }) => {
      await mount(page, await withCompiledCss(await render(QrCode({ value: uri, label: "Authenticator setup code" }))));

      const { modules } = await sampleSymbol(page);
      const margin = modules.flatMap((row, y) => row.filter((_, x) => Math.min(x, y, row.length - 1 - x, modules.length - 1 - y) < QUIET_ZONE));
      const symbol = modules.slice(QUIET_ZONE, -QUIET_ZONE).map((row) => row.slice(QUIET_ZONE, -QUIET_ZONE));

      expect(margin.some(Boolean)).toBe(false);
      expect(new TextDecoder().decode(decodeReferenceSymbol(symbol).bytes)).toBe(uri);
    },
  );
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`under the ${colorScheme} theme the modules are dark on a light plate`, { tag: "@cross-engine" }, async ({ page }) => {
    const html = await render(QrCode({ value: URIS[0] ?? "", label: "Authenticator setup code" }));
    await mount(page, await withCompiledCss(`<div class="${colorScheme}">${html}</div>`));

    const { fill, plate } = await sampleSymbol(page);
    const [modules, background] = [await paintedHex(page, fill), await paintedHex(page, plate)];

    expect({ darkModules: luminance(modules) < 0.2, lightPlate: luminance(background) > 0.8 }).toEqual({ darkModules: true, lightPlate: true });
  });
}
