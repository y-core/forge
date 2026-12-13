import { installLoopbackLookup } from "./loopback";
import { parseHeaders, readPlaywrightServers, readWsEndpoint } from "./servers";
import type { LocalOrigin, LocalOriginNetwork, LocalWebServer, PlaywrightEnv } from "./types";

const LOOPBACK_PATTERN = "<loopback>";

function withLoopback(pattern: string | undefined): string {
  if (pattern === undefined || pattern === "") return LOOPBACK_PATTERN;
  const tokens = pattern.split(",").map((token) => token.trim());
  if (tokens.includes(LOOPBACK_PATTERN) || tokens.includes("*")) return pattern;
  return `${pattern},${LOOPBACK_PATTERN}`;
}

function isLocalSubdomain(hostname: string): boolean {
  return hostname.endsWith(".localhost") && hostname.length > ".localhost".length;
}

function readLocalOrigin(value: string): URL {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  const local = url !== undefined && url.protocol === "https:" && url.origin === value && isLocalSubdomain(url.hostname) && url.port !== "";
  if (!local) {
    throw new Error(`\`${value}\` is not a local origin: name a serialized https origin on a \`*.localhost\` host, with its port`);
  }
  return url;
}

function buildLocalWebServers(origins: readonly LocalOrigin[]): LocalWebServer[] {
  const hosts = new Set<string>();
  const ports = new Set<string>();
  return origins.map(({ origin, command, cwd }) => {
    const url = readLocalOrigin(origin);
    if (hosts.has(url.hostname)) throw new Error(`\`${origin}\` repeats the host \`${url.hostname}\`: give each Worker its own host`);
    if (ports.has(url.port)) throw new Error(`\`${origin}\` repeats the port ${url.port}: give each Worker its own port`);
    hosts.add(url.hostname);
    ports.add(url.port);
    return { command, port: Number(url.port), ...(cwd === undefined ? {} : { cwd }) };
  });
}

/** `enableLocalOrigins` with the loopback lookup it installs passed in. @internal */
export function enableLocalOriginsWith(env: PlaywrightEnv, origins: readonly LocalOrigin[], install: () => void): LocalOriginNetwork {
  const { compat } = readPlaywrightServers(env);
  const headers = env["PW_TEST_CONNECT_HEADERS"];
  const connectOptions = {
    wsEndpoint: readWsEndpoint(env),
    exposeNetwork: withLoopback(env["PW_TEST_CONNECT_EXPOSE_NETWORK"]),
    ...(headers ? { headers: parseHeaders(headers) } : {}),
  };
  const webServer = buildLocalWebServers(origins);
  install();
  return { connectOptions, compat: compat === undefined ? undefined : { ...compat, exposeNetwork: withLoopback(compat.exposeNetwork) }, webServer };
}

/** Lets the remote browsers reach Workers served on `*.localhost` hosts in this container: call it at the config's top level, never in `globalSetup`. @public */
export function enableLocalOrigins(env: PlaywrightEnv, origins: readonly LocalOrigin[] = []): LocalOriginNetwork {
  return enableLocalOriginsWith(env, origins, installLoopbackLookup);
}
