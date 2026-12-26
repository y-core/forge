import { defineDetectorExcludes } from "../warden/src/rules/define";
import { SURFACE_SPECS } from "./exemptions";

export const detectorExcludes = defineDetectorExcludes({
  all: [
    {
      globs: ["warden/src/rules/check.test.ts"],
      reason: "The detectors' own test plants a line each pattern must find, so every hit there is a fixture.",
    },
  ],
  warn: [
    { globs: ["*.node.mjs"], reason: "Bundles `bun run gen:bundles` writes from source every detector already reads." },
    { globs: ["tests/fixtures/**"], reason: "Consumer-shaped fixture apps that stand in for a host repository, not forge's own code." },
  ],
  rules: {
    "code-rules-module-state": {
      globs: [
        "src/ui/client/**",
        "src/auth/client/**",
        "src/testing/d1/**",
        "src/testing/harness.ts",
        "src/testing/harness-config.ts",
        "src/render/markdown/editor/**/client/**",
        "src/ui/chrome/client.ts",
      ],
      reason: "Browser modules hold one visitor's page state, and the test harness holds one test's; neither serves a request.",
    },
    "code-rules-named-exports": {
      globs: ["src/tooling/lint/plugin.ts"],
      reason: "The lint plugin is loaded by the linter through a default export.",
    },
    "library-architecture-web-apis-only": {
      globs: ["src/testing/d1/**", "src/testing/harness.ts", "src/testing/harness-config.ts", "src/testing/snapshot.ts", "src/ui/assets/build/**"],
      reason: "The test harness runs under Bun and the asset builder at build time; neither reaches a Worker.",
    },
    "library-architecture-waituntil-covers-work": {
      globs: ["src/ui/client/**", "src/auth/client/**", "src/ui/core/client.ts", "src/testing/**"],
      reason: "Browser modules, service workers included, and the test stand-ins for the Worker context run outside a Worker request.",
    },
    "libs-boundaries-required-false": {
      globs: ["src/storage/*/bindings.ts"],
      reason: "`required: false` there makes a storage binding optional; it relaxes no verification.",
    },
    "libs-boundaries-log-fields": { globs: ["src/tooling/**"], reason: "The tooling prints terminal lines for a person, not log records." },
    "libs-testing-concrete-import": {
      globs: [
        ...SURFACE_SPECS.keys(),
        "src/testing/back-channel.seam.test.ts",
        "src/tooling/cf/gen/cf-env-gen.test.ts",
        "src/tooling/gate/checks/asset-manifest.test.ts",
        "src/tooling/gate/checks/bundle-shadow.test.ts",
      ],
      reason:
        "A surface spec's subject is the published barrel itself (`config/exemptions.ts`), the seam spec proves the export map a relying app imports through, and the tooling specs hold app modules as text, whose package imports they never run.",
    },
    "plain-language-us-spelling-code": {
      // warden-allow plain-language-us-spelling-code — the paths of the command named for `CATALOGUE.md`
      globs: ["warden/src/checks/docs-style*", "warden/src/catalogue/**", "warden/src/cli/catalogue*", "warden/src/gate/warden*"],
      reason:
        // warden-allow plain-language-us-spelling-code — the command named for `CATALOGUE.md`
        "The spelling check's own word list names the British spellings it refuses, and the `warden catalogue` command and its `CATALOGUE.md` drift check are named for the file.",
    },
  },
});
