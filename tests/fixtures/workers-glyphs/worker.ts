// A sprite read whose shared promise outlives the request that started it, run inside workerd because only workerd
// refuses to settle a promise for a request other than the one that created it.
import { loadSpriteGlyphs } from "../../../src/ui/assets/glyphs";

const STALL_MS = 1_500;
const LEAVE_AFTER_MS = 300;
const SPRITE_URL = "https://sprite.test/sprite.svg";
const SPRITE = '<svg><symbol id="icon-dot" viewBox="0 0 1 1"><circle r="1"/></symbol></svg>';

const stall = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, STALL_MS));

// The sprite is answered here rather than over the network, after a wait long enough for the request that asked
// for it to end first.
globalThis.fetch = async () => {
  await stall();
  return new Response(SPRITE);
};

async function glyphNames(): Promise<string[]> {
  return Object.keys(await loadSpriteGlyphs(SPRITE_URL));
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === "/leave") {
      glyphNames().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, LEAVE_AFTER_MS));
      return new Response("left");
    }
    return Response.json(await glyphNames());
  },
};
