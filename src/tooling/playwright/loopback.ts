import dns from "node:dns";

const installedMarker = Symbol.for("forge.loopback-lookup");

type LookupHost = typeof dns;
type Lookup = LookupHost["promises"]["lookup"];

function isLoopbackName(hostname: string): boolean {
  const name = hostname.toLowerCase();
  return name === "localhost" || name.endsWith(".localhost");
}

/** Resolves `localhost` and every `*.localhost` name to loopback in `host`'s promise lookup, once per process, so Playwright's tunnel reaches a local Worker. @internal */
export function installLoopbackLookup(host: LookupHost = dns): void {
  const promises: LookupHost["promises"] & { [installedMarker]?: true } = host.promises;
  if (promises[installedMarker] === true) return;
  const original = promises.lookup.bind(promises);
  const lookup: Lookup = (hostname, options) => original(isLoopbackName(hostname) ? "localhost" : hostname, options);
  Object.defineProperty(promises, "lookup", { value: lookup, writable: true, configurable: true, enumerable: true });
  Object.defineProperty(promises, installedMarker, { value: true });
}
