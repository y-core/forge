import process from "node:process";

import { installLoopbackLookup } from "./loopback";
import { isPlaywrightProbe, PROBE_WS_ENDPOINT } from "./probe";
import { claimRunRegistry, createRegistryDir } from "./registry";
import { parseHeaders, readPlaywrightServers, readWsEndpoint } from "./servers";
import type { LocalOrigin, LocalOriginNetwork, LocalOriginsOptions, LocalWebServer, PlaywrightEnv } from "./types";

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
  return origins.map(({ origin, command, cwd, env: serverEnv }) => {
    const url = readLocalOrigin(origin);
    if (hosts.has(url.hostname)) throw new Error(`\`${origin}\` repeats the host \`${url.hostname}\`: give each Worker its own host`);
    if (ports.has(url.port)) throw new Error(`\`${origin}\` repeats the port ${url.port}: give each Worker its own port`);
    hosts.add(url.hostname);
    ports.add(url.port);
    return { command, port: Number(url.port), ...(cwd === undefined ? {} : { cwd }), ...(serverEnv === undefined ? {} : { env: serverEnv }) };
  });
}

function withRunRegistry(origins: readonly LocalOrigin[], servers: LocalWebServer[], claim: () => string): LocalWebServer[] {
  if (servers.length === 0) return servers;
  const conflicting = origins.find((origin) => Object.hasOwn(origin.env ?? {}, "WRANGLER_REGISTRY_PATH"));
  if (conflicting !== undefined) {
    throw new Error(`\`${conflicting.origin}\` sets WRANGLER_REGISTRY_PATH in its \`env\`, which \`registry\` sets for every server: drop one`);
  }
  const path = claim();
  return servers.map((server) => ({ ...server, env: { ...server.env, WRANGLER_REGISTRY_PATH: path } }));
}

function enableProbeOrigins(origins: readonly LocalOrigin[]): LocalOriginNetwork {
  const connect = { wsEndpoint: PROBE_WS_ENDPOINT, exposeNetwork: LOOPBACK_PATTERN };
  return { connectOptions: { ...connect }, compat: { ...connect }, webServer: buildLocalWebServers(origins) };
}

/** `enableLocalOrigins` with the loopback lookup it installs and the registry it claims passed in. @internal */
export function enableLocalOriginsWith(
  env: PlaywrightEnv,
  origins: readonly LocalOrigin[],
  options: LocalOriginsOptions,
  effects: { readonly install: () => void; readonly claimRegistry: () => string },
): LocalOriginNetwork {
  if (isPlaywrightProbe(env)) return enableProbeOrigins(origins);
  const { compat } = readPlaywrightServers(env);
  const headers = env["PW_TEST_CONNECT_HEADERS"];
  const connectOptions = {
    wsEndpoint: readWsEndpoint(env),
    exposeNetwork: withLoopback(env["PW_TEST_CONNECT_EXPOSE_NETWORK"]),
    ...(headers ? { headers: parseHeaders(headers) } : {}),
  };
  const servers = buildLocalWebServers(origins);
  const webServer = options.registry === true ? withRunRegistry(origins, servers, effects.claimRegistry) : servers;
  effects.install();
  return { connectOptions, compat: compat === undefined ? undefined : { ...compat, exposeNetwork: withLoopback(compat.exposeNetwork) }, webServer };
}

/** Lets the remote browsers reach Workers served on `*.localhost` hosts in this container: call it at the config's top level, never in `globalSetup`. @public */
export function enableLocalOrigins(
  env: PlaywrightEnv,
  origins: readonly LocalOrigin[] = [],
  options: LocalOriginsOptions = {},
): LocalOriginNetwork {
  return enableLocalOriginsWith(env, origins, options, {
    install: installLoopbackLookup,
    claimRegistry: () => claimRunRegistry(process.env, createRegistryDir, (remove) => process.once("exit", remove)),
  });
}
