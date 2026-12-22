import type { PlaywrightTestOptions, PlaywrightWorkerOptions, Project } from "@playwright/test";

/** The environment the Playwright servers are named by; `process.env` satisfies it. @public */
export type PlaywrightEnv = Readonly<Record<string, string | undefined>>;

/** The connection a Firefox or WebKit project makes to the compat server, restating what `PW_TEST_CONNECT_*` sets for the primary. @public */
export interface CompatConnect {
  readonly wsEndpoint: string;
  readonly exposeNetwork?: string;
  readonly headers?: Record<string, string>;
}

/** What `readPlaywrightServers` reads off the environment. @public */
export interface PlaywrightServers {
  /** The primary server's `--max-clients`, which a config sharing no dev server takes as its `workers`. */
  readonly maxClients: number;
  /** The compat server's connection, or `undefined` when `PLAYWRIGHT_COMPAT_WS_ENDPOINT` is unset or empty. */
  readonly compat: CompatConnect | undefined;
}

/** A project carrying Playwright's built-in test and worker options, which is what `defineConfig`'s `projects` takes. @public */
export type BrowserProject = Project<PlaywrightTestOptions, PlaywrightWorkerOptions>;

/** A project's `use` block. @public */
export type ProjectUse = NonNullable<BrowserProject["use"]>;

/** Project-level fields a caller adds to a helper's project — `testDir`, `testMatch`, `dependencies` and the like. @public */
export type ProjectFields = Omit<BrowserProject, "name" | "use">;

/** The dev server `forge cf dev --tests` starts for the browser set, in the shape a Playwright `webServer` and project read. @public */
export interface TestServer {
  readonly command: string;
  readonly port: number;
  /** The tests profile's origin, the `SITE_ORIGIN` the Worker sees. */
  readonly baseURL: string;
  readonly ignoreHTTPSErrors: true;
  readonly reuseExistingServer: false;
}

/** What a `readTestServer` caller overrides: the `--origin` and `--port` it checks and appends to `command`, and the unchecked root of the `forge` that `command` runs. @public */
export interface TestServerOverride {
  readonly origin?: string;
  readonly port?: number;
  /** The root whose `node_modules/.bin/forge` runs, for a served root with no install of its own; defaults to `root`. */
  readonly forgeRoot?: string;
}

/** A Worker served on its own `https://*.localhost:<port>` origin, and the command that starts it. @public */
export interface LocalOrigin {
  readonly origin: string;
  readonly command: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

/** A Playwright `webServer` entry starting one local origin's Worker. @public */
export interface LocalWebServer {
  readonly command: string;
  readonly port: number;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

/** @public */
export interface LocalOriginsOptions {
  readonly registry?: boolean;
}

/** What `enableLocalOrigins` returns: the connections that tunnel loopback back from the remote browsers, and a `webServer` per origin. @public */
export interface LocalOriginNetwork {
  readonly connectOptions: NonNullable<ProjectUse["connectOptions"]>;
  readonly compat: CompatConnect | undefined;
  readonly webServer: LocalWebServer[];
}
