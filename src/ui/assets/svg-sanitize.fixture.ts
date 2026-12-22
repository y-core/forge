import type { SvgSanitizeProbe } from "./types";

/** Markup with a `<` no tag follows, sitting before a dropped element that would otherwise leave it beside the text after it. */
export const STRAY_LT_INPUTS = [
  { input: `<svg viewBox="0 0 1 1"><text><<script></script>img onerror=1></text></svg>`, text: "&lt;img onerror=1&gt;" },
  {
    input: `<svg viewBox="0 0 1 1"><text><<script></script><<script></script>!---->img onerror=1></text></svg>`,
    text: "&lt;&lt;!----&gt;img onerror=1&gt;",
  },
];

const ARRAY_INDEX = /^(?:0|[1-9][0-9]*)$/;

class CountedMap<K, V> extends Map<K, V> {
  readonly #tally: { steps: number };

  constructor(tally: { steps: number }) {
    super();
    this.#tally = tally;
  }

  override get(key: K): V | undefined {
    this.#tally.steps++;
    return super.get(key);
  }

  override has(key: K): boolean {
    this.#tally.steps++;
    return super.has(key);
  }

  override set(key: K, value: V): this {
    this.#tally.steps++;
    return super.set(key, value);
  }
}

/** A probe that adds each token admitted, each admit-loop step and each element read from the sanitizer's stacks to `tally`. */
export function countSanitizeSteps(tally: { tokens: number; steps: number }): SvgSanitizeProbe {
  return {
    tally,
    store: {
      list: <T>() =>
        new Proxy<T[]>([], {
          get(target, key, receiver) {
            if (typeof key === "string" && ARRAY_INDEX.test(key)) tally.steps++;
            return Reflect.get(target, key, receiver);
          },
        }),
      map: <K, V>() => new CountedMap<K, V>(tally),
    },
  };
}
