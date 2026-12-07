import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { v } from "../../../validation/validation";
import type { DevProfile, DevProfileName, DevSettings, DevSettingsProblem } from "./types";

/** Where `forge cf dev` reads a developer's own settings, beside the wrangler config. @internal */
export const DEV_SETTINGS_FILE = ".forge/settings.json";

/** The protocol both `forge cf dev` profiles serve on, and the scheme of every origin they report. @internal */
export const LOCAL_PROTOCOL = "https";

const BINDING_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const ANY_ADDRESS = "0.0.0.0";
const LOOPBACK = "127.0.0.1";

const DEFAULTS: Record<DevProfileName, Omit<DevProfile, "name" | "with" | "vars" | "origin">> = {
  dev: { env: "dev", ip: LOOPBACK, port: 8787, liveReload: true, interactive: true, persistTo: ".wrangler/state", clearState: false },
  tests: { env: "dev", ip: LOOPBACK, port: 8788, liveReload: false, interactive: false, persistTo: ".wrangler/test-state", clearState: true },
};

/** Whether `value` is an https origin: no userinfo, path other than `/`, query or fragment. */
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

const SectionSchema = notArray(
  v.strictObject({
    env: v.optional(v.pipe(v.string(), v.minLength(1))),
    port: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535))),
    ip: v.optional(
      v.pipe(
        v.string(),
        v.check((ip) => ip === "localhost" || IPV4.test(ip)),
      ),
    ),
    liveReload: v.optional(v.boolean()),
    persistTo: v.optional(v.pipe(v.string(), v.check(isStateDirectory))),
    with: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
    vars: v.optional(notArray(v.record(v.pipe(v.string(), v.regex(BINDING_NAME)), v.string()))),
    origin: v.optional(
      v.pipe(
        v.string(),
        v.check(isHttpsOrigin),
        v.transform((origin) => new URL(origin).origin),
      ),
    ),
  }),
);

const DevSettingsSchema: v.GenericSchema<unknown, DevSettings> = notArray(
  v.strictObject({ dev: v.optional(SectionSchema), tests: v.optional(SectionSchema) }),
);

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
  if (path.at(-1)?.origin === "key")
    return issue.type === "strict_object" ? `${at} is not a setting forge cf dev reads` : `${at} is not a binding name`;
  if (keys.length === 0) return "the file must be a JSON object whose keys are `dev` and `tests`";
  if (keys.length === 1) return `${at} must be an object of settings`;
  if (keys[1] === "vars" && keys.length === 3) return `${at} must be a string`;
  return `${at} ${PHRASES[keys[1] ?? ""] ?? "is not valid"}`;
}

/** `.forge/settings.json` beside the config, `{}` when absent; refused when it is not JSON, breaks the schema, or lets `--tests` clear `dev`'s state. @internal */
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

/** A settings refusal as the lines `forge cf dev` and `readTestServer` print, naming keys and never a value. @internal */
export function describeDevSettingsProblem(problem: DevSettingsProblem): string {
  if (problem.kind === "unreadable") return `\`${DEV_SETTINGS_FILE}\` cannot be read as JSON: fix it, or delete it to serve forge's defaults`;
  return [
    `\`${DEV_SETTINGS_FILE}\` holds settings forge cf dev cannot use:`,
    ...problem.issues.map((issue) => `  ${issue}`),
    "fix them, or delete the file to serve forge's defaults",
  ].join("\n");
}

/** The profile `forge cf dev` serves: forge's defaults for `name`, overridden key by key by that section of the settings; `origin` defaults to the served `https://ip:port`. @internal */
export function buildDevProfile(name: DevProfileName, settings: DevSettings): DevProfile {
  const section = settings[name] ?? {};
  const base = DEFAULTS[name];
  const ip = section.ip ?? base.ip;
  const port = section.port ?? base.port;
  return {
    name,
    env: section.env ?? base.env,
    ip,
    port,
    liveReload: section.liveReload ?? base.liveReload,
    interactive: base.interactive,
    persistTo: section.persistTo ?? base.persistTo,
    clearState: base.clearState,
    with: section.with ?? [],
    vars: section.vars ?? {},
    origin: section.origin ?? `${LOCAL_PROTOCOL}://${ip === ANY_ADDRESS ? LOOPBACK : ip}:${port}`,
  };
}
