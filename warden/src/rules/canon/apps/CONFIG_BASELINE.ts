import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "config-baseline-no-local-type-aware-lint",
    statement: "An application shall not add `createTypeAwareLintStep` to its own step table.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bcreateTypeAwareLintStep\b`,
        paths: ["config/"],
        level: "warn",
        triage: "A comment naming the step is harmless; a call adds a second `lint:types` row the gate refuses.",
      },
    ],
  },
  {
    id: "config-baseline-config-dir-scope",
    statement:
      "`config/` shall hold only the entry points a tool loads, the plain modules they import and the state a tool writes there, not a test, a script or a subdirectory no tool writes.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-tsconfig-extends-base",
    statement:
      "`tsconfig.json` shall extend `TSCONFIG_BASE` and shall not set a compiler option the base already sets, `tsconfig.node.json` shall extend `./tsconfig.json` and set nothing but `include`, and `tsconfig.config.json` shall extend `./tsconfig.json` and set nothing but `include` and `compilerOptions.types`.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-tsconfig-no-exclude",
    statement:
      "None of `tsconfig.json`, `tsconfig.node.json` and `tsconfig.config.json` shall have an `exclude` key, and no file `tsconfig.json` reaches shall reference `@y-core/forge/testing/node` or `@y-core/forge/tooling/build-time`.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-build-time-program",
    statement:
      "`tsconfig.config.json` shall name `@y-core/forge/tooling/build-time` as its only `types` entry and include every `.ts` file under `config/` and `scripts/` and `playwright.config.ts` while reaching neither `src/` nor `tests/`, neither `tsconfig.json` nor `tsconfig.node.json` shall include them, and `tsconfig.json` shall not name that subpath in `types`.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-oxlint-extends-base",
    statement: "`.oxlintrc.json` shall extend `OXLINT_BASE`, and shall not set `plugins`, `jsPlugins`, `categories` or a rule the base carries.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-oxlint-ignore-patterns",
    statement: "`.oxlintrc.json`'s `ignorePatterns` shall name the generated trees, `.forge` and `.types`.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-oxlint-override-reasoned",
    statement: "Every override in `.oxlintrc.json` shall have a comment above it stating why it exists.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"overrides"\s*:`,
        paths: [".oxlintrc.json"],
        level: "warn",
        triage: "Each block under the key is a local override; one with no comment above it saying why it exists is the defect.",
        examples: { hits: [[".oxlintrc.json", '  "overrides": [']], passes: [[".oxlintrc.json", '  "rules": {']] },
      },
    ],
  },
  {
    id: "config-baseline-oxfmt-copy",
    statement: "`.oxfmtrc.json` shall hold every key of the oxfmt base with the base's value, and every entry of the base's `ignorePatterns`.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-toolchain-exact-pin",
    statement:
      "`oxlint`, `oxlint-tsgolint`, `@playwright/test` and the `packageManager` Bun shall each be pinned to one exact version, with no range.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"(?:oxlint(?:-tsgolint)?|@playwright/test)"\s*:\s*"(?!\d+\.\d+\.\d+")|"packageManager"\s*:\s*"bun@(?!\d+\.\d+\.\d+")`,
        paths: ["package.json"],
        pcre: true,
        level: "fail",
        examples: {
          hits: [
            ["package.json", '    "oxlint": "^1.94.0",'],
            ["package.json", '    "oxlint-tsgolint": "~7.0.2007",'],
            ["package.json", '    "@playwright/test": "^1.65.1",'],
            ["package.json", '  "packageManager": "bun@^1.4.4",'],
          ],
          passes: [
            ["package.json", '    "oxlint": "1.94.0",'],
            ["package.json", '    "oxlint-tsgolint": "7.0.2007",'],
            ["package.json", '    "@playwright/test": "1.65.1",'],
            ["package.json", '  "packageManager": "bun@1.4.4",'],
          ],
        },
      },
    ],
  },
  {
    id: "config-baseline-caret-outside-toolchain",
    statement: "A devDependency outside the toolchain, such as `wrangler`, `tailwindcss` or `esbuild`, shall take a caret range.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"(?:wrangler|tailwindcss|esbuild)"\s*:\s*"[^^]`,
        paths: ["package.json"],
        level: "fail",
        examples: {
          hits: [
            ["package.json", '    "wrangler": "4.164.0",'],
            ["package.json", '    "esbuild": "~0.25.0",'],
            ["package.json", '    "wrangler": "latest",'],
            ["package.json", '    "tailwindcss": "*",'],
            ["package.json", '    "esbuild": ">=0.25.0",'],
          ],
          passes: [
            ["package.json", '    "wrangler": "^4.164.0",'],
            ["package.json", '    "tailwindcss": "^4.1.0",'],
          ],
        },
      },
    ],
  },
  {
    id: "config-baseline-minimum-release-age",
    statement: "`bunfig.toml` shall set `[install] minimumReleaseAge` to at least three days, 259200 seconds.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-config-module-named-define",
    statement:
      "A config module shall export one value and nothing else, `export const <name> = define<Name>(…)`, where `<name>` is its imported `define` helper's name with `define` dropped and the first letter lower-cased (`defineStepsConfig` → `stepsConfig`, `defineRules` → `rules`).",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-config-module-declares-only",
    statement: "A config module's top level shall hold only imports, `const` declarations and its one named export.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-type-aware-linter-pinned",
    statement: "`oxlint-tsgolint` shall be a devDependency pinned at the version the installed `oxlint` peer-requires.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "config-baseline-fleet-toolchain-pin",
    statement: "An application shall pin `oxlint`, `oxlint-tsgolint` and the `packageManager` Bun at the versions the installed forge pins.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
]);
