import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineSecrets } from "../../../config/secrets";
import { v } from "../../../validation/validation";
import { diffConfig } from "../config/diff";
import { readDeployment } from "../config/environment";
import { loadWranglerConfig } from "../config/parse";
import { writeWranglerConfig } from "../config/write";
import type { WranglerConfig } from "../types";
import {
  describeSecretsProblem,
  describeSecretsRemedy,
  describeSettlement,
  repairSecretsConfig,
  flipSelectorConfig,
  assessSecretsConfig,
  readServedSecrets,
} from "./config";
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

describe("assessSecretsConfig — an optional provided secret in env.dev, which nothing deploys", () => {
  const WITH_OPTIONAL = { required: [...REQUIRED.required, "ADMIN_APPROVAL_CODE"] };

  it("reports env.dev leaving it out of `secrets.required`, since wrangler binds only what that list names", () => {
    const config: WranglerConfig = { name: "app", secrets: REQUIRED, vars: SELECTED, env: { dev: { secrets: REQUIRED, vars: SELECTED } } };
    expect(assessSecretsConfig(config, withOptional)).toEqual([{ kind: "unrequired", prefix: "env.dev.", name: "ADMIN_APPROVAL_CODE" }]);
  });

  it("accepts env.dev listing it", () => {
    const config: WranglerConfig = { name: "app", secrets: REQUIRED, vars: SELECTED, env: { dev: { secrets: WITH_OPTIONAL, vars: SELECTED } } };
    expect(assessSecretsConfig(config, withOptional)).toEqual([]);
  });

  it.each([
    {
      name: "the top level listing it",
      top: WITH_OPTIONAL,
      staging: REQUIRED,
      expected: [{ kind: "optional-required", prefix: "", name: "ADMIN_APPROVAL_CODE" }],
    },
    {
      name: "env.staging listing it",
      top: REQUIRED,
      staging: WITH_OPTIONAL,
      expected: [{ kind: "optional-required", prefix: "env.staging.", name: "ADMIN_APPROVAL_CODE" }],
    },
    { name: "neither deployed block listing it", top: REQUIRED, staging: REQUIRED, expected: [] },
  ])("still holds a deployed block to the required names beside an env.dev that lists it: $name", ({ top, staging, expected }) => {
    const config: WranglerConfig = {
      name: "app",
      secrets: top,
      vars: SELECTED,
      env: { staging: { secrets: staging, vars: SELECTED }, dev: { secrets: WITH_OPTIONAL, vars: SELECTED } },
    };
    expect(assessSecretsConfig(config, withOptional)).toEqual(expected);
  });

  it("is written into env.dev alone by repairSecretsConfig, after the required names", () => {
    const config: WranglerConfig = { name: "app", secrets: WITH_OPTIONAL, vars: SELECTED, env: { staging: { secrets: WITH_OPTIONAL }, dev: {} } };
    const fixed = repairSecretsConfig(config, withOptional);
    expect([fixed.secrets, fixed.env?.staging?.secrets, fixed.env?.dev?.secrets, assessSecretsConfig(fixed, withOptional)]).toEqual([
      REQUIRED,
      REQUIRED,
      WITH_OPTIONAL,
      [],
    ]);
  });
});

describe("assessSecretsConfig — an optional provided secret in env.test, which only --tests serves", () => {
  const WITH_OPTIONAL = { required: [...REQUIRED.required, "ADMIN_APPROVAL_CODE"] };

  it("reports env.test leaving it out of `secrets.required`", () => {
    const config: WranglerConfig = { name: "app", secrets: REQUIRED, vars: SELECTED, env: { test: { secrets: REQUIRED, vars: SELECTED } } };
    expect(assessSecretsConfig(config, withOptional)).toEqual([{ kind: "unrequired", prefix: "env.test.", name: "ADMIN_APPROVAL_CODE" }]);
  });

  it("accepts env.test listing it, reporting no optional-required", () => {
    const config: WranglerConfig = { name: "app", secrets: REQUIRED, vars: SELECTED, env: { test: { secrets: WITH_OPTIONAL, vars: SELECTED } } };
    expect(assessSecretsConfig(config, withOptional)).toEqual([]);
  });

  it("is written into env.test and not env.production by repairSecretsConfig", () => {
    const config: WranglerConfig = { name: "app", secrets: REQUIRED, vars: SELECTED, env: { production: {}, test: {} } };
    const fixed = repairSecretsConfig(config, withOptional);
    expect([fixed.env?.production?.secrets, fixed.env?.test?.secrets, assessSecretsConfig(fixed, withOptional)]).toEqual([
      REQUIRED,
      WITH_OPTIONAL,
      [],
    ]);
  });
});

describe("readServedSecrets", () => {
  const served = (config: WranglerConfig, env: string) => {
    const deployment = readDeployment(config, env);
    if (!deployment.ok) throw new Error(`no ${env} deployment`);
    return readServedSecrets(config, deployment.data);
  };

  it("reads a stated env.dev as local, with its own list", () => {
    const config: WranglerConfig = {
      name: "app",
      secrets: REQUIRED,
      env: { dev: { secrets: { required: ["API_TOKEN", "ADMIN_APPROVAL_CODE"] } } },
    };
    expect(served(config, "dev")).toEqual({ required: new Set(["API_TOKEN", "ADMIN_APPROVAL_CODE"]), local: true });
  });

  it("reads dev served from a config with no env block as the top level a deploy reads, with the top-level list", () => {
    expect(served({ name: "app", secrets: REQUIRED }, "dev")).toEqual({ required: new Set(REQUIRED.required), local: false });
  });

  it("reads a stated env.test as local, with its own list", () => {
    const config: WranglerConfig = { name: "app", secrets: REQUIRED, env: { test: { secrets: { required: ["API_TOKEN"] } } } };
    expect(served(config, "test")).toEqual({ required: new Set(["API_TOKEN"]), local: true });
  });

  it("reads env.staging as a deployed block", () => {
    const config: WranglerConfig = { name: "app", secrets: REQUIRED, env: { staging: { secrets: { required: ["API_TOKEN"] } } } };
    expect(served(config, "staging")).toEqual({ required: new Set(["API_TOKEN"]), local: false });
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

describe("describeSecretsRemedy — a missing secrets block", () => {
  const LOCAL = "every declared secret, the optional ones included";
  it.each([
    { prefix: "env.dev.", list: LOCAL },
    { prefix: "env.test.", list: LOCAL },
    { prefix: "env.staging.", list: "every declared secret not marked optional" },
  ])("asks $prefix for $list", ({ prefix, list }) => {
    expect(describeSecretsRemedy({ kind: "no-secrets-block", prefix })).toBe(
      `give \`${prefix.slice(0, -1)}\` a \`secrets\` block whose \`required\` lists ${list}; or run \`forge cf sync --commit\`, which writes \`secrets.required\` into the config and also reconciles the Cloudflare account`,
    );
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

describe("describeSettlement", () => {
  const VALUES = [undefined, "A", "B", "C", "b", 1, null];
  const REQUIREDS = [undefined, { required: [] }, REQUIRED, { required: [...REQUIRED.required, "OLD_SECRET"] }];
  const block = (secrets: unknown, selector: unknown, shadow: boolean) => ({
    ...(secrets === undefined ? {} : { secrets }),
    vars: { ...(selector === undefined ? {} : { APP_KEY_ACTIVE: selector }), ...(shadow ? { API_TOKEN: "plain" } : {}) },
  });
  const configs = REQUIREDS.flatMap((secrets) =>
    VALUES.flatMap((selector) =>
      [false, true].map(
        (shadow) =>
          ({ name: "app", ...block(secrets, selector, shadow), env: { staging: block(secrets, selector, shadow) } }) as unknown as WranglerConfig,
      ),
    ),
  );

  it("names `forge cf sync --commit` for exactly the problems the written config no longer has", () => {
    const wrong = configs.flatMap((config) => {
      const left = assessSecretsConfig(repairSecretsConfig(config, definitions), definitions).map(describeSecretsProblem);
      return assessSecretsConfig(config, definitions).filter(
        (problem) => describeSettlement(problem, config, definitions).includes("sync --commit") === left.includes(describeSecretsProblem(problem)),
      );
    });
    expect(wrong).toEqual([]);
  });

  it("gives the hand edit for a selector that is neither A nor B, and for a var that shadows a secret", () => {
    const config = { name: "app", secrets: REQUIRED, vars: { APP_KEY_ACTIVE: "C", API_TOKEN: "plain" } } as WranglerConfig;
    expect(assessSecretsConfig(config, definitions).map((problem) => describeSettlement(problem, config, definitions))).toEqual([
      'set the top level\'s var `APP_KEY_ACTIVE` to "A" or "B"',
      "remove `API_TOKEN` from the top level's `vars`: Cloudflare deletes a secret when a var takes its name",
    ]);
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
