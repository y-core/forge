import { describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  rewriteBareRelativeImports,
  compileFences,
  type FenceDiagnostic,
  type FenceSource,
  isParseDiagnostic,
  findMissingRuntimeGlobal,
  readDiagnostics,
  findUnresolvedModule,
  findUnresolvedName,
} from "./fence-compile";

const fakeFences: FenceSource[] = [
  { file: "design/forms.md", line: 10, body: "import { Badge } from '@y-core/forge/ui/core';\n\n<Badge tone='default'>New</Badge>;" },
  { file: "README.md", line: 40, body: "<Card.Subtitle>t</Card.Subtitle>;\nuse(errors);" },
];

describe("readDiagnostics()", () => {
  it("maps a fence file's row onto the markdown line its body starts on", () => {
    const stdout = "f0.tsx(3,8): error TS2322: Type '\"default\"' is not assignable to type 'Tone'.\n";

    expect(readDiagnostics(stdout, fakeFences)).toEqual([
      { fence: 0, file: "design/forms.md", line: 12, code: 2322, message: "Type '\"default\"' is not assignable to type 'Tone'." },
    ]);
  });

  it("blames the fence the file index names, not the first one", () => {
    const stdout = "f1.tsx(2,1): error TS2304: Cannot find name 'use'.\n";

    expect(readDiagnostics(stdout, fakeFences)).toEqual([
      { fence: 1, file: "README.md", line: 41, code: 2304, message: "Cannot find name 'use'." },
    ]);
  });

  it("takes the last indented continuation line as the message, the most specific of the chain", () => {
    const stdout = [
      "f0.tsx(3,2): error TS2322: Type '{ children: string; tone: \"default\"; }' is not assignable to type 'BadgeProps'.",
      "  Types of property 'tone' are incompatible.",
      "    Type '\"default\"' is not assignable to type 'Tone | undefined'.",
      "",
    ].join("\n");

    expect(readDiagnostics(stdout, fakeFences)).toEqual([
      { fence: 0, file: "design/forms.md", line: 12, code: 2322, message: "Type '\"default\"' is not assignable to type 'Tone | undefined'." },
    ]);
  });

  it("drops a diagnostic raised in a file that is not a fence, continuation included", () => {
    const stdout = [
      "f0.tsx(1,10): error TS2305: Module '\"@y-core/forge/ui/core\"' has no exported member 'Badge'.",
      "../src/ui/core/badge.tsx(4,3): error TS2322: Type 'number' is not assignable to type 'string'.",
      "  The expected type comes from property 'tone'.",
      "",
    ].join("\n");

    expect(readDiagnostics(stdout, fakeFences)).toEqual([
      { fence: 0, file: "design/forms.md", line: 10, code: 2305, message: "Module '\"@y-core/forge/ui/core\"' has no exported member 'Badge'." },
    ]);
  });

  it("drops a semantic diagnostic past the fence body, which is the appended module marker or an ambient declaration", () => {
    const stdout = "f1.tsx(4,15): error TS2300: Duplicate identifier 'rows'.\n";

    expect(readDiagnostics(stdout, fakeFences)).toEqual([]);
  });

  it("blames a parse error past the fence body on the fence's last body line, as an unclosed brace raises at end of file", () => {
    const stdout = "f1.tsx(3,1): error TS1005: '}' expected.\n";

    expect(readDiagnostics(stdout, fakeFences)).toEqual([{ fence: 1, file: "README.md", line: 41, code: 1005, message: "'}' expected." }]);
  });

  it("collapses a diagnostic repeated at one line, as a compound's closing tag repeats its opening tag's", () => {
    const stdout = [
      "f1.tsx(1,7): error TS2339: Property 'Subtitle' does not exist on type 'CardComponent'.",
      "f1.tsx(1,24): error TS2339: Property 'Subtitle' does not exist on type 'CardComponent'.",
      "",
    ].join("\n");

    expect(readDiagnostics(stdout, fakeFences)).toEqual([
      { fence: 1, file: "README.md", line: 40, code: 2339, message: "Property 'Subtitle' does not exist on type 'CardComponent'." },
    ]);
  });

  it("reads nothing from output with no diagnostic head", () => {
    expect(readDiagnostics("", fakeFences)).toEqual([]);
  });
});

describe("isParseDiagnostic()", () => {
  const cases = [
    { code: 1005, expected: true },
    { code: 2657, expected: true },
    { code: 17002, expected: true },
    { code: 2322, expected: false },
    { code: 2304, expected: false },
    { code: 18004, expected: false },
  ];

  for (const { code, expected } of cases) {
    it(`calls TS${code} ${expected ? "a parse error" : "a semantic error"}`, () => {
      expect(isParseDiagnostic(code)).toBe(expected);
    });
  }
});

describe("unresolvedName()", () => {
  const diagnostic = (code: number, message: string): FenceDiagnostic => ({ fence: 0, file: "design/forms.md", line: 1, code, message });
  const cases = [
    { code: 2304, message: "Cannot find name 'errors'.", expected: "errors" },
    { code: 2552, message: "Cannot find name 'Badg'. Did you mean 'Badge'?", expected: "Badg" },
    {
      code: 18004,
      message: "No value exists in scope for the shorthand property 'label'. Either declare one or provide an initializer.",
      expected: "label",
    },
    { code: 2322, message: "Type '\"default\"' is not assignable to type 'Tone'.", expected: undefined },
  ];

  for (const { code, message, expected } of cases) {
    it(`reads ${expected === undefined ? "no name" : `'${expected}'`} from TS${code}`, () => {
      expect(findUnresolvedName(diagnostic(code, message))).toBe(expected);
    });
  }
});

describe("missingRuntimeGlobal() and unresolvedModule()", () => {
  const diagnostic = (code: number, message: string): FenceDiagnostic => ({ fence: 0, file: "README.md", line: 1, code, message });

  it("reads the global a missing-type-definitions diagnostic names", () => {
    expect(findMissingRuntimeGlobal(diagnostic(2868, "Cannot find name 'Bun'. Do you need to install type definitions for Bun?"))).toBe("Bun");
    expect(findMissingRuntimeGlobal(diagnostic(2304, "Cannot find name 'errors'."))).toBeUndefined();
  });

  it("reads the specifier a cannot-find-module diagnostic names", () => {
    expect(findUnresolvedModule(diagnostic(2307, "Cannot find module 'bun:test' or its corresponding type declarations."))).toBe("bun:test");
    expect(findUnresolvedModule(diagnostic(2305, "Module '\"x\"' has no exported member 'y'."))).toBeUndefined();
  });
});

describe("bareRelativeImports()", () => {
  it("prefixes every relative specifier an import, re-export or dynamic import names, on the same line", () => {
    const body = [
      'import { a } from "./a";',
      "import './side';",
      'export { b } from "../b";',
      'const c = await import("./c");',
      'import { d } from "#app/d";',
    ].join("\n");

    expect(rewriteBareRelativeImports(body)).toBe(
      [
        'import { a } from "app:./a";',
        "import 'app:./side';",
        'export { b } from "app:../b";',
        'const c = await import("app:./c");',
        'import { d } from "#app/d";',
      ].join("\n"),
    );
  });
});

describe("compileFences()", () => {
  const project = { tsconfig: fileURLToPath(new URL("../../../tests/fixtures/workers-consumer/tsconfig.json", import.meta.url)), paths: {} };

  it("reports a type error at the markdown line and removes its temp dir afterwards", () => {
    // A private TMPDIR, because parallel workers compile fences of their own in the shared one.
    const own = mkdtempSync(join(tmpdir(), "forge-fences-own-"));
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = own;
    try {
      const diagnostics = compileFences([{ file: "design/types.md", line: 7, body: "const count: number = 'one';" }], project);

      expect(diagnostics).toEqual({
        ok: true,
        data: [{ fence: 0, file: "design/types.md", line: 7, code: 2322, message: "Type 'string' is not assignable to type 'number'." }],
      });
      expect(readdirSync(own)).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
      rmSync(own, { recursive: true, force: true });
    }
  });

  it("declares a fence's ambient names, so app context compiles", () => {
    const fences = [{ file: "design/context.md", line: 3, body: "const count: number = rows.length;" }];

    expect(compileFences(fences, project)).toEqual({
      ok: true,
      data: [{ fence: 0, file: "design/context.md", line: 3, code: 2304, message: "Cannot find name 'rows'." }],
    });
    expect(compileFences(fences, project, new Map([[0, ["rows"]]]))).toEqual({ ok: true, data: [] });
  });

  it("checks a fence against the step tsconfig's ambient declarations, so a wrong ExecutionContext fails", () => {
    const body = "const ctx: ExecutionContext = { waitUntil: (pending: number) => {}, passThroughOnException: () => {} };";

    expect(compileFences([{ file: "design/worker.md", line: 4, body }], project)).toEqual({
      ok: true,
      data: [{ fence: 0, file: "design/worker.md", line: 4, code: 2322, message: "Type 'Promise<unknown>' is not assignable to type 'number'." }],
    });
  });

  it("passes a fence that uses ExecutionContext as workerd declares it", () => {
    const body = "const ctx: ExecutionContext = { waitUntil: () => {}, passThroughOnException: () => {} };";

    expect(compileFences([{ file: "design/worker.md", line: 4, body }], project)).toEqual({ ok: true, data: [] });
  });

  it("fails rather than dropping a diagnostic raised outside the fences", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-fence-module-"));
    try {
      writeFileSync(join(dir, "broken.ts"), "export const count: number = 'one';\n");
      const fences = [{ file: "design/import.md", line: 5, body: "import { count } from 'broken';\ncount;" }];
      const result = compileFences(fences, { ...project, paths: { broken: [join(dir, "broken.ts")] } });

      expect(result.ok).toBe(false);
      expect(result.ok ? "" : result.error).toStartWith("bun check reported a diagnostic outside the fences: ");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves an installed package from the step tsconfig's tree, so it keeps its real types and is never untyped", () => {
    const body = 'import * as v from "valibot";\nconst count: number = v.parse(v.string(), "one");';
    const result = compileFences([{ file: "README.md", line: 3, body }], project);

    expect(result.ok && result.data.map(({ line, code }) => ({ line, code }))).toEqual([{ line: 4, code: 2322 }]);
  });

  it("compiles repository source that imports a package a fence imports too, against the package's real types", () => {
    const body =
      'import type { KeyBinding } from "@codemirror/view";\nimport { viewportKeymap } from "@y-core/forge/render/markdown/editor/client/commands";\nconst bindings: readonly KeyBinding[] = [];\nvoid [bindings, viewportKeymap];';
    const result = compileFences([{ file: "README.md", line: 3, body }], {
      ...project,
      paths: { "@y-core/forge/*": [fileURLToPath(new URL("../../../src/*", import.meta.url))] },
    });

    expect(result).toEqual({ ok: true, data: [] });
  });

  it("points a `types` reference to a mapped specifier at its file, which a `types` lookup seeks under `node_modules`", () => {
    const body =
      '/// <reference types="@y-core/forge/testing/node" />\nimport { readFileSync } from "node:fs";\nconst text: string = readFileSync("a.txt", "utf-8");\nvoid text;';
    const node = fileURLToPath(new URL("../../../src/testing/node.d.ts", import.meta.url));

    expect(compileFences([{ file: "README.md", line: 3, body }], { ...project, paths: { "@y-core/forge/testing/node": [node] } })).toEqual({
      ok: true,
      data: [],
    });
  });

  it("declares each name a fence imports from an untyped module as a value and a type, so a type import compiles", () => {
    const body =
      'import type { Env as Generated } from "app:./env.schema";\nimport { load } from "app:./env.schema";\nconst env: Generated & { A: string } = load();\nvoid env;';

    expect(compileFences([{ file: "README.md", line: 3, body }], project, new Map(), ["app:./env.schema"])).toEqual({ ok: true, data: [] });
  });

  it("keeps a module a fence imports whole shorthand, so any member it reads still compiles", () => {
    const body = 'import * as schema from "app:./env.schema";\nvoid schema.anything;';

    expect(compileFences([{ file: "README.md", line: 3, body }], project, new Map(), ["app:./env.schema"])).toEqual({ ok: true, data: [] });
  });

  it("includes a mapped module a fence augments without importing it, since an augmentation resolves only a module in the program", () => {
    const body = 'declare module "@y-core/forge/config" {\n  interface DeclaredEnv {\n    A: string;\n  }\n}';
    const config = fileURLToPath(new URL("../../../src/config/mod.ts", import.meta.url));

    expect(compileFences([{ file: "README.md", line: 3, body }], { ...project, paths: { "@y-core/forge/config": [config] } })).toEqual({
      ok: true,
      data: [],
    });
  });

  it("fails when the step tsconfig cannot be read", () => {
    const absent = { tsconfig: join(tmpdir(), "forge-fences-absent", "tsconfig.json"), paths: {} };
    const result = compileFences([{ file: "design/types.md", line: 7, body: "const count: number = 'one';" }], absent);

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toStartWith("cannot read the step tsconfig ");
  });

  it("fails rather than reporting no diagnostic when the compiler exits non-zero without one", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-fence-empty-"));
    try {
      writeFileSync(join(dir, "tsconfig.json"), "{}");
      const result = compileFences([], { tsconfig: join(dir, "tsconfig.json"), paths: {} });

      expect(result.ok).toBe(false);
      expect(result.ok ? "" : result.error).toStartWith("bun check exited 1 with no diagnostic: ");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
