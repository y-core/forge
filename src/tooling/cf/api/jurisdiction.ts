/** The R2 jurisdiction `declared` names, undefined for `default`, which Cloudflare reads as naming none. @internal */
export function readR2Jurisdiction(declared: string | undefined): string | undefined {
  return declared === "default" ? undefined : declared;
}

/** `fetchFn` naming `jurisdiction` on every R2 request as declared, whose value Cloudflare judges, or `fetchFn` itself when none is declared. @internal */
export function withR2Jurisdiction(fetchFn: typeof globalThis.fetch, jurisdiction: string | undefined): typeof globalThis.fetch {
  if (jurisdiction === undefined) return fetchFn;
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("cf-r2-jurisdiction", jurisdiction);
    return fetchFn(input, { ...init, headers });
  };
}
