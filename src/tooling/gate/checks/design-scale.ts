import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { createCheckResult, createFailure } from "../finding";
import type { CheckResult } from "../types";
import { deriveDesignScale, renderDesignScale } from "./design-scale-parse";
import { canonicalizeModuleSource, convertFileUrlToPath, loadDesignSystem } from "./design-system";
import type { DesignScale } from "./types";
import type { DesignScaleCheckOptions } from "./types";

/** Compiles the stylesheet and derives the scale it implies. @public */
export async function deriveScale(config: DesignScaleCheckOptions): Promise<DesignScale> {
  return deriveDesignScale(await loadDesignSystem(resolve(config.root, config.stylesheet)));
}

/** Regenerates the scale from the stylesheet and reports any drift from the committed module. @public */
export async function checkDesignScale(config: DesignScaleCheckOptions): Promise<CheckResult> {
  return compareDesignScale(config, await deriveScale(config));
}

/** Reports any drift between an already derived scale and the committed module. @public */
export function compareDesignScale(config: DesignScaleCheckOptions, scale: DesignScale): CheckResult {
  const expected = renderDesignScale(scale, config);
  const path = resolve(config.root, config.table);

  let actual: string;
  try {
    actual = readFileSync(path, "utf-8");
  } catch {
    return createCheckResult(
      [createFailure("the generated design scale is missing", { file: config.table, detail: [`run \`${config.fixer}\``] })],
      "",
    );
  }

  if (canonicalizeModuleSource(actual) === canonicalizeModuleSource(expected)) {
    return createCheckResult([], `${config.table} matches the scale \`${config.stylesheet}\` compiles to`);
  }

  return createCheckResult(
    [
      createFailure("the committed design scale no longer matches the design system", {
        file: config.table,
        detail: [
          `\`${config.stylesheet}\` now compiles to a different scale — a \`tailwindcss\` release, a theme edit, or a hand edit to the generated file`,
          `run \`${config.fixer}\` and review the diff before committing it`,
        ],
      }),
    ],
    "",
  );
}

/** Writes the derived scale over the committed module. @public */
export async function writeDesignScale(config: DesignScaleCheckOptions): Promise<void> {
  writeFileSync(resolve(config.root, config.table), renderDesignScale(await deriveScale(config), config), "utf-8");
}

if (import.meta.main) {
  const root = resolve(dirname(convertFileUrlToPath(import.meta.url)), "../../../..");
  await writeDesignScale({
    root,
    stylesheet: "src/ui/assets/css/tailwind.css",
    table: "src/tooling/lint/data/design-scale.ts",
    fixer: "bun run gen:design-scale",
  });
  console.log("wrote src/tooling/lint/data/design-scale.ts");
}
