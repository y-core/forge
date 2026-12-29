/** The `encodeBody` of each `Response` built while `run` runs, in order, read off the init because no runtime shows it on the `Response`. @internal */
export async function recordEncodeBody(run: () => unknown): Promise<(string | undefined)[]> {
  const realResponse = globalThis.Response;
  const seen: (string | undefined)[] = [];
  globalThis.Response = class extends realResponse {
    constructor(body?: BodyInit | null, init?: ResponseInit & { encodeBody?: string }) {
      super(body, init);
      seen.push(init?.encodeBody);
    }
  } as typeof Response;
  try {
    await run();
  } finally {
    globalThis.Response = realResponse;
  }
  return seen;
}
