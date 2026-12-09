import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { createCheckResult, createFailure } from "../finding";
import type { CheckResult } from "../types";
import { deriveClassGroups, renderClassGroups } from "./class-groups-parse";
import { canonicalizeModuleSource, convertFileUrlToPath, loadDesignSystem } from "./design-system";
import type { ClassGroupTable } from "./types";
import type { ClassGroupsCheckOptions } from "./types";

/** The `forge-ui.css` `@utility` recipes that paint nothing in the base state. @public */
export const FORGE_STATE_RECIPES: readonly string[] = ["focus-ring", "focus-ring-outset", "state-busy", "state-disabled", "state-invalid"];

/** Compiles the stylesheet and derives the conflict table it implies. @public */
export async function deriveTable(config: ClassGroupsCheckOptions): Promise<ClassGroupTable> {
  return deriveClassGroups(await loadDesignSystem(resolve(config.root, config.stylesheet)), config.stateRecipes);
}

/** Regenerates the table from the stylesheet and reports any drift from the committed module. @public */
export async function checkClassGroups(config: ClassGroupsCheckOptions): Promise<CheckResult> {
  return checkClassGroupsAgainst(config, await deriveTable(config));
}

/** Reports any drift between an already derived table and the committed module. @public */
export function checkClassGroupsAgainst(config: ClassGroupsCheckOptions, table: ClassGroupTable): CheckResult {
  const expected = renderClassGroups(table, config);
  const path = resolve(config.root, config.table);

  let actual: string;
  try {
    actual = readFileSync(path, "utf-8");
  } catch {
    return createCheckResult(
      [createFailure("the generated conflict table is missing", { file: config.table, detail: [`run \`${config.fixer}\``] })],
      "",
    );
  }

  if (canonicalizeModuleSource(actual) === canonicalizeModuleSource(expected)) {
    return createCheckResult(
      [],
      `${config.table} matches the ${table.statics.size} static and ${table.roots.size} root groups \`${config.stylesheet}\` compiles to`,
    );
  }

  return createCheckResult(
    [
      createFailure("the committed conflict table no longer matches the design system", {
        file: config.table,
        detail: [
          `\`${config.stylesheet}\` now compiles to a different table — a \`tailwindcss\` release, a theme edit, or a hand edit to the generated file`,
          `run \`${config.fixer}\` and review the diff before committing it`,
        ],
      }),
    ],
    "",
  );
}

/** Writes the derived table over the committed module. @public */
export async function writeClassGroups(config: ClassGroupsCheckOptions): Promise<void> {
  writeFileSync(resolve(config.root, config.table), renderClassGroups(await deriveTable(config), config), "utf-8");
}

if (import.meta.main) {
  const root = resolve(dirname(convertFileUrlToPath(import.meta.url)), "../../../..");
  await writeClassGroups({
    root,
    stylesheet: "src/ui/assets/css/tailwind.css",
    table: "src/ui/core/utils/class-groups.ts",
    fixer: "bun run gen:class-groups",
    stateRecipes: FORGE_STATE_RECIPES,
  });
  console.log("wrote src/ui/core/utils/class-groups.ts");
}
