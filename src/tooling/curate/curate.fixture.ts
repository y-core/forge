import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { FeatureManifest } from "./types";

const TRACKED: Record<string, string> = {
  ".gitignore": "node_modules/\n*.log\n",
  "README.md": "# app\n<!-- feature:showcase:begin -->\n## Showcase\n<!-- feature:showcase:end -->\nStart here.\n",
  "config/app.toml": 'name = "app"\ncontact = true # feature:contact\n',
  "config/contact.toml": 'to = "team"\n',
  "package.json": [
    "{",
    '  "name": "app",',
    '  "scripts": {',
    '    "build": "tsc",',
    '    "contact:send": "bun run src/contact/form.ts",',
    '    "showcase:demo": "bun run src/showcase/demo.ts"',
    "  },",
    '  "private": true',
    "}",
    "",
  ].join("\n"),
  "src/app.ts": [
    'import { demo } from "./showcase/demo"; // feature:showcase',
    'import { contact } from "./contact/form"; // feature:contact',
    "export const app = 1;",
    "register(demo); /* feature:showcase */",
    "mountShared(demo, contact); // feature:showcase,contact",
    "",
  ].join("\n"),
  "src/contact/form.ts": "export const contact = 1;\n",
  "src/showcase/demo.ts": "export const demo = 1;\n",
  "src/showcase/nested/panel.ts": "export const panel = 1;\n",
  "gone.ts": "export const gone = 1;\n",
};

const UNTRACKED: Record<string, string> = {
  "notes.txt": "untracked, not ignored\n",
  "tests/showcase/demo.test.ts": "// untracked spec\n",
  "debug.log": "ignored\n",
  "node_modules/pkg/index.js": "module.exports = 1;\n",
};

/** Marker texts `FEATURE_MARKER` rejects, each with why: curate may refuse one as malformed or leave it as prose, never act on it as a marker. */
export const REJECTED_MARKER_BODIES: readonly (readonly [string, string])[] = [
  ["a space after the colon, which is prose", "feature: showcase"],
  ["an edge other than begin or end", "feature:showcase:middle"],
  ["a feature name no manifest can spell", "feature:Showcase"],
  ["two edges", "feature:showcase:begin:end"],
  ["no feature at all", "feature:"],
  ["prose after the marker", "feature:showcase extra"],
];

/** The manifest the fixture's markers are written against, as `CURATE_FIXTURE_MANIFEST` spells it. */
export const CURATE_FIXTURE_FEATURES: FeatureManifest = {
  features: {
    showcase: { directories: ["src/showcase/"], scripts: ["showcase:demo"], seams: ["src/app.ts", "README.md"] },
    contact: { directories: ["src/contact"], files: ["config/contact.toml"], scripts: ["contact:send"], seams: ["src/app.ts", "config/app.toml"] },
  },
};

/** `CURATE_FIXTURE_FEATURES` as a `config/features.config.ts` module, each feature's entry marked so a curation keeps exactly the remaining ones. */
export const CURATE_FIXTURE_MANIFEST = [
  "export const features = {",
  "  features: {",
  '    showcase: { directories: ["src/showcase/"], scripts: ["showcase:demo"], seams: ["src/app.ts", "README.md"] }, // feature:showcase',
  "    // feature:contact:begin",
  '    contact: { directories: ["src/contact"], files: ["config/contact.toml"], scripts: ["contact:send"], seams: ["src/app.ts", "config/app.toml"] },',
  "    // feature:contact:end",
  "  },",
  "};",
  "",
].join("\n");

function write(root: string, files: Record<string, string>): void {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents, "utf-8");
  }
}

let template: string | undefined;

/** The git working tree every `curateFixtureRepo` copies, built on first use and again once a caller has removed it. */
export function curateFixtureTemplate(): string {
  if (template !== undefined && existsSync(template)) return template;
  const root = mkdtempSync(join(tmpdir(), "forge-curate-template-"));
  write(root, TRACKED);
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["add", ...Object.keys(TRACKED)], { cwd: root });
  rmSync(join(root, "gone.ts"));
  template = root;
  return root;
}

/** A git working tree holding tracked, untracked and ignored files, plus one tracked file since deleted from disk; `manifest` adds an untracked `config/features.config.ts`. */
export function curateFixtureRepo(manifest?: string): string {
  const root = mkdtempSync(join(tmpdir(), "forge-curate-repo-"));
  cpSync(curateFixtureTemplate(), root, { recursive: true });
  write(root, manifest === undefined ? UNTRACKED : { ...UNTRACKED, "config/features.config.ts": manifest });
  return root;
}
