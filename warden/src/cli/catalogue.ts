import { writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";

import { addCommand, createCommand } from "../../../src/tooling/cli/command";
import { CliError } from "../../../src/tooling/cli/errors";
import type { CommandBase } from "../../../src/tooling/cli/types";
import { renderCanon } from "../catalogue/render";
import { resolveRepoRoot } from "../paths";
import { ROOT_FLAG } from "./flags";

/** Builds the `warden catalogue` command. @public */
export function createCatalogueCommand(parent: CommandBase): void {
  addCommand(
    parent,
    createCommand({
      name: "catalogue",
      description: "Print the canon catalogue, or write it to <root>/warden/CATALOGUE.md",
      flags: { root: ROOT_FLAG, write: { type: "boolean", description: "Write the file rather than printing it" } },
      run: (_args, flags) => {
        const root = resolveRepoRoot(flags.root);
        const rendered = renderCanon();
        if (flags.write !== true) {
          process.stdout.write(rendered);
          return;
        }
        const file = resolve(root, "warden/CATALOGUE.md");
        // The repository named by --root, never the installed package: resolving against the
        // library's own root writes a consumer's catalogue into their `node_modules`.
        if (file.split(sep).includes("node_modules")) {
          throw new CliError("invalid-args", `refusing to write inside a dependency — ${file} is under node_modules`);
        }
        writeFileSync(file, rendered, "utf-8");
        console.log(`wrote ${file}`);
      },
    }),
  );
}
