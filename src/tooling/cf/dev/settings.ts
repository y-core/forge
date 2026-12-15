import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { v } from "../../../validation/validation";
import { DEV_ENVIRONMENT, TEST_ENVIRONMENT } from "../config/environment";
import type {
  DevOverride,
  DevOverrideFlags,
  DevPortFlags,
  DevPortSource,
  DevProfile,
  DevProfileName,
  DevSettings,
  DevSettingsProblem,
} from "./types";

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

const DEFAULTS: Record<DevProfileName, Omit<DevProfile, "name" | "with" | "vars" | "origin">> = {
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
  const [shorter, longer] = [pathSegments(a), pathSegments(b)].sort((x, y) => x.length - y.length) as [string[], string[]];
  return shorter.every((part, at) => longer[at] === part);
}

const notArray = <T extends v.GenericSchema>(schema: T) =>
  v.pipe(
    v.unknown(),
    v.check((value) => !Array.isArray(value)),
    schema,
  );

const ProfileSectionShape = {
  port: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_PORT))),
  ip: v.optional(v.pipe(v.string(), v.check(isServableIp))),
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

const TestsSectionSchema = notArray(v.strictObject(ProfileSectionShape));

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

function describeIssue(issue: v.BaseIssue<unknown>): string {
  const path = issue.path ?? [];
  const keys = path.map((item) => String(item.key));
  const at = `\`${keys.join(".")}\``;
  if (path.at(-1)?.origin === "key") {
    const devOnly = keys.length === 2 && keys[0] === "tests" ? DEV_ONLY_KEYS.get(keys[1] ?? "") : undefined;
    if (devOnly !== undefined) return devOnly;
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

function readSettingsFile(configDir: string): Result<DevSettings, DevSettingsProblem> {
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

function resolvePort(name: DevProfileName, settings: DevSettings, flagPorts: DevPortFlags): { port: number; source: DevPortSource } {
  const flag = flagPorts[name];
  if (flag !== undefined) return { port: flag, source: "flag" };
  const file = settings[name]?.port;
  if (file !== undefined) return { port: file, source: "file" };
  return { port: DEFAULTS[name].port, source: "default" };
}

/** `.forge/settings.json` beside the config, `{}` when absent, refused when it cannot be used or when `dev` and `tests` would share a port. @internal */
export function readDevSettings(configDir: string, flagPorts: DevPortFlags = {}): Result<DevSettings, DevSettingsProblem> {
  const settings = readSettingsFile(configDir);
  if (!settings.ok) return settings;
  const dev = resolvePort("dev", settings.data, flagPorts);
  const tests = resolvePort("tests", settings.data, flagPorts);
  if (dev.port === tests.port) return err({ kind: "port-clash", port: dev.port, dev: dev.source, tests: tests.source });
  return settings;
}

const PORT_SOURCE_LABELS: Readonly<Record<DevPortSource, string>> = {
  flag: "`--port`",
  file: `\`${DEV_SETTINGS_FILE}\``,
  default: "forge's default",
};

/** A settings refusal as the lines `forge cf dev` and `readTestServer` print, naming keys. @internal */
export function describeDevSettingsProblem(problem: DevSettingsProblem): string {
  if (problem.kind === "unreadable") return `\`${DEV_SETTINGS_FILE}\` cannot be read as JSON: fix it, or delete it to serve forge's defaults`;
  if (problem.kind === "port-clash") {
    const { port, dev, tests } = problem;
    return `\`dev\` and \`tests\` would both serve port ${port} (\`dev\` from ${PORT_SOURCE_LABELS[dev]}, \`tests\` from ${PORT_SOURCE_LABELS[tests]}): give one of them another port, so \`forge cf dev\` and \`forge cf dev --tests\` can run side by side`;
  }
  return [
    `\`${DEV_SETTINGS_FILE}\` holds settings forge cf dev cannot use:`,
    ...problem.issues.map((issue) => `  ${issue}`),
    "fix them, or delete the file to serve forge's defaults",
  ].join("\n");
}

/** The profile `forge cf dev` serves: forge's defaults, overridden key by key by that section of the settings, then by the run's flags. @internal */
export function composeDevProfile(name: DevProfileName, settings: DevSettings, override: DevOverride = {}): DevProfile {
  const section: NonNullable<DevSettings["tests"]> = settings[name] ?? {};
  const base = DEFAULTS[name];
  const ip = override.ip ?? section.ip ?? base.ip;
  const port = override.port ?? section.port ?? base.port;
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
