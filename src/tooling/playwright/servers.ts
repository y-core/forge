import { isPlaywrightProbe, PROBE_SERVERS } from "./probe";
import type { CompatConnect, PlaywrightEnv, PlaywrightServers } from "./types";

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Parses `PW_TEST_CONNECT_HEADERS`, throwing unless it is a JSON object of string values. @internal */
export function parseHeaders(raw: string): Record<string, string> {
  const parsed = parseJson(raw);
  const valid =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Object.values(parsed).every((value) => typeof value === "string");
  if (!valid) throw new Error("PW_TEST_CONNECT_HEADERS must be a JSON object of header names to string values");
  return parsed as Record<string, string>;
}

/** The primary Playwright server's ws:// URL, throwing when it is unset. @internal */
export function readWsEndpoint(env: PlaywrightEnv): string {
  const wsEndpoint = env["PW_TEST_CONNECT_WS_ENDPOINT"];
  if (!wsEndpoint) throw new Error("PW_TEST_CONNECT_WS_ENDPOINT is unset; set it to the Playwright container's ws:// URL");
  return wsEndpoint;
}

/** Reads the primary and compat Playwright servers off `env`, throwing on a setting Playwright could not connect with. @public */
export function readPlaywrightServers(env: PlaywrightEnv): PlaywrightServers {
  if (isPlaywrightProbe(env)) return PROBE_SERVERS;
  readWsEndpoint(env);
  const maxClients = Number(env["PLAYWRIGHT_SERVER_MAX_CLIENTS"]);
  if (!Number.isInteger(maxClients) || maxClients < 1) {
    throw new Error("PLAYWRIGHT_SERVER_MAX_CLIENTS must be the Playwright container's --max-clients, a positive integer");
  }

  const wsEndpoint = env["PLAYWRIGHT_COMPAT_WS_ENDPOINT"];
  if (!wsEndpoint) return { maxClients, compat: undefined };
  const exposeNetwork = env["PW_TEST_CONNECT_EXPOSE_NETWORK"];
  const headers = env["PW_TEST_CONNECT_HEADERS"];
  const compat: CompatConnect = { wsEndpoint, ...(exposeNetwork ? { exposeNetwork } : {}), ...(headers ? { headers: parseHeaders(headers) } : {}) };
  return { maxClients, compat };
}
