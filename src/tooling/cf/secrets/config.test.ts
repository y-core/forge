import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineSecrets } from "../../../config/secrets";
import { v } from "../../../validation/validation";
import { diffConfig } from "../config/diff";
import { loadWranglerConfig } from "../config/parse";
import { writeWranglerConfig } from "../config/write";
import type { WranglerConfig } from "../types";
import { describeSecretsProblem, repairSecretsConfig, flipSelectorConfig, assessSecretsConfig } from "./config";
import type { SecretsConfigProblem } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const { definitions } = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_TOKEN: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});

const REQUIRED = { required: ["APP_KEY_A", "APP_KEY_B", "API_TOKEN"] };
const SELECTED = { APP_KEY_ACTIVE: "A" };

const withOptional = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_TOKEN: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
  ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.string() },
}).definitions;

describe("assessSecretsConfig", () => {
  const cases: { name: string; config: WranglerConfig; expected: SecretsConfigProblem[] }[] = [
    {
      name: "nothing for a config requiring exactly the declared names with a valid selector in every deployment",
      config: { name: "app", secrets: REQUIRED, vars: SELECTED, env: { staging: { secrets: REQUIRED, vars: { APP_KEY_ACTIVE: "B" } } } },
      expected: [],
    },
    { name: "a top level with no secrets block", config: { name: "app", vars: SELECTED }, expected: [{ kind: "no-secrets-block", prefix: "" }] },
    {
      name: "an environment with no secrets block, which does not inherit the top level's",
      config: { name: "app", secrets: REQUIRED, vars: SELECTED, env: { staging: { vars: SELECTED } } },
      expected: [{ kind: "no-secrets-block", prefix: "env.staging." }],
    },
    {
      name: "a declared provided secret left out of `required`",
      config: { name: "app", secrets: { required: ["APP_KEY_A", "APP_KEY_B"] }, vars: SELECTED },
      expected: [{ kind: "unrequired", prefix: "", name: "API_TOKEN" }],
    },
    {
      name: "a required name nothing declares",
      config: { name: "app", secrets: { required: [...REQUIRED.required, "OLD_SECRET"] }, vars: SELECTED },
      expected: [{ kind: "undeclared", prefix: "", name: "OLD_SECRET" }],
    },
    {
      name: "a root missing one slot, naming the root and the slot",
      config: { name: "app", secrets: { required: ["APP_KEY_A", "API_TOKEN"] }, vars: SELECTED },
      expected: [{ kind: "missing-slot", prefix: "", root: "APP_KEY", slot: "APP_KEY_B" }],
    },
    {
      name: "a root required by its bare name rather than its slots",
      config: { name: "app", secrets: { required: ["APP_KEY", "API_TOKEN"] }, vars: SELECTED },
      expected: [
        { kind: "missing-slot", prefix: "", root: "APP_KEY", slot: "APP_KEY_A" },
        { kind: "missing-slot", prefix: "", root: "APP_KEY", slot: "APP_KEY_B" },
        { kind: "undeclared", prefix: "", name: "APP_KEY" },
      ],
    },
    {
      name: "an absent selector",
      config: { name: "app", secrets: REQUIRED },
      expected: [{ kind: "bad-selector", prefix: "", selector: "APP_KEY_ACTIVE" }],
    },
    {
      name: 'a selector of "C"',
      config: { name: "app", secrets: REQUIRED, vars: { APP_KEY_ACTIVE: "C" } },
      expected: [{ kind: "bad-selector", prefix: "", selector: "APP_KEY_ACTIVE" }],
    },
    {
      name: "a lower-case selector",
      config: { name: "app", secrets: REQUIRED, vars: { APP_KEY_ACTIVE: "a" } },
      expected: [{ kind: "bad-selector", prefix: "", selector: "APP_KEY_ACTIVE" }],
    },
    {
      name: "an environment's absent selector, which it does not inherit from the top level",
      config: { name: "app", secrets: REQUIRED, vars: SELECTED, env: { staging: { secrets: REQUIRED, vars: { MODE: "staging" } } } },
      expected: [{ kind: "bad-selector", prefix: "env.staging.", selector: "APP_KEY_ACTIVE" }],
    },
    {
      name: "a declared provided name set in `vars`",
      config: { name: "app", secrets: REQUIRED, vars: { ...SELECTED, API_TOKEN: "token-value" } },
      expected: [{ kind: "var-shadows-secret", prefix: "", name: "API_TOKEN" }],
    },
    {
      name: "a root's slot set in an environment's `vars`",
      config: {
        name: "app",
        secrets: REQUIRED,
        vars: SELECTED,
        env: { prod: { secrets: REQUIRED, vars: { ...SELECTED, APP_KEY_B: "slot-value" } } },
      },
      expected: [{ kind: "var-shadows-secret", prefix: "env.prod.", name: "APP_KEY_B" }],
    },
  ];

  for (const { name, config, expected } of cases) {
    it(`reports ${name}`, () => {
      expect(assessSecretsConfig(config, definitions)).toEqual(expected);
    });
  }
});

describe("assessSecretsConfig — an optional provided secret", () => {
  it("accepts it absent from `secrets.required`", () => {
    const config: WranglerConfig = { name: "app", secrets: REQUIRED, vars: SELECTED, env: { staging: { secrets: REQUIRED, vars: SELECTED } } };
    expect(assessSecretsConfig(config, withOptional)).toEqual([]);
  });

  it("reports it listed in `secrets.required`, where a deploy would fail once it is retired", () => {
    const config: WranglerConfig = { name: "app", secrets: { required: [...REQUIRED.required, "ADMIN_APPROVAL_CODE"] }, vars: SELECTED };
    expect(assessSecretsConfig(config, withOptional)).toEqual([{ kind: "optional-required", prefix: "", name: "ADMIN_APPROVAL_CODE" }]);
  });

  it("reports a var of its name, which Cloudflare would write over the secret", () => {
    const config: WranglerConfig = { name: "app", secrets: REQUIRED, vars: { ...SELECTED, ADMIN_APPROVAL_CODE: "x" } };
    expect(assessSecretsConfig(config, withOptional)).toEqual([{ kind: "var-shadows-secret", prefix: "", name: "ADMIN_APPROVAL_CODE" }]);
  });

  it("is dropped from `secrets.required` by repairSecretsConfig", () => {
    const config: WranglerConfig = { name: "app", secrets: { required: [...REQUIRED.required, "ADMIN_APPROVAL_CODE"] }, vars: SELECTED };
    const fixed = repairSecretsConfig(config, withOptional);
    expect([fixed.secrets, assessSecretsConfig(fixed, withOptional)]).toEqual([REQUIRED, []]);
  });
});

describe("describeSecretsProblem", () => {
  const cases: { problem: SecretsConfigProblem; expected: string }[] = [
    {
      problem: { kind: "no-secrets-block", prefix: "env.staging." },
      expected: "`env.staging` has no `secrets` block — wrangler does not inherit one into an environment",
    },
    {
      problem: { kind: "unrequired", prefix: "", name: "API_TOKEN" },
      expected: "the top level does not list the declared secret `API_TOKEN` in `secrets.required`",
    },
    {
      problem: { kind: "undeclared", prefix: "", name: "OLD_SECRET" },
      expected: "the top level lists `OLD_SECRET` in `secrets.required`, which the secrets declaration does not declare",
    },
    {
      problem: { kind: "optional-required", prefix: "", name: "ADMIN_APPROVAL_CODE" },
      expected:
        "the top level lists `ADMIN_APPROVAL_CODE` in `secrets.required`, which the secrets declaration marks optional — a deploy would fail once it is retired",
    },
    {
      problem: { kind: "missing-slot", prefix: "env.prod.", root: "APP_KEY", slot: "APP_KEY_B" },
      expected: "`env.prod` does not list `APP_KEY_B`, a slot of the key root `APP_KEY`, in `secrets.required`",
    },
    {
      problem: { kind: "bad-selector", prefix: "", selector: "APP_KEY_ACTIVE" },
      expected: 'the top level does not set the var `APP_KEY_ACTIVE` to "A" or "B"',
    },
    {
      problem: { kind: "var-shadows-secret", prefix: "", name: "API_TOKEN" },
      expected: "the top level declares `API_TOKEN` in `vars`, which Cloudflare would write over the secret of that name",
    },
  ];

  for (const { problem, expected } of cases) {
    it(`names the block and the name for a ${problem.kind} problem`, () => {
      expect(describeSecretsProblem(problem)).toBe(expected);
    });
  }

  it("prints no var value when a var shadows a secret", () => {
    const config: WranglerConfig = { name: "app", secrets: REQUIRED, vars: { ...SELECTED, API_TOKEN: "token-value-xyz" } };
    const lines = assessSecretsConfig(config, definitions).map(describeSecretsProblem);
    expect([lines.length, lines.filter((line) => line.includes("token-value-xyz"))]).toEqual([1, []]);
  });
});

describe("repairSecretsConfig", () => {
  it("leaves nothing for assessSecretsConfig to report when no var shadows a secret", () => {
    const config: WranglerConfig = { name: "app", env: { staging: {} } };
    expect(assessSecretsConfig(repairSecretsConfig(config, definitions), definitions)).toEqual([]);
  });

  it("writes `required` in declaration order, replacing a stale list, in every block", () => {
    const config: WranglerConfig = { name: "app", secrets: { required: ["OLD_SECRET", "API_TOKEN"] }, vars: SELECTED, env: { staging: {} } };
    const fixed = repairSecretsConfig(config, definitions);
    expect([fixed.secrets, fixed.env?.staging?.secrets]).toEqual([REQUIRED, REQUIRED]);
  });

  it('adds a missing selector as "A" and keeps one already set to "B"', () => {
    const config: WranglerConfig = { name: "app", vars: { MODE: "prod" }, env: { staging: { vars: { APP_KEY_ACTIVE: "B" } }, dev: {} } };
    const fixed = repairSecretsConfig(config, definitions);
    expect([fixed.vars, fixed.env?.staging?.vars, fixed.env?.dev?.vars]).toEqual([
      { MODE: "prod", APP_KEY_ACTIVE: "A" },
      { APP_KEY_ACTIVE: "B" },
      { APP_KEY_ACTIVE: "A" },
    ]);
  });

  it("removes no var, so a var shadowing a secret is still reported for a person to delete", () => {
    const config: WranglerConfig = { name: "app", vars: { ...SELECTED, API_TOKEN: "token-value" } };
    const fixed = repairSecretsConfig(config, definitions);
    expect([fixed.vars, assessSecretsConfig(fixed, definitions)]).toEqual([
      { ...SELECTED, API_TOKEN: "token-value" },
      [{ kind: "var-shadows-secret", prefix: "", name: "API_TOKEN" }],
    ]);
  });

  it("keeps the other members of an existing secrets block", () => {
    const config = { name: "app", secrets: { required: [], note: "kept" }, vars: SELECTED } as WranglerConfig;
    expect(repairSecretsConfig(config, definitions).secrets).toEqual({ ...REQUIRED, note: "kept" });
  });

  it("leaves the input config untouched", () => {
    const config: WranglerConfig = { name: "app", env: { staging: {} } };
    repairSecretsConfig(config, definitions);
    expect(config).toEqual({ name: "app", env: { staging: {} } });
  });
});

describe("flipSelectorConfig", () => {
  const config: WranglerConfig = {
    name: "app",
    vars: { MODE: "prod", APP_KEY_ACTIVE: "A" },
    env: { dev: { vars: { APP_KEY_ACTIVE: "A" } }, staging: { vars: { APP_KEY_ACTIVE: "A" } } },
  };

  const cases: { case: string; prefixes: string[]; expected: unknown[] }[] = [
    { case: "the top level alone", prefixes: [""], expected: [{ kind: "set", path: ["vars", "APP_KEY_ACTIVE"], value: "B" }] },
    {
      case: "one environment alone",
      prefixes: ["env.staging."],
      expected: [{ kind: "set", path: ["env", "staging", "vars", "APP_KEY_ACTIVE"], value: "B" }],
    },
    {
      case: "the top level and env.dev together",
      prefixes: ["", "env.dev."],
      expected: [
        { kind: "set", path: ["vars", "APP_KEY_ACTIVE"], value: "B" },
        { kind: "set", path: ["env", "dev", "vars", "APP_KEY_ACTIVE"], value: "B" },
      ],
    },
    { case: "an environment the config does not declare", prefixes: ["env.nope."], expected: [] },
  ];
  for (const { case: name, prefixes, expected } of cases) {
    it(`sets the selector in ${name}, one set per block and nothing else`, () => {
      expect(diffConfig(config, flipSelectorConfig(config, prefixes, "APP_KEY_ACTIVE", "B"))).toEqual(expected);
    });
  }

  it("leaves the input config untouched", () => {
    const before = structuredClone(config);
    flipSelectorConfig(config, ["", "env.dev.", "env.staging."], "APP_KEY_ACTIVE", "B");
    expect(config).toEqual(before);
  });
});

describe("repairSecretsConfig written back, as `cf sync --commit` writes it", () => {
  function wranglerFile(source: string): string {
    const dir = mkdtempSync(join(tmpdir(), "forge-secrets-fix-"));
    roots.push(dir);
    const path = join(dir, "wrangler.jsonc");
    writeFileSync(path, source);
    return path;
  }

  const DRIFTED = `{
  // the worker
  "name": "app",
  "secrets": { "required": ["APP_KEY_A", "OLD_SECRET"] }, // drifted
  "vars": { "MODE": "prod" },
  "env": {
    // staging has neither block
    "staging": {}
  }
}
`;

  it("writes a file that judges clean, every comment kept", () => {
    const path = wranglerFile(DRIFTED);
    const loaded = loadWranglerConfig(path);
    const write = writeWranglerConfig(loaded, repairSecretsConfig(loaded.config, definitions));
    const written = readFileSync(path, "utf-8");
    const comments = ["// the worker", "// drifted", "// staging has neither block"].filter((comment) => written.includes(comment));

    expect([write.ok, assessSecretsConfig(loadWranglerConfig(path).config, definitions), comments.length]).toEqual([true, [], 3]);
  });

  it("writes nothing to a config already in step", () => {
    const path = wranglerFile(`{
  // in step
  "name": "app",
  "secrets": { "required": ["APP_KEY_A", "APP_KEY_B", "API_TOKEN"] },
  "vars": { "APP_KEY_ACTIVE": "B" }
}
`);
    const loaded = loadWranglerConfig(path);
    const write = writeWranglerConfig(loaded, repairSecretsConfig(loaded.config, definitions));
    expect(write).toEqual({ ok: true, data: { path, written: false, edits: 0 } });
  });
});
