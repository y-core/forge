/** The variable `validate-reachable-files` sets to `1` on the process that loads a Playwright config for its entry points. @internal */
export const PLAYWRIGHT_PROBE_VAR = "FORGE_PLAYWRIGHT_PROBE";

/** The endpoint a probe load's connections name, on the reserved `.invalid` TLD. @internal */
export const PROBE_WS_ENDPOINT = "ws://playwright-probe.invalid/";

/** What `readPlaywrightServers` answers under the probe: one client and a compat server, so every project is declared. @internal */
export const PROBE_SERVERS = { maxClients: 1, compat: { wsEndpoint: PROBE_WS_ENDPOINT } };

/** Whether `env` sets `FORGE_PLAYWRIGHT_PROBE` to `1`, as the gate does while it reads a config's projects, so a config can skip its own required variables. @public */
export function isPlaywrightProbe(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[PLAYWRIGHT_PROBE_VAR] === "1";
}
