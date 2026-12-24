import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listSecretBindingNames } from "../../../config/secrets";
import type { SecretDefinitions } from "../../../config/types";
import { v } from "../../../validation/validation";
import { CliError } from "../../cli/errors";
import { gitWorkTree } from "../../cli/worktree.fixture";
import type { WranglerConfig } from "../types";
import { assessSecretsConfig } from "./config";
import { planSecrets } from "./remote";
import { assessLocalSecrets, describeSecretStatus, pruneFlag, assessRemoteSecrets, renderSecretStatus } from "./status";
import type { SecretStatusReport, SecretStatusRow, ServedSecrets } from "./types";

function bindsAll(definitions: SecretDefinitions): ServedSecrets {
  const { required, optional } = listSecretBindingNames(definitions);
  return { required: new Set([...required, ...optional]), local: true };
}

const DEFINITIONS: SecretDefinitions = { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] } };

const dir = mkdtempSync(join(tmpdir(), "forge-secret-status-"));
const configPath = join(dir, "wrangler.jsonc");
writeFileSync(configPath, "{}\n", "utf-8");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("assessLocalSecrets", () => {
  it("shows a fresh clone's root slots as generated on first run, with no step remaining", () => {
    const report = assessLocalSecrets({ configPath, definitions: DEFINITIONS, config: { name: "app" }, served: bindsAll(DEFINITIONS) });
    expect([report.rows.map((row) => [row.name, row.state]), report.remaining]).toEqual([
      [
        ["APP_KEY_A", "generated-on-first-run"],
        ["APP_KEY_B", "generated-on-first-run"],
      ],
      0,
    ]);
  });
});

const KEY_A = "0123456789abcdef".repeat(4);
const KEY_B = "fedcba9876543210".repeat(4);
const TURNSTILE = "turnstile-dev-value-q7";
const ACCOUNT = "4242";
const DEV_VARS_VALUE = "dev-vars-value-zz9";
const VALUES = [KEY_A, KEY_B, TURNSTILE, ACCOUNT, DEV_VARS_VALUE];

const APP_NAME = "status-app";
const SANDBOX = "use a sandbox or least-scope key: any agent in this workspace can read a dev value";
const PROVIDED_FILE = ".forge/secrets/provided.json";

const FULL: SecretDefinitions = {
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  TURNSTILE_SECRET_KEY: {
    kind: "provided",
    source: "the Turnstile widget's settings page",
    schema: v.pipe(v.string(), v.minLength(1)),
    host: "challenges.cloudflare.com",
  },
  ACCOUNT_ID: { kind: "provided", source: "the provider's account page", schema: v.pipe(v.string(), v.regex(/^\d+$/)) },
};
const CONFIG: WranglerConfig = { name: APP_NAME, vars: { APP_KEY_ACTIVE: "A", MODE: "dev" } };

const parents: string[] = [];

afterEach(() => {
  for (const parent of parents.splice(0)) {
    const secrets = join(parent, APP_NAME, ".forge", "secrets");
    if (existsSync(secrets)) chmodSync(secrets, 0o700);
    rmSync(parent, { recursive: true, force: true });
  }
});

function freshApp(): { app: string; config: string; secrets: string } {
  const parent = mkdtempSync(join(tmpdir(), "forge-secret-status-app-"));
  parents.push(parent);
  const app = join(parent, APP_NAME);
  mkdirSync(app);
  writeFileSync(join(app, "wrangler.jsonc"), "{}\n", "utf-8");
  return { app, config: join(app, "wrangler.jsonc"), secrets: join(app, ".forge", "secrets") };
}

function plant(path: string, content: string, mode = 0o600): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { encoding: "utf-8", mode });
  chmodSync(path, mode);
}

function status(app: { config: string }, definitions: SecretDefinitions = FULL): SecretStatusReport {
  return assessLocalSecrets({ configPath: app.config, definitions, config: CONFIG, served: bindsAll(definitions) });
}

function leaked(report: SecretStatusReport): string[] {
  const printed = `${JSON.stringify(report)}\n${renderSecretStatus(report)}`;
  return VALUES.filter((value) => printed.includes(value));
}

const ok = (name: string, kind: "root" | "provided", root: string | null = null): SecretStatusRow => ({ name, kind, root, state: "ok", next: [] });
const firstRun = (slot: string): SecretStatusRow => ({
  name: slot,
  kind: "root",
  root: "APP_KEY",
  state: "generated-on-first-run",
  next: ["run `forge cf dev`, which generates it"],
});
const MISSING_TURNSTILE: SecretStatusRow = {
  name: "TURNSTILE_SECRET_KEY",
  kind: "provided",
  root: null,
  state: "missing",
  next: [
    "source: the Turnstile widget's settings page",
    "run `forge cf secret set TURNSTILE_SECRET_KEY`",
    SANDBOX,
    `devctl egress allow --for ${APP_NAME} --apply challenges.cloudflare.com`,
  ],
};
const MISSING_ACCOUNT: SecretStatusRow = {
  name: "ACCOUNT_ID",
  kind: "provided",
  root: null,
  state: "missing",
  next: ["source: the provider's account page", "run `forge cf secret set ACCOUNT_ID`", SANDBOX],
};
const ALL_SET = { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B };
const ALL_PROVIDED = { TURNSTILE_SECRET_KEY: TURNSTILE, ACCOUNT_ID: ACCOUNT };

describe("assessLocalSecrets — the rows of declared secrets", () => {
  it("on a fresh clone lists each slot under its root and each provided value with its source, sandbox note and egress step", () => {
    const report = status(freshApp());
    expect([report, leaked(report)]).toEqual([
      {
        rows: [firstRun("APP_KEY_A"), firstRun("APP_KEY_B"), MISSING_TURNSTILE, MISSING_ACCOUNT],
        target: { kind: "local" },
        steps: [],
        remaining: 2,
        blocking: 2,
      },
      [],
    ]);
  });

  it("names no egress step for a provided value that declares no host", () => {
    const report = status(freshApp());
    expect(report.rows.find((row) => row.name === "ACCOUNT_ID")?.next.some((step) => step.startsWith("devctl egress"))).toBe(false);
  });

  it("names the app directory's basename in the egress step, whatever the config is called", () => {
    const app = freshApp();
    const other = join(app.app, "wrangler.other.jsonc");
    writeFileSync(other, "{}\n", "utf-8");
    const report = assessLocalSecrets({ configPath: other, definitions: FULL, config: CONFIG, served: bindsAll(FULL) });
    expect(report.rows.find((row) => row.name === "TURNSTILE_SECRET_KEY")?.next.at(-1)).toBe(
      `devctl egress allow --for ${APP_NAME} --apply challenges.cloudflare.com`,
    );
  });

  it("is ready, with no step left, when every slot and provided value is set and valid", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED));
    const report = status(app);
    expect([report, leaked(report)]).toEqual([
      {
        rows: [
          ok("APP_KEY_A", "root", "APP_KEY"),
          ok("APP_KEY_B", "root", "APP_KEY"),
          ok("TURNSTILE_SECRET_KEY", "provided"),
          ok("ACCOUNT_ID", "provided"),
        ],
        target: { kind: "local" },
        steps: [],
        remaining: 0,
        blocking: 0,
      },
      [],
    ]);
  });

  it("shows a provided value its schema refuses as invalid, with the replace step, and counts it", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify({ ...ALL_PROVIDED, ACCOUNT_ID: "forty-two" }));
    const report = status(app);
    expect([report.rows.find((row) => row.name === "ACCOUNT_ID"), report.remaining, leaked(report)]).toEqual([
      {
        name: "ACCOUNT_ID",
        kind: "provided",
        root: null,
        state: "invalid",
        next: ["source: the provider's account page", `replace ACCOUNT_ID in ${PROVIDED_FILE}: its value fails the declared schema`, SANDBOX],
      },
      1,
      [],
    ]);
  });

  it("shows an empty provided value as missing", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify({ ...ALL_PROVIDED, ACCOUNT_ID: "" }));
    const report = status(app);
    expect([report.rows.find((row) => row.name === "ACCOUNT_ID"), report.remaining]).toEqual([MISSING_ACCOUNT, 1]);
  });

  const slots: { name: string; stored: Record<string, string>; invalid: string }[] = [
    { name: "a slot that is no hex key", stored: { APP_KEY_A: "not-a-key", APP_KEY_B: KEY_B }, invalid: "APP_KEY_A" },
    { name: "a B slot equal to A", stored: { APP_KEY_A: KEY_A, APP_KEY_B: KEY_A }, invalid: "APP_KEY_B" },
  ];

  for (const { name, stored, invalid } of slots) {
    it(`shows ${name} as invalid, replaced by \`forge cf dev\`, and counts it as a step`, () => {
      const app = freshApp();
      plant(join(app.secrets, "generated.json"), JSON.stringify(stored));
      plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED));
      const report = status(app);
      expect([report.rows.find((row) => row.name === invalid), report.remaining, leaked(report)]).toEqual([
        { name: invalid, kind: "root", root: "APP_KEY", state: "invalid", next: ["run `forge cf dev`, which replaces it"] },
        1,
        [],
      ]);
    });
  }

  it("shows one missing slot as generated on first run, and does not count it", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify({ APP_KEY_A: KEY_A }));
    plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED));
    const report = status(app);
    expect([report.rows.slice(0, 2), report.remaining]).toEqual([[ok("APP_KEY_A", "root", "APP_KEY"), firstRun("APP_KEY_B")], 0]);
  });
});

describe("assessLocalSecrets — an optional provided secret", () => {
  const WITH_OPTIONAL: SecretDefinitions = {
    ...FULL,
    ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.pipe(v.string(), v.minLength(32)) },
  };
  const absent: SecretStatusRow = { name: "ADMIN_APPROVAL_CODE", kind: "provided", root: null, state: "optional-absent", next: [] };

  for (const { name, provided } of [
    { name: "absent", provided: ALL_PROVIDED },
    { name: "set to the empty string", provided: { ...ALL_PROVIDED, ADMIN_APPROVAL_CODE: "" } },
  ]) {
    it(`shows it ${name} as optional-absent, settled, so the app is ready`, () => {
      const app = freshApp();
      plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
      plant(join(app.secrets, "provided.json"), JSON.stringify(provided));
      const report = status(app, WITH_OPTIONAL);
      expect([report.rows.at(-1), report.remaining, report.blocking]).toEqual([absent, 0, 0]);
    });
  }

  it("still shows a value its schema refuses as invalid, and counts it", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify({ ...ALL_PROVIDED, ADMIN_APPROVAL_CODE: "too-short" }));
    const report = status(app, WITH_OPTIONAL);
    expect([report.rows.at(-1)?.state, report.remaining]).toEqual(["invalid", 1]);
  });
});

describe("assessLocalSecrets — what the block forge cf dev serves binds", () => {
  const CODE = "c".repeat(32);
  const WITH_OPTIONAL: SecretDefinitions = {
    ...FULL,
    ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.pipe(v.string(), v.minLength(32)) },
  };
  const REQUIRED = ["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY", "ACCOUNT_ID"];
  const SYNC_STEP = (name: string): string =>
    `add \`${name}\` to the served block's \`secrets.required\`, since wrangler binds no other secret from forge cf dev's environment; or run \`forge cf sync --commit\`, which writes \`secrets.required\` into the config and also reconciles the Cloudflare account`;
  const DEPLOYED_STEP =
    "`forge cf dev` serves a block a deploy reads, whose `secrets.required` lists no optional secret: serve `env.dev` (declare it, or set `dev.env` in .forge/settings.json), or remove it from .forge/secrets/provided.json";
  const unbound = (name: string, kind: "root" | "provided", root: string | null, step: string): SecretStatusRow => ({
    name,
    kind,
    root,
    state: "unbound",
    next: [step],
  });

  function assess(provided: Record<string, string>, required: readonly string[], local: boolean, generated: Record<string, string> = ALL_SET) {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(generated));
    plant(join(app.secrets, "provided.json"), JSON.stringify(provided));
    const report = assessLocalSecrets({
      configPath: app.config,
      definitions: WITH_OPTIONAL,
      config: CONFIG,
      served: { required: new Set(required), local },
    });
    const printed = `${JSON.stringify(report)}\n${renderSecretStatus(report)}`;
    return { report, leaked: [...leaked(report), ...(printed.includes(CODE) ? [CODE] : [])] };
  }

  it("shows an optional value that is set and listed as ok, with no step left", () => {
    const { report, leaked: values } = assess({ ...ALL_PROVIDED, ADMIN_APPROVAL_CODE: CODE }, [...REQUIRED, "ADMIN_APPROVAL_CODE"], true);
    expect([report.rows.at(-1), report.remaining, values]).toEqual([ok("ADMIN_APPROVAL_CODE", "provided"), 0, []]);
  });

  it("shows an optional value set but not listed by env.dev as unbound, with the sync step, and counts it", () => {
    const { report, leaked: values } = assess({ ...ALL_PROVIDED, ADMIN_APPROVAL_CODE: CODE }, REQUIRED, true);
    expect([report.rows.at(-1), report.remaining, values]).toEqual([
      unbound("ADMIN_APPROVAL_CODE", "provided", null, SYNC_STEP("ADMIN_APPROVAL_CODE")),
      1,
      [],
    ]);
  });

  it("shows an optional value set while a deployed block is served as unbound, naming env.dev and the provided file", () => {
    const { report, leaked: values } = assess({ ...ALL_PROVIDED, ADMIN_APPROVAL_CODE: CODE }, REQUIRED, false);
    expect([report.rows.at(-1), report.remaining, values]).toEqual([unbound("ADMIN_APPROVAL_CODE", "provided", null, DEPLOYED_STEP), 1, []]);
  });

  it.each([
    { name: "listed by env.dev", required: [...REQUIRED, "ADMIN_APPROVAL_CODE"], local: true },
    { name: "unlisted by env.dev", required: REQUIRED, local: true },
    { name: "unlisted by a deployed block", required: REQUIRED, local: false },
  ])("shows an absent optional value as optional-absent, $name", ({ required, local }) => {
    const { report } = assess(ALL_PROVIDED, required, local);
    expect([report.rows.at(-1), report.remaining]).toEqual([
      { name: "ADMIN_APPROVAL_CODE", kind: "provided", root: null, state: "optional-absent", next: [] },
      0,
    ]);
  });

  it.each([
    { name: "a required provided value", missing: "ACCOUNT_ID", row: unbound("ACCOUNT_ID", "provided", null, SYNC_STEP("ACCOUNT_ID")) },
    { name: "a slot", missing: "APP_KEY_B", row: unbound("APP_KEY_B", "root", "APP_KEY", SYNC_STEP("APP_KEY_B")) },
  ])("shows $name the served block does not list as unbound, with the sync step, on a deployed block too", ({ missing, row }) => {
    const { report, leaked: values } = assess(
      ALL_PROVIDED,
      REQUIRED.filter((name) => name !== missing),
      false,
    );
    expect([report.rows.find((candidate) => candidate.name === missing), report.remaining, values]).toEqual([row, 1, []]);
  });

  it("leaves a missing slot the served block does not list as generated on first run", () => {
    const { report } = assess(ALL_PROVIDED, ["APP_KEY_A", "TURNSTILE_SECRET_KEY", "ACCOUNT_ID"], true, { APP_KEY_A: KEY_A });
    expect([report.rows.find((row) => row.name === "APP_KEY_B"), report.remaining]).toEqual([firstRun("APP_KEY_B"), 0]);
  });
});

describe("assessLocalSecrets — the files", () => {
  it("fails a group-readable provided.json, naming the file and its mode, and reads none of its values", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED), 0o640);
    const report = status(app);
    expect([report.rows.slice(2), report.remaining, leaked(report)]).toEqual([
      [
        MISSING_TURNSTILE,
        MISSING_ACCOUNT,
        {
          name: PROVIDED_FILE,
          kind: "file",
          root: null,
          state: "loose-permissions",
          next: [`chmod 600 ${PROVIDED_FILE}: it is 640, readable beyond its owner`],
        },
      ],
      3,
      [],
    ]);
  });

  it("fails a group-readable generated.json, naming it once", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET), 0o644);
    plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED));
    const report = status(app);
    expect([report.rows.filter((row) => row.kind === "file"), report.remaining, leaked(report)]).toEqual([
      [
        {
          name: ".forge/secrets/generated.json",
          kind: "file",
          root: null,
          state: "loose-permissions",
          next: ["chmod 600 .forge/secrets/generated.json: it is 644, readable beyond its owner"],
        },
      ],
      1,
      [],
    ]);
  });

  it("fails a group-readable folder once, though both files sit in it", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED));
    chmodSync(app.secrets, 0o750);
    const report = status(app);
    expect([report.rows.filter((row) => row.kind === "file"), leaked(report)]).toEqual([
      [
        {
          name: ".forge/secrets",
          kind: "file",
          root: null,
          state: "loose-permissions",
          next: ["chmod 700 .forge/secrets: it is 750, readable beyond its owner"],
        },
      ],
      [],
    ]);
  });

  it("names an undeclared key in provided.json as a step, and no value", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify({ ...ALL_PROVIDED, TURNSTYLE_KEY: TURNSTILE }));
    const report = status(app);
    expect([report.rows.filter((row) => row.kind === "file"), leaked(report)]).toEqual([
      [
        {
          name: PROVIDED_FILE,
          kind: "file",
          root: null,
          state: "undeclared",
          next: [`remove TURNSTYLE_KEY from ${PROVIDED_FILE}: no provided secret declares it`],
        },
      ],
      [],
    ]);
  });

  it("judges each declared provided value beside an undeclared key: ok with no step, the stray key one step", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify({ ...ALL_PROVIDED, TURNSTYLE_KEY: TURNSTILE }));
    const report = status(app);
    const providedRows = report.rows.filter((row) => row.kind === "provided");
    expect([
      providedRows.length > 0 && providedRows.every((row) => row.state === "ok" && row.next.length === 0),
      report.rows.filter((row) => row.state === "undeclared").map((row) => row.next),
      report.remaining,
      leaked(report),
    ]).toEqual([true, [[`remove TURNSTYLE_KEY from ${PROVIDED_FILE}: no provided secret declares it`]], 1, []]);
  });

  it("names a provided.json that is not JSON as a step, quoting none of it", () => {
    const app = freshApp();
    plant(join(app.secrets, "provided.json"), `TURNSTILE_SECRET_KEY=${TURNSTILE}\nACCOUNT_ID=${ACCOUNT}\n`);
    const report = status(app);
    expect([report.rows.filter((row) => row.kind === "file"), leaked(report)]).toEqual([
      [{ name: PROVIDED_FILE, kind: "file", root: null, state: "invalid", next: [`fix ${PROVIDED_FILE}: it is not one JSON object`] }],
      [],
    ]);
  });

  it("names a malformed generated.json as a step, since `forge cf dev` refuses it, quoting none of it", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), `{"APP_KEY_A": "${KEY_A}", `);
    plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED));
    const report = status(app);
    const name = ".forge/secrets/generated.json";
    expect([report.rows.slice(0, 2), report.rows.filter((row) => row.kind === "file"), report.remaining, leaked(report)]).toEqual([
      [firstRun("APP_KEY_A"), firstRun("APP_KEY_B")],
      [{ name, kind: "file", root: null, state: "invalid", next: [`fix ${name}: it is not one JSON object`] }],
      1,
      [],
    ]);
  });
  const linked: { name: string; link: (app: { app: string; secrets: string }, elsewhere: string) => [string, string]; reason: string }[] = [
    {
      name: "`.forge`",
      link: ({ app }, elsewhere) => {
        plant(join(elsewhere, "secrets", "generated.json"), JSON.stringify(ALL_SET));
        plant(join(elsewhere, "secrets", "provided.json"), JSON.stringify(ALL_PROVIDED));
        symlinkSync(elsewhere, join(app, ".forge"));
        return [join(app, ".forge"), join(elsewhere, "secrets", "provided.json")];
      },
      reason: "is a symbolic link; forge keeps its local files in a real folder, so replace the link with a directory",
    },
    {
      name: "`.forge/secrets`",
      link: ({ app, secrets }, elsewhere) => {
        plant(join(elsewhere, "generated.json"), JSON.stringify(ALL_SET));
        plant(join(elsewhere, "provided.json"), JSON.stringify(ALL_PROVIDED));
        mkdirSync(join(app, ".forge"), { mode: 0o700 });
        symlinkSync(elsewhere, secrets);
        return [secrets, join(elsewhere, "provided.json")];
      },
      reason: "is a symbolic link; forge keeps its local files in a real folder, so replace the link with a directory",
    },
    {
      name: "provided.json",
      link: ({ secrets }, elsewhere) => {
        plant(join(secrets, "generated.json"), JSON.stringify(ALL_SET));
        plant(join(elsewhere, "provided.json"), JSON.stringify(ALL_PROVIDED));
        symlinkSync(join(elsewhere, "provided.json"), join(secrets, "provided.json"));
        return [join(secrets, "provided.json"), join(elsewhere, "provided.json")];
      },
      reason: "is a symbolic link; forge keeps its local files as real files, so replace the link with the file itself",
    },
  ];

  for (const { name, link, reason } of linked) {
    it(`refuses a linked ${name} with an error naming it and no value, leaving the provided values it points at`, () => {
      const app = freshApp();
      const elsewhere = mkdtempSync(join(tmpdir(), "forge-secret-status-elsewhere-"));
      parents.push(elsewhere);
      const [path, target] = link(app, elsewhere);
      const error = (() => {
        try {
          return status(app);
        } catch (caught: unknown) {
          return caught;
        }
      })();
      const message = error instanceof Error ? error.message : "";
      expect([
        error instanceof CliError && error.kind,
        message,
        VALUES.filter((value) => message.includes(value)),
        readFileSync(target, "utf-8"),
      ]).toEqual(["invalid-args", `${path} ${reason}`, [], JSON.stringify(ALL_PROVIDED)]);
    });
  }
});

describe("assessLocalSecrets — a file git could commit", () => {
  const UNIGNORED = (name: string): SecretStatusRow => ({
    name,
    kind: "file",
    root: null,
    state: "unignored",
    next: ["add `.forge/` to .gitignore: git would commit this file"],
  });

  it("names both value files unignored, and counts them, in a work tree that does not ignore `.forge/`", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED));
    gitWorkTree(app.app, { ignore: "node_modules/\n" });
    const report = status(app);
    expect([report.rows.filter((row) => row.kind === "file"), report.remaining, report.blocking, leaked(report)]).toEqual([
      [UNIGNORED(".forge/secrets/generated.json"), UNIGNORED(PROVIDED_FILE)],
      2,
      2,
      [],
    ]);
  });

  it("names a tracked provided.json with the untrack step, the ignore rule and the leak warning", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED));
    gitWorkTree(app.app, { ignore: ".forge/\n", track: [PROVIDED_FILE] });
    const report = status(app);
    expect([report.rows.filter((row) => row.kind === "file"), report.remaining, leaked(report)]).toEqual([
      [
        {
          name: PROVIDED_FILE,
          kind: "file",
          root: null,
          state: "tracked",
          next: [
            `untrack it: \`git rm --cached ${PROVIDED_FILE}\``,
            "add `.forge/` to .gitignore",
            "if a commit holds it, treat each value in it as leaked",
          ],
        },
      ],
      1,
      [],
    ]);
  });

  it("is ready in a work tree that ignores `.forge/`", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED));
    gitWorkTree(app.app, { ignore: ".forge/\n" });
    const report = status(app);
    expect([report.rows.filter((row) => row.kind === "file"), report.remaining]).toEqual([[], 0]);
  });
});

describe("assessLocalSecrets — stray secret files", () => {
  it("shows a stray .dev.vars as a step naming the file, and reads none of its values", () => {
    const app = freshApp();
    writeFileSync(
      join(app.app, ".dev.vars"),
      `APP_KEY_A=${KEY_A}\nAPP_KEY_B=${KEY_B}\nTURNSTILE_SECRET_KEY=${TURNSTILE}\nACCOUNT_ID=${ACCOUNT}\nOTHER=${DEV_VARS_VALUE}\n`,
    );
    const report = status(app);
    expect([report, leaked(report)]).toEqual([
      {
        rows: [
          firstRun("APP_KEY_A"),
          firstRun("APP_KEY_B"),
          MISSING_TURNSTILE,
          MISSING_ACCOUNT,
          {
            name: ".dev.vars",
            kind: "file",
            root: null,
            state: "stray",
            next: [`move each provided value it holds to ${PROVIDED_FILE}`, "delete .dev.vars: forge never reads it"],
          },
        ],
        target: { kind: "local" },
        steps: [],
        remaining: 3,
        blocking: 3,
      },
      [],
    ]);
  });

  it("counts a stray file against an otherwise ready app", () => {
    const app = freshApp();
    plant(join(app.secrets, "generated.json"), JSON.stringify(ALL_SET));
    plant(join(app.secrets, "provided.json"), JSON.stringify(ALL_PROVIDED));
    writeFileSync(join(app.app, ".dev.vars.staging"), `OTHER=${DEV_VARS_VALUE}\n`);
    const report = status(app);
    expect([report.rows.at(-1)?.name, report.rows.at(-1)?.state, report.remaining]).toEqual([".dev.vars.staging", "stray", 1]);
  });

  const strays: { name: string; file: string; content: string; next: string[] }[] = [
    {
      name: "a .secrets.local.json",
      file: ".secrets.local.json",
      content: JSON.stringify({ ACCOUNT_ID: ACCOUNT }),
      next: [`move each provided value it holds to ${PROVIDED_FILE}`, "delete .secrets.local.json: forge never reads it"],
    },
    {
      name: "a .env line holding a declared secret",
      file: ".env",
      content: `TURNSTILE_SECRET_KEY=${TURNSTILE}\n`,
      next: [`move TURNSTILE_SECRET_KEY to ${PROVIDED_FILE}`, "delete the TURNSTILE_SECRET_KEY line from .env"],
    },
    {
      name: "a .env.local line holding a var",
      file: ".env.local",
      content: `MODE=${DEV_VARS_VALUE}\n`,
      next: ["delete the MODE line from .env.local: `vars` in the wrangler config supplies it"],
    },
    {
      name: "a .env line holding a root's slot",
      file: ".env",
      content: `APP_KEY_A=${KEY_A}\n`,
      next: ["delete the APP_KEY_A line from .env: `forge cf dev` generates it"],
    },
    {
      name: "an upper-case .DEV.VARS",
      file: ".DEV.VARS",
      content: `OTHER=${DEV_VARS_VALUE}\n`,
      next: [`move each provided value it holds to ${PROVIDED_FILE}`, "delete .DEV.VARS: forge never reads it"],
    },
  ];

  for (const { name, file, content, next } of strays) {
    it(`shows ${name} as a stray step naming the file, and no value`, () => {
      const app = freshApp();
      writeFileSync(join(app.app, file), content);
      const report = status(app);
      expect([report.rows.filter((row) => row.kind === "file"), leaked(report)]).toEqual([
        [{ name: file, kind: "file", root: null, state: "stray", next }],
        [],
      ]);
    });
  }

  it("shows a .env link that resolves to nothing as a stray step", () => {
    const app = freshApp();
    symlinkSync(join(app.app, "nowhere"), join(app.app, ".env"));
    expect(status(app).rows.filter((row) => row.kind === "file")).toEqual([
      { name: ".env", kind: "file", root: null, state: "stray", next: ["delete .env: it links to nothing"] },
    ]);
  });

  it("lists strays with no secret declared at all", () => {
    const app = freshApp();
    writeFileSync(join(app.app, ".dev.vars"), `OTHER=${DEV_VARS_VALUE}\n`);
    const report = status(app, {});
    expect([report.rows.map((row) => row.name), report.remaining]).toEqual([[".dev.vars"], 1]);
  });
});

describe("renderSecretStatus", () => {
  const report: SecretStatusReport = {
    target: { kind: "local" },
    rows: [firstRun("APP_KEY_A"), ok("APP_KEY_B", "root", "APP_KEY"), MISSING_ACCOUNT],
    steps: [],
    remaining: 1,
    blocking: 1,
  };

  it("renders one table of the rows, each row's steps joined by semicolons, and the verdict under it", () => {
    const compact: SecretStatusReport = {
      target: { kind: "local" },
      steps: [],
      blocking: 1,
      rows: [
        { name: "K_A", kind: "root", root: "K", state: "generated-on-first-run", next: ["run dev"] },
        { name: "P", kind: "provided", root: null, state: "missing", next: ["a", "b"] },
      ],
      remaining: 1,
    };
    expect(renderSecretStatus(compact)).toBe(
      [
        "┌──────┬──────────┬────────────────────────┬─────────┐",
        "│ Name │ Kind     │ State                  │ Next    │",
        "├──────┼──────────┼────────────────────────┼─────────┤",
        "│ K_A  │ root K   │ generated on first run │ run dev │",
        "│ P    │ provided │ missing                │ a; b    │",
        "└──────┴──────────┴────────────────────────┴─────────┘",
        "1 step remains before `forge cf dev` will start",
      ].join("\n"),
    );
  });

  const verdicts: { remaining: number; expected: string }[] = [
    { remaining: 0, expected: "ready: every declared secret is set locally" },
    { remaining: 1, expected: "1 step remains before `forge cf dev` will start" },
    { remaining: 3, expected: "3 steps remain before `forge cf dev` will start" },
  ];

  for (const { remaining, expected } of verdicts) {
    it(`ends with "${expected}" when ${remaining} remain`, () => {
      expect(
        renderSecretStatus({ ...report, remaining })
          .split("\n")
          .at(-1),
      ).toBe(expected);
    });
  }

  it("says no secret is declared, and ready, when there are no rows", () => {
    expect(renderSecretStatus({ target: { kind: "local" }, rows: [], steps: [], remaining: 0, blocking: 0 })).toBe(
      "no secret is declared\nready: every declared secret is set locally",
    );
  });

  it("wraps the steps to fit the width it is given", () => {
    const lines = renderSecretStatus(report, { width: 100 }).split("\n");
    expect(lines.every((line) => line.length <= 100)).toBe(true);
  });
});

const REMOTE_DEFINITIONS: SecretDefinitions = {
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.pipe(v.string(), v.minLength(1)) },
};
const SETTLED_BLOCK = { secrets: { required: ["APP_KEY_A", "APP_KEY_B", "API_KEY"] }, vars: { APP_KEY_ACTIVE: "A" } };
const REMOTE_CONFIG: WranglerConfig = { name: "app", env: { staging: SETTLED_BLOCK } };
const STAGING = { env: "staging", prefix: "env.staging.", scriptName: "app-staging", compatibilityDate: undefined, accountId: undefined };
const TOP = { env: null, prefix: "", scriptName: "app", compatibilityDate: undefined, accountId: undefined };

const REMOVE_API_KEY = "remove `API_KEY` from `env.staging`'s `vars`: Cloudflare deletes a secret when a var takes its name";
const SET_SELECTOR = 'set `env.staging`\'s var `APP_KEY_ACTIVE` to "A" or "B"';
const SYNC_STAGING = "run `forge cf sync --env staging --commit`";
const DEPLOY_STAGING = "deploy it: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard";
const SET_STAGING = "run `forge cf secret set API_KEY --env staging` on the host or in the dashboard, never in a workspace";
const SOURCE = "source: the provider's dashboard";

const slot = (name: string, missing: boolean): SecretStatusRow => ({
  name,
  kind: "root",
  root: "APP_KEY",
  state: missing ? "missing" : "ok",
  next: missing ? [`${SYNC_STAGING}, which generates it`] : [],
});
const PROVIDED_MISSING: SecretStatusRow = { name: "API_KEY", kind: "provided", root: null, state: "missing", next: [SOURCE, SET_STAGING] };
const PROVIDED_UNVERIFIED: SecretStatusRow = { name: "API_KEY", kind: "provided", root: null, state: "unverified", next: [] };

describe("assessRemoteSecrets — the rows and the ordered steps before a deploy", () => {
  const cases: { case: string; remote: readonly string[] | null; config?: WranglerConfig; expected: Omit<SecretStatusReport, "target"> }[] = [
    {
      case: "a Worker that does not exist yet: the provided value first, drafting it; then sync; then deploy",
      remote: null,
      expected: {
        rows: [slot("APP_KEY_A", true), slot("APP_KEY_B", true), PROVIDED_MISSING],
        steps: [`API_KEY — ${SOURCE}; then ${SET_STAGING}; this drafts the Worker, which does not exist yet`, SYNC_STAGING, DEPLOY_STAGING],
        remaining: 3,
        blocking: 1,
      },
    },
    {
      case: "an existing Worker missing a slot and the provided value: the provided value, then sync, then deploy",
      remote: ["APP_KEY_A"],
      expected: {
        rows: [slot("APP_KEY_A", false), slot("APP_KEY_B", true), PROVIDED_MISSING],
        steps: [`API_KEY — ${SOURCE}; then ${SET_STAGING}`, SYNC_STAGING, DEPLOY_STAGING],
        remaining: 2,
        blocking: 1,
      },
    },
    {
      case: "an existing Worker missing only the provided value: no sync step",
      remote: ["APP_KEY_A", "APP_KEY_B"],
      expected: {
        rows: [slot("APP_KEY_A", false), slot("APP_KEY_B", false), PROVIDED_MISSING],
        steps: [`API_KEY — ${SOURCE}; then ${SET_STAGING}`, DEPLOY_STAGING],
        remaining: 1,
        blocking: 1,
      },
    },
    {
      case: "an existing Worker missing only slots: nothing blocking, sync then deploy",
      remote: ["API_KEY"],
      expected: {
        rows: [slot("APP_KEY_A", true), slot("APP_KEY_B", true), PROVIDED_UNVERIFIED],
        steps: [SYNC_STAGING, DEPLOY_STAGING],
        remaining: 2,
        blocking: 0,
      },
    },
    {
      case: "a fully set Worker: ready, its provided value unverified and not counted",
      remote: ["APP_KEY_A", "APP_KEY_B", "API_KEY"],
      expected: {
        rows: [slot("APP_KEY_A", false), slot("APP_KEY_B", false), PROVIDED_UNVERIFIED],
        steps: [DEPLOY_STAGING],
        remaining: 0,
        blocking: 0,
      },
    },
    {
      case: "a stale name: kept, and named for --prune",
      remote: ["APP_KEY_A", "APP_KEY_B", "API_KEY", "OLD_KEY"],
      expected: {
        rows: [
          slot("APP_KEY_A", false),
          slot("APP_KEY_B", false),
          PROVIDED_UNVERIFIED,
          {
            name: "OLD_KEY",
            kind: "deployed",
            root: null,
            state: "stale",
            next: [
              "kept: no declaration holds it; once nothing reads it, run `forge cf sync --env staging --commit --prune OLD_KEY`, which deletes it",
            ],
          },
        ],
        steps: [DEPLOY_STAGING],
        remaining: 0,
        blocking: 0,
      },
    },
    {
      case: "stale key material: kept, and named for --prune-key",
      remote: ["APP_KEY_A", "APP_KEY_B", "API_KEY", "OLD_ROOT_A", "APP_KEY_RING"],
      expected: {
        rows: [
          slot("APP_KEY_A", false),
          slot("APP_KEY_B", false),
          PROVIDED_UNVERIFIED,
          {
            name: "OLD_ROOT_A",
            kind: "deployed",
            root: null,
            state: "stale",
            next: [
              "kept: no declaration holds it; once nothing reads it, run `forge cf sync --env staging --commit --prune-key OLD_ROOT_A`, which deletes it",
            ],
          },
          {
            name: "APP_KEY_RING",
            kind: "deployed",
            root: null,
            state: "stale",
            next: [
              "kept: no declaration holds it; once nothing reads it, run `forge cf sync --env staging --commit --prune-key APP_KEY_RING`, which deletes it",
            ],
          },
        ],
        steps: [DEPLOY_STAGING],
        remaining: 0,
        blocking: 0,
      },
    },
    {
      case: "the environment's block lacking `secrets` and its selector: drift sync rewrites",
      remote: ["APP_KEY_A", "APP_KEY_B", "API_KEY"],
      config: { name: "app", secrets: { required: ["APP_KEY_A", "APP_KEY_B", "API_KEY"] }, vars: { APP_KEY_ACTIVE: "A" }, env: { staging: {} } },
      expected: {
        rows: [
          slot("APP_KEY_A", false),
          slot("APP_KEY_B", false),
          PROVIDED_UNVERIFIED,
          {
            name: "secrets",
            kind: "config",
            root: null,
            state: "drift",
            next: [
              "`env.staging` has no `secrets` block — wrangler does not inherit one into an environment",
              `${SYNC_STAGING}, which rewrites it`,
            ],
          },
          {
            name: "APP_KEY_ACTIVE",
            kind: "config",
            root: null,
            state: "drift",
            next: ['`env.staging` does not set the var `APP_KEY_ACTIVE` to "A" or "B"', `${SYNC_STAGING}, which rewrites it`],
          },
        ],
        steps: [SYNC_STAGING, DEPLOY_STAGING],
        remaining: 2,
        blocking: 0,
      },
    },
    {
      case: "a var shadowing a secret: removed by hand, which sync does not do",
      remote: ["APP_KEY_A", "APP_KEY_B", "API_KEY"],
      config: { name: "app", env: { staging: { ...SETTLED_BLOCK, vars: { APP_KEY_ACTIVE: "A", API_KEY: "plain" } } } },
      expected: {
        rows: [
          slot("APP_KEY_A", false),
          slot("APP_KEY_B", false),
          PROVIDED_UNVERIFIED,
          {
            name: "API_KEY",
            kind: "config",
            root: null,
            state: "drift",
            next: ["`env.staging` declares `API_KEY` in `vars`, which Cloudflare would write over the secret of that name", REMOVE_API_KEY],
          },
        ],
        steps: [REMOVE_API_KEY, DEPLOY_STAGING],
        remaining: 1,
        blocking: 1,
      },
    },
    {
      case: "a selector that is neither A nor B: set by hand, which sync does not do",
      remote: ["APP_KEY_A", "APP_KEY_B", "API_KEY"],
      config: { name: "app", env: { staging: { ...SETTLED_BLOCK, vars: { APP_KEY_ACTIVE: "C" } } } },
      expected: {
        rows: [
          slot("APP_KEY_A", false),
          slot("APP_KEY_B", false),
          PROVIDED_UNVERIFIED,
          {
            name: "APP_KEY_ACTIVE",
            kind: "config",
            root: null,
            state: "drift",
            next: ['`env.staging` does not set the var `APP_KEY_ACTIVE` to "A" or "B"', SET_SELECTOR],
          },
        ],
        steps: [SET_SELECTOR, DEPLOY_STAGING],
        remaining: 1,
        blocking: 1,
      },
    },
  ];

  for (const { case: name, remote, config, expected } of cases) {
    it(`reports ${name}`, () => {
      const plan = planSecrets({ definitions: REMOTE_DEFINITIONS, target: STAGING, remote });
      expect(assessRemoteSecrets({ plan, definitions: REMOTE_DEFINITIONS, config: config ?? REMOTE_CONFIG })).toEqual({
        target: { kind: "remote", env: "staging", scriptName: "app-staging", workerExists: remote !== null },
        ...expected,
      });
    });
  }

  it("names the sync step when one stale name to delete is all that is pending", () => {
    const remote = ["APP_KEY_A", "APP_KEY_B", "API_KEY", "OLD_KEY"];
    const plan = planSecrets({ definitions: REMOTE_DEFINITIONS, target: STAGING, remote, prune: ["OLD_KEY"] });
    expect(assessRemoteSecrets({ plan, definitions: REMOTE_DEFINITIONS, config: REMOTE_CONFIG }).steps).toEqual([SYNC_STAGING, DEPLOY_STAGING]);
  });

  it("leaves out the drift of a block it does not target: the top level's missing `secrets` block and selector under a staging report", () => {
    const plan = planSecrets({ definitions: REMOTE_DEFINITIONS, target: STAGING, remote: ["APP_KEY_A", "APP_KEY_B", "API_KEY"] });
    const report = assessRemoteSecrets({ plan, definitions: REMOTE_DEFINITIONS, config: REMOTE_CONFIG });
    const topLevel = assessSecretsConfig(REMOTE_CONFIG, REMOTE_DEFINITIONS).filter((problem) => problem.prefix === "");
    expect([topLevel.map((problem) => problem.kind), report.rows.filter((row) => row.kind === "config")]).toEqual([
      ["no-secrets-block", "bad-selector"],
      [],
    ]);
  });

  it("names the top-level Worker with --remote and the bare sync command and the Workers Builds deploy", () => {
    const config: WranglerConfig = { name: "app", ...SETTLED_BLOCK };
    const plan = planSecrets({ definitions: REMOTE_DEFINITIONS, target: TOP, remote: ["APP_KEY_A"] });
    const report = assessRemoteSecrets({ plan, definitions: REMOTE_DEFINITIONS, config });
    expect([report.steps, report.rows.map((row) => row.next)]).toEqual([
      [
        `API_KEY — ${SOURCE}; then run \`forge cf secret set API_KEY --remote\` on the host or in the dashboard, never in a workspace`,
        "run `forge cf sync --commit`",
        "deploy it: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard",
      ],
      [
        [],
        ["run `forge cf sync --commit`, which generates it"],
        [SOURCE, "run `forge cf secret set API_KEY --remote` on the host or in the dashboard, never in a workspace"],
      ],
    ]);
  });
});

describe("assessRemoteSecrets — an optional provided secret", () => {
  const WITH_OPTIONAL: SecretDefinitions = {
    ...REMOTE_DEFINITIONS,
    ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.string() },
  };

  it("shows it absent as optional-absent: settled, not blocking, and no set step", () => {
    const plan = planSecrets({ definitions: WITH_OPTIONAL, target: STAGING, remote: ["APP_KEY_A", "APP_KEY_B", "API_KEY"] });
    expect(assessRemoteSecrets({ plan, definitions: WITH_OPTIONAL, config: REMOTE_CONFIG })).toEqual({
      target: { kind: "remote", env: "staging", scriptName: "app-staging", workerExists: true },
      rows: [
        slot("APP_KEY_A", false),
        slot("APP_KEY_B", false),
        PROVIDED_UNVERIFIED,
        { name: "ADMIN_APPROVAL_CODE", kind: "provided", root: null, state: "optional-absent", next: [] },
      ],
      steps: [DEPLOY_STAGING],
      remaining: 0,
      blocking: 0,
    });
  });

  it("shows it deployed as unverified, never stale", () => {
    const plan = planSecrets({ definitions: WITH_OPTIONAL, target: STAGING, remote: ["APP_KEY_A", "APP_KEY_B", "API_KEY", "ADMIN_APPROVAL_CODE"] });
    const report = assessRemoteSecrets({ plan, definitions: WITH_OPTIONAL, config: REMOTE_CONFIG });
    expect([report.rows.at(-1), report.remaining]).toEqual([
      { name: "ADMIN_APPROVAL_CODE", kind: "provided", root: null, state: "unverified", next: [] },
      0,
    ]);
  });
});

describe("pruneFlag", () => {
  it.each([
    { name: "OLD_KEY", expected: "--prune" },
    { name: "TURNSTILE_SECRET_KEY", expected: "--prune" },
    { name: "OLD_ROOT_C", expected: "--prune" },
    { name: "old_root_a", expected: "--prune" },
    { name: "old_ROOT_A", expected: "--prune" },
    { name: "OLD_ROOT_AB", expected: "--prune" },
    { name: "old_APP_KEY_RING", expected: "--prune" },
    { name: "_A", expected: "--prune" },
    { name: "KEY_RING", expected: "--prune" },
    { name: "APP_KEY_RINGS", expected: "--prune" },
    { name: "OLD_ROOT_A", expected: "--prune-key" },
    { name: "OLD_ROOT_B", expected: "--prune-key" },
    { name: "X_A", expected: "--prune-key" },
    { name: "APP_KEY_RING", expected: "--prune-key" },
    { name: "SESSION2_KEY_RING", expected: "--prune-key" },
  ])("names $expected for $name", ({ name, expected }) => {
    expect(pruneFlag(name)).toBe(expected);
  });
});

describe("renderSecretStatus — a deployed Worker", () => {
  const render = (remote: readonly string[] | null) =>
    renderSecretStatus(
      assessRemoteSecrets({
        plan: planSecrets({ definitions: REMOTE_DEFINITIONS, target: STAGING, remote }),
        definitions: REMOTE_DEFINITIONS,
        config: REMOTE_CONFIG,
      }),
      { width: 200 },
    );

  it("prints the table, the numbered steps and the verdict naming how many rows only a person can settle", () => {
    expect(render(["APP_KEY_A"])).toBe(
      [
        "┌───────────┬──────────────┬─────────┬─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐",
        "│ Name      │ Kind         │ State   │ Next                                                                                                                                    │",
        "├───────────┼──────────────┼─────────┼─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤",
        "│ APP_KEY_A │ root APP_KEY │ ok      │                                                                                                                                         │",
        "│ APP_KEY_B │ root APP_KEY │ missing │ run `forge cf sync --env staging --commit`, which generates it                                                                          │",
        "│ API_KEY   │ provided     │ missing │ source: the provider's dashboard; run `forge cf secret set API_KEY --env staging` on the host or in the dashboard, never in a workspace │",
        "└───────────┴──────────────┴─────────┴─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘",
        "1. API_KEY — source: the provider's dashboard; then run `forge cf secret set API_KEY --env staging` on the host or in the dashboard, never in a workspace",
        "2. run `forge cf sync --env staging --commit`",
        "3. deploy it: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard",
        "2 rows stand between app-staging and a deploy, 1 of them only a person can settle",
      ].join("\n"),
    );
  });

  it("says ready, naming the Worker, under the one deploy step", () => {
    expect(render(["APP_KEY_A", "APP_KEY_B", "API_KEY"]).split("\n").slice(-2)).toEqual([
      "1. deploy it: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard",
      "ready: every declared secret is set on app-staging",
    ]);
  });
});

describe("describeSecretStatus", () => {
  const report = assessRemoteSecrets({
    plan: planSecrets({ definitions: REMOTE_DEFINITIONS, target: STAGING, remote: ["APP_KEY_A"] }),
    definitions: REMOTE_DEFINITIONS,
    config: REMOTE_CONFIG,
  });

  it("holds the rows the status table renders, titled by the deployed Worker, with the steps and the verdict as footers", () => {
    const section = describeSecretStatus(report);
    const rendered = renderSecretStatus(report, { width: 200 });
    expect(section.title).toBe("Deployed secrets — app-staging");
    expect(section.rows.map((row) => row.Name)).toEqual(["APP_KEY_A", "APP_KEY_B", "API_KEY"]);
    expect(section.rows.every((row) => Object.values(row).every((cell) => cell === "" || rendered.includes(cell)))).toBe(true);
    expect(section.footers).toEqual(rendered.split("\n").slice(-4));
  });

  it("says no secret is declared when the report has no rows", () => {
    const empty: SecretStatusReport = { target: { kind: "local" }, rows: [], steps: [], remaining: 0, blocking: 0 };
    expect(describeSecretStatus(empty)).toEqual({
      title: "Local secrets",
      rows: [],
      footers: ["no secret is declared", "ready: every declared secret is set locally"],
    });
  });
});
