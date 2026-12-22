import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveAppRoot } from "../src/tooling/cli/app-root";
import { FORGE_STATE_RECIPES } from "../src/tooling/gate/checks/class-groups";
import type { ClassGroupsCheckOptions, DesignScaleCheckOptions, IccProfileCheckOptions } from "../src/tooling/gate/checks/types";

/** Resolved from this file's location, never `process.cwd()`. */
export const repoRoot = resolveAppRoot(resolve(dirname(fileURLToPath(import.meta.url)), ".."));

/** The directory every stylesheet forge ships lives in. */
export const CSS_DIR = "src/ui/assets/css";

/** Every tree the comment budget holds, with the generated bundles a local `wrangler dev` leaves in any `.wrangler` excluded. */
export const COMMENT_BUDGET_SOURCES = [
  "src",
  "config",
  "scripts",
  "warden/src",
  "warden/claude/skills",
  ".claude/skills",
  "tests",
  ".types",
  "playwright.config.ts",
  "!**/.wrangler",
];

/** What `gen:class-groups` writes and `validate-class-groups` compares. */
export const CLASS_GROUPS_OPTIONS: ClassGroupsCheckOptions = {
  root: repoRoot,
  stylesheet: `${CSS_DIR}/tailwind.css`,
  table: "src/ui/core/utils/class-groups.ts",
  fixer: "bun run gen:class-groups",
  stateRecipes: FORGE_STATE_RECIPES,
};

/** What `gen:design-scale` writes and `validate-design-scale` compares. */
export const DESIGN_SCALE_OPTIONS: DesignScaleCheckOptions = {
  root: repoRoot,
  stylesheet: `${CSS_DIR}/tailwind.css`,
  table: "src/tooling/lint/data/design-scale.ts",
  fixer: "bun run gen:design-scale",
};

/** What `gen:icc` writes and `validate-icc-profile` compares. */
export const ICC_PROFILE_OPTIONS: IccProfileCheckOptions = {
  root: repoRoot,
  profile: "src/render/pdf/sRGB2014.icc",
  module: "src/render/pdf/icc.ts",
  fixer: "bun run gen:icc",
};
