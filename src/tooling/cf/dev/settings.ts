import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, normalize, resolve } from "node:path";

import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { v } from "../../../validation/validation";
import { declaresEnvironment, DEV_ENVIRONMENT, TEST_ENVIRONMENT } from "../config/environment";
import type { WranglerConfig } from "../types";
import type {
  DevBlock,
  DevOverride,
  DevOverrideFlags,
  DevPortClash,
  DevPortSource,
  DevProfile,
  DevProfileName,
  DevSettings,
  DevSettingsProblem,
} from "./types";
import { locateWorkerConfig } from "./unarmed";

/** Where `forge cf dev` reads a developer's own settings, beside the wrangler config. @internal */
export const DEV_SETTINGS_FILE = ".forge/settings.json";

/** The protocol both `forge cf dev` profiles serve on, and the scheme of every origin they report. @internal */
export const LOCAL_PROTOCOL = "https";

const BINDING_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const ANY_ADDRESS = "0.0.0.0";
const LOOPBACK = "127.0.0.1";
const PORT_FLAG = /^[1-9]\d{0,4}$/;
const MAX_PORT = 65535;

/** What each profile serves with where neither the wrangler config, the settings file nor a flag says otherwise. @internal */
export const DEFAULTS: Readonly<Record<DevProfileName, Omit<DevProfile, "name" | "with" | "vars" | "origin">>> = {
  dev: { env: DEV_ENVIRONMENT, ip: LOOPBACK, port: 8787, liveReload: true, interactive: true, persistTo: ".wrangler/state", clearState: false },
  tests: {
    env: TEST_ENVIRONMENT,
    ip: LOOPBACK,
    port: 8788,
    liveReload: false,
    interactive: false,
    persistTo: ".wrangler/test-state",
    clearState: true,
  },
};

function isServableIp(ip: string): boolean {
  return ip === "localhost" || IPV4.test(ip);
}

function isHttpsOrigin(value: string): boolean {
  if (/[?#]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === `${LOCAL_PROTOCOL}:` && url.username === "" && url.password === "" && url.pathname === "/";
}

function pathSegments(path: string): string[] {
  return normalize(path)
    .split(/[\\/]/)
    .filter((part) => part !== "" && part !== ".");
}

function isStateDirectory(path: string): boolean {
  if (isAbsolute(path)) return false;
  const parts = pathSegments(path);
  return parts.length >= 2 && parts[0] === ".wrangler" && !parts.includes("..");
}

function sharesDirectory(a: string, b: string): boolean {
  const folded = (path: string) => pathSegments(path).map((part) => part.toLowerCase());
  const [shorter, longer] = [folded(a), folded(b)].sort((x, y) => x.length - y.length) as [string[], string[]];
  return shorter.every((part, at) => longer[at] === part);
}

const notArray = <T extends v.GenericSchema>(schema: T) =>
  v.pipe(
    v.unknown(),
    v.check((value) => !Array.isArray(value)),
    schema,
  );

const PortSchema = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_PORT));
const IpSchema = v.pipe(v.string(), v.check(isServableIp));

const ProfileSectionShape = {
  liveReload: v.optional(v.boolean()),
  persistTo: v.optional(v.pipe(v.string(), v.check(isStateDirectory))),
  with: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
  origin: v.optional(
    v.pipe(
      v.string(),
      v.check(isHttpsOrigin),
      v.transform((origin) => new URL(origin).origin),
    ),
  ),
};

const DevSectionSchema = notArray(
  v.strictObject({
    ...ProfileSectionShape,
    env: v.optional(v.pipe(v.string(), v.minLength(1))),
    vars: v.optional(notArray(v.record(v.pipe(v.string(), v.regex(BINDING_NAME)), v.string()))),
  }),
);

const TestsSectionSchema = notArray(v.strictObject({ port: v.optional(PortSchema), ip: v.optional(IpSchema), ...ProfileSectionShape }));

const DevSettingsSchema: v.GenericSchema<unknown, DevSettings> = notArray(
  v.strictObject({ dev: v.optional(DevSectionSchema), tests: v.optional(TestsSectionSchema) }),
);

const DEV_ONLY_KEYS: ReadonlyMap<string, string> = new Map([
  [
    "env",
    "`tests.env` is not a setting: `forge cf dev --tests` serves `env.test` alone, so declare what a test run needs there in the wrangler config",
  ],
  [
    "vars",
    "`tests.vars` is not a setting: declare each var a test run needs under `env.test.vars` in the wrangler config, where every checkout and CI reads it",
  ],
]);

const PHRASES: Readonly<Record<string, string>> = {
  env: "must be a non-empty string naming a wrangler environment",
  port: "must be a whole number from 1 to 65535",
  ip: "must be an IPv4 address or `localhost`",
  liveReload: "must be `true` or `false`",
  persistTo: "must be a relative path inside `.wrangler/`",
  with: "must be a list of paths to wrangler configs",
  vars: "must be an object of var names to string values",
  origin: "must be an https origin, with no path, query, fragment or userinfo",
};

const BLOCK_KEYS: ReadonlyMap<string, string> = new Map(
  ["port", "ip"].map((key) => [
    key,
    `\`dev.${key}\` is not a setting: set \`${key}\` in the wrangler config's \`dev\` block, which devctl routes by`,
  ]),
);

function describeIssue(issue: v.BaseIssue<unknown>): string {
  const path = issue.path ?? [];
  const keys = path.map((item) => String(item.key));
  const at = `\`${keys.join(".")}\``;
  if (path.at(-1)?.origin === "key") {
    const moved = keys.length === 2 ? (keys[0] === "tests" ? DEV_ONLY_KEYS : BLOCK_KEYS).get(keys[1] ?? "") : undefined;
    if (moved !== undefined) return moved;
    return issue.type === "strict_object" ? `${at} is not a setting forge cf dev reads` : `${at} is not a binding name`;
  }
  if (keys.length === 0) return "the file must be a JSON object whose keys are `dev` and `tests`";
  if (keys.length === 1) return `${at} must be an object of settings`;
  if (keys[1] === "vars" && keys.length === 3) return `${at} must be a string`;
  return `${at} ${PHRASES[keys[1] ?? ""] ?? "is not valid"}`;
}

function describeFlagIssue(key: keyof DevOverrideFlags): string {
  return `\`--${key}\` ${PHRASES[key] ?? "is not valid"}`;
}

/** `forge cf dev`'s `--ip`, `--port` and `--origin`, checked as the settings file's keys are, the origin normalized. @internal */
export function readDevOverride(flags: DevOverrideFlags): Result<DevOverride, readonly string[]> {
  const issues: string[] = [];
  const override: { ip?: string; port?: number; origin?: string } = {};
  if (flags.ip !== undefined) {
    if (isServableIp(flags.ip)) override.ip = flags.ip;
    else issues.push(describeFlagIssue("ip"));
  }
  if (flags.port !== undefined) {
    if (PORT_FLAG.test(flags.port) && Number(flags.port) <= MAX_PORT) override.port = Number(flags.port);
    else issues.push(describeFlagIssue("port"));
  }
  if (flags.origin !== undefined) {
    if (isHttpsOrigin(flags.origin)) override.origin = new URL(flags.origin).origin;
    else issues.push(describeFlagIssue("origin"));
  }
  return issues.length === 0 ? ok(override) : err(issues);
}

/** The wrangler config's top-level `dev` block, `{}` when absent, refused naming each key that is not an address forge serves, or a `local_protocol` other than https. @internal */
export function readDevBlock(config: WranglerConfig): Result<DevBlock, readonly string[]> {
  const block: unknown = config.dev;
  if (block === undefined) return ok({});
  if (block === null || typeof block !== "object" || Array.isArray(block)) return err(["the wrangler config's `dev` must be an object"]);
  const { ip, port, local_protocol: protocol } = block as Record<string, unknown>;
  const issues: string[] = [];
  const read: { ip?: string; port?: number } = {};
  if (ip !== undefined) {
    if (typeof ip === "string" && isServableIp(ip)) read.ip = ip;
    else issues.push(`the wrangler config's \`dev.ip\` ${PHRASES.ip}`);
  }
  if (port !== undefined) {
    if (v.is(PortSchema, port)) read.port = port;
    else issues.push(`the wrangler config's \`dev.port\` ${PHRASES.port}`);
  }
  if (protocol !== LOCAL_PROTOCOL) {
    issues.push(
      `the wrangler config's \`dev.local_protocol\` must be \`"${LOCAL_PROTOCOL}"\`: forge cf dev serves only https, and devctl dials the scheme the block names`,
    );
  }
  return issues.length === 0 ? ok(read) : err(issues);
}

/** `.forge/settings.json` beside the config, `{}` when absent, refused when it cannot be used. @internal */
export function readDevSettings(configDir: string): Result<DevSettings, DevSettingsProblem> {
  const path = join(configDir, DEV_SETTINGS_FILE);
  if (!existsSync(path)) return ok({});
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return err({ kind: "unreadable" });
  }
  const result = v.safeParse(DevSettingsSchema, parsed);
  if (!result.success) return err({ kind: "invalid", issues: result.issues.map(describeIssue) });
  const devState = result.output.dev?.persistTo ?? DEFAULTS.dev.persistTo;
  const testsState = result.output.tests?.persistTo ?? DEFAULTS.tests.persistTo;
  if (sharesDirectory(devState, testsState)) {
    return err({
      kind: "invalid",
      issues: ["`tests.persistTo` shares a directory with `dev`'s state, which `forge cf dev --tests` clears at start"],
    });
  }
  return ok(result.output);
}

function devPort(block: DevBlock): { port: number; source: DevPortSource } {
  return block.port === undefined ? { port: DEFAULTS.dev.port, source: "default" } : { port: block.port, source: "block" };
}

function testsPort(settings: DevSettings): { port: number; source: DevPortSource } {
  const file = settings.tests?.port;
  return file === undefined ? { port: DEFAULTS.tests.port, source: "default" } : { port: file, source: "file" };
}

/** Where serving `name` would put `dev` and `tests` on one port, the run's `--port` counted for the served one; `undefined` when they differ. @internal */
export function findPortClash(name: DevProfileName, settings: DevSettings, block: DevBlock, override: DevOverride = {}): DevPortClash | undefined {
  const flag = override.port === undefined ? undefined : { port: override.port, source: "flag" as const };
  const dev = (name === "dev" ? flag : undefined) ?? devPort(block);
  const tests = (name === "tests" ? flag : undefined) ?? testsPort(settings);
  return dev.port === tests.port ? { port: dev.port, dev: dev.source, tests: tests.source } : undefined;
}

const PORT_SOURCE_LABELS: Readonly<Record<DevPortSource, string>> = {
  flag: "`--port`",
  block: "the wrangler config's `dev` block",
  file: `\`${DEV_SETTINGS_FILE}\``,
  default: "forge's default",
};

/** A port clash as the line `forge cf dev` prints, naming where each profile took the port from. @internal */
export function describePortClash({ port, dev, tests }: DevPortClash): string {
  return `\`dev\` and \`tests\` would both serve port ${port} (\`dev\` from ${PORT_SOURCE_LABELS[dev]}, \`tests\` from ${PORT_SOURCE_LABELS[tests]}): give one of them another port, so \`forge cf dev\` and \`forge cf dev --tests\` can run side by side`;
}

/** A settings refusal as the lines `forge cf dev` and `readTestServer` print, naming keys. @internal */
export function describeDevSettingsProblem(problem: DevSettingsProblem): string {
  if (problem.kind === "unreadable") return `\`${DEV_SETTINGS_FILE}\` cannot be read as JSON: fix it, or delete it to serve forge's defaults`;
  return [
    `\`${DEV_SETTINGS_FILE}\` holds settings forge cf dev cannot use:`,
    ...problem.issues.map((issue) => `  ${issue}`),
    "fix them, or delete the file to serve forge's defaults",
  ].join("\n");
}

/** The profile `forge cf dev` serves: forge's defaults, overridden key by key by that section of the settings, the dev profile's address by the wrangler config's `dev` block instead, then by the run's flags. @internal */
export function composeDevProfile(name: DevProfileName, settings: DevSettings, override: DevOverride = {}, block: DevBlock = {}): DevProfile {
  const section = settings[name] ?? {};
  const address: { readonly ip?: string | undefined; readonly port?: number | undefined } = name === "dev" ? block : (settings.tests ?? {});
  const base = DEFAULTS[name];
  const ip = override.ip ?? address.ip ?? base.ip;
  const port = override.port ?? address.port ?? base.port;
  return {
    name,
    env: name === "dev" ? (settings.dev?.env ?? base.env) : base.env,
    ip,
    port,
    liveReload: section.liveReload ?? base.liveReload,
    interactive: base.interactive,
    persistTo: section.persistTo ?? base.persistTo,
    clearState: base.clearState,
    with: section.with ?? [],
    vars: name === "dev" ? (settings.dev?.vars ?? {}) : {},
    origin: override.origin ?? section.origin ?? `${LOCAL_PROTOCOL}://${ip === ANY_ADDRESS ? LOOPBACK : ip}:${port}`,
  };
}

const MISSING_TEST_ENVIRONMENT =
  "`forge cf dev --tests` serves `env.test`, which the wrangler config does not declare: declare `env.test` with the bindings and `vars` a test run needs, each root's selector among them, and a `secrets.required` listing every declared secret, the optional ones included";

/** The profile `forge cf dev` serves under `name` from the wrangler config in `configDir`, refusing, as the message it prints, settings it cannot read, a `dev` block it cannot serve, `dev` and `tests` on one port, and a tests profile the config declares no `env.test` for. @internal */
export function resolveDevProfile(
  configDir: string,
  config: WranglerConfig,
  name: DevProfileName,
  override: DevOverride = {},
): Result<DevProfile, string> {
  const settings = readDevSettings(configDir);
  if (!settings.ok) return err(describeDevSettingsProblem(settings.error));
  const block = readDevBlock(config);
  if (!block.ok) return err(block.error.join("\n"));
  const clash = findPortClash(name, settings.data, block.data, override);
  if (clash !== undefined) return err(describePortClash(clash));
  if (name === "tests" && !declaresEnvironment(config, TEST_ENVIRONMENT)) return err(MISSING_TEST_ENVIRONMENT);
  return ok(composeDevProfile(name, settings.data, override, block.data));
}

/** The wrangler config `forge cf dev` serves from `root`, found and refused as every forge verb finds it, the refusal as the lines it prints. @internal */
export function readServedConfig(root: string, named?: string): Result<{ path: string; config: WranglerConfig }, string> {
  const located = locateWorkerConfig(root, named);
  if ("message" in located) return err([located.message, ...located.detail].join("\n"));
  return ok({ path: resolve(root, located.file), config: located.config });
}
