import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { collectFiles } from "../../../src/tooling/gate/checks/source-scan";
import { parseFrontmatter } from "../corpus/chunk";
import { CANON_ROOT } from "../paths";
import type { Tree } from "../types";

const FOOTNOTE = "\nGenerated — run `warden catalogue --write` after adding, removing or re-describing a document.\n";

const HEADER = `# Catalogue

Every document of the fleet canon, with the sentence its own frontmatter uses to describe it. A document
listed under Applications is in \`warden/canon/apps/\`, under Libraries in \`warden/canon/libs/\`, and under
Shared in \`warden/canon/shared/\`.
${FOOTNOTE}`;

const TREE_TITLES: Record<string, string> = { shared: "Shared — every repository, whatever its kind", libs: "Libraries", apps: "Applications" };

/** The committed catalogue, read off the canon on disk rather than out of an index. @public */
export function renderCanon(canonRoot = CANON_ROOT): string {
  const sections: string[] = [HEADER];
  for (const tree of ["apps", "libs", "shared"] as Tree[]) {
    const files = collectFiles(canonRoot, tree, (name) => name.endsWith(".md")).sort();
    if (files.length === 0) continue;
    sections.push(`\n## ${TREE_TITLES[tree] ?? tree}\n`);
    for (const entry of files) {
      const { title, description } = parseFrontmatter(readFileSync(resolve(canonRoot, entry), "utf-8"));
      sections.push(`- \`${entry.slice(tree.length + 1)}\` — ${title}: ${description}`);
    }
  }
  return `${sections.join("\n")}\n`;
}
