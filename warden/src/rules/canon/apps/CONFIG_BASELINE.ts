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
    id: "config-baseline-lint-directive-names-rule",
    statement: "A lint disable directive in an application shall name the rules it suppresses.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(?:(?://|/\*)|^\s*\*?)\s*(?:es|ox)lint-disable(?:-line|-next-line)?\s*(?:--.*?)?(?:\*/.*)?$`,
        pcre: true,
        paths: ["src/", "tests/", "config/", "playwright.config.ts"],
        exclude: ["*.md"],
        level: "fail",
        examples: {
          hits: [
            ["src/worker.ts", "  debugger; // eslint-disable-line"],
            ["src/worker.ts", "  debugger; // oxlint-disable-line"],
            ["src/worker.ts", "/* eslint-disable */"],
            ["src/worker.ts", "/* oxlint-disable */"],
            ["src/worker.ts", "  // eslint-disable-next-line -- generated"],
            ["src/worker.ts", "  // oxlint-disable-next-line -- generated"],
            ["src/worker.ts", "  debugger; // eslint-disable-line -- see a*b"],
            ["src/worker.ts", "  debugger; // oxlint-disable-line -- see a*b"],
            ["src/worker.ts", " * eslint-disable"],
            ["src/worker.ts", " * oxlint-disable"],
          ],
          passes: [
            ["src/worker.ts", "  debugger; // eslint-disable-line no-debugger"],
            ["src/worker.ts", "  debugger; // oxlint-disable-line no-debugger"],
            ["src/worker.ts", "/* eslint-disable typescript/no-explicit-any */"],
            ["src/worker.ts", "  // eslint-disable-next-line no-console -- the CLI writes to stdout"],
            ["src/worker.ts", "  // oxlint-disable-next-line no-console -- the CLI writes to stdout"],
            ["src/worker.ts", "  debugger; // eslint-disable-line no-debugger -- see a*b"],
            ["src/worker.ts", " * eslint-disable no-console"],
          ],
        },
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
    statement: "`@playwright/test` and the `packageManager` Bun shall each be pinned to one exact version, with no range.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"@playwright/test"\s*:\s*"(?!\d+\.\d+\.\d+")|"packageManager"\s*:\s*"bun@(?!\d+\.\d+\.\d+")`,
        paths: ["package.json"],
        pcre: true,
        level: "fail",
        examples: {
          hits: [
            ["package.json", '    "@playwright/test": "^1.65.1",'],
            ["package.json", '  "packageManager": "bun@^1.4.4",'],
          ],
          passes: [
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
      {
        kind: "rg",
        pattern: String.raw`^\s*"(?!(?:version|wrangler|tailwindcss|esbuild|bun|@playwright/test)")[@\w][\w./@-]*"\s*:\s*"[~=]?\d+\.\d+(?:\.\d+)?[^"\s]*"`,
        paths: ["package.json"],
        pcre: true,
        level: "warn",
        triage:
          "A runtime dependency, an `overrides` entry or an `engines` floor pinned for a stated reason is fine; a devDependency outside the toolchain held to one version is the defect.",
        examples: {
          hits: [
            ["package.json", '    "vite": "6.0.0",'],
            ["package.json", '    "@types/node": "~24.0.0"'],
          ],
          passes: [
            ["package.json", '    "vite": "^6.0.0",'],
            ["package.json", '  "version": "1.2.0",'],
            ["package.json", '    "@playwright/test": "1.65.1",'],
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
    id: "config-baseline-fleet-toolchain-pin",
    statement: "An application shall pin each toolchain package the installed forge pins, and the `packageManager` Bun, at forge's versions.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
]);
