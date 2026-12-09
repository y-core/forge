import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { createFailure } from "../finding";
import { gateFixtureRoot } from "./gate.fixture";
import { explainBoundaryViolation, checkSsrBoundary, listClientSubpaths } from "./ssr-boundary";
import type { ExportsMap, PackageImports } from "./types";

const CONFIG = { clientDirs: ["src/ui/client", "src/auth/client"], entryPoints: ["client.ts"] } as const;

const EXPORTS = {
  "./http": { import: "./src/http/mod.ts", types: "./src/http/mod.ts" },
  "./ui/client": { import: "./src/ui/client/mod.ts", types: "./src/ui/client/mod.ts" },
  "./ui/core/client": { import: "./src/ui/core/client.ts", types: "./src/ui/core/client.ts" },
};

const TSX_REASON = "a `.tsx` file renders on the server, so it may never import the browser runtime";

const walkRoots: string[] = [];

afterAll(() => {
  for (const root of walkRoots) rmSync(root, { recursive: true, force: true });
});

const RUNTIME_TREE = {
  "src/ui/client/signal.ts": "export const signal = 1;\n",
  "src/ui/client/dom.ts": "export const dom = 1;\n",
  "src/ui/client/mod.ts": 'export { signal } from "./signal";\n',
  "src/auth/client/debug.ts": "export const debug = 1;\n",
  "src/ui/core/client.ts": 'import { signal } from "../client/signal";\nexport const mount = signal;\n',
  "src/ui/core/noop.ts": "export const debug = 0;\n",
  "src/ui/core/debug.dev.ts": "export const debug = 2;\n",
  "src/ui/core/format.ts": "export const format = 1;\n",
  "src/ui/core/utils/cn.ts": "export const cn = 1;\n",
  "src/ui/contracts/state-attrs.ts": "export const createStateAttrs = 1;\n",
  "src/http/mod.ts": "export const html = 1;\n",
};

interface WalkOptions {
  imports?: PackageImports;
  paths?: Record<string, string[]>;
  exports?: ExportsMap;
}

function walkRuntimeTree(file: string, source: string, options: WalkOptions = {}) {
  const files: Record<string, string> = { ...RUNTIME_TREE, [file]: source };
  if (options.imports !== undefined) files["package.json"] = JSON.stringify({ imports: options.imports });
  if (options.paths !== undefined) files["tsconfig.json"] = JSON.stringify({ compilerOptions: { paths: options.paths } });
  const root = gateFixtureRoot(files, "forge-ssr-walk-");
  walkRoots.push(root);
  const published = options.exports === undefined ? {} : { packageName: "@y-core/forge", exports: options.exports };
  return checkSsrBoundary({ root, sources: ["src/ui"], clientDirs: [...CONFIG.clientDirs], entryPoints: [...CONFIG.entryPoints], ...published })
    .findings;
}

const crossed = (file: string, detail: string[]) => [createFailure("SSR boundary crossed", { file, detail })];

describe("explainBoundaryViolation", () => {
  it("clears a file inside the client directory, which owns the runtime", () => {
    expect(explainBoundaryViolation("src/ui/client/signal.ts", CONFIG)).toBe(null);
    expect(explainBoundaryViolation("src/ui/client/nested/deep.ts", CONFIG)).toBe(null);
  });

  it("clears a registration entry point, which exists to pull the runtime in", () => {
    expect(explainBoundaryViolation("src/ui/core/client.ts", CONFIG)).toBe(null);
    expect(explainBoundaryViolation("src/ui/chrome/client.ts", CONFIG)).toBe(null);
  });

  it("refuses a .tsx entry point too: rendering markup means running in the Worker", () => {
    expect(explainBoundaryViolation("src/ui/core/client.tsx", CONFIG)).toContain("renders on the server");
  });

  it("refuses an ordinary module outside the client directory", () => {
    expect(explainBoundaryViolation("src/ui/core/utils/cn.ts", CONFIG)).toContain("only `client.ts`");
  });

  it("does not mistake a sibling directory with the same prefix for the client one", () => {
    expect(explainBoundaryViolation("src/ui/client-helpers/thing.ts", CONFIG)).toContain("only `client.ts`");
  });
});

describe("checkSsrBoundary() — one file's direct imports", () => {
  it("reports a component importing the browser runtime, naming the file, reason and line", () => {
    expect(walkRuntimeTree("src/ui/core/button.tsx", '/** doc */\nimport { signal } from "../client/signal";\n')).toEqual(
      crossed("src/ui/core/button.tsx", [TSX_REASON, "line 2: `../client/signal`"]),
    );
  });

  it("passes a component that imports only contracts and siblings", () => {
    expect(
      walkRuntimeTree("src/ui/core/button.tsx", 'import { cn } from "./utils/cn";\nimport { createStateAttrs } from "../contracts/state-attrs";\n'),
    ).toEqual([]);
  });

  it("passes the registration entry point doing exactly what it exists to do", () => {
    expect(walkRuntimeTree("src/ui/core/client.ts", 'import { dom } from "../client/dom";\n')).toEqual([]);
  });

  it("passes a type-only import, which is erased before any bundle sees it", () => {
    expect(walkRuntimeTree("src/ui/core/button.tsx", 'import type { Signal } from "../client/signal";\n')).toEqual([]);
  });

  it("reports every crossing in one finding rather than one finding each", () => {
    expect(walkRuntimeTree("src/ui/core/button.tsx", 'import "../client/signal";\nimport "../client/dom";\n')).toEqual(
      crossed("src/ui/core/button.tsx", [TSX_REASON, "line 1: `../client/signal`", "line 2: `../client/dom`"]),
    );
  });

  it("ignores a third party's bare specifier, which names no client subpath of this package", () => {
    expect(walkRuntimeTree("src/ui/core/button.tsx", 'import { x } from "valibot";\nimport { y } from "@remix-run/headers";\n')).toEqual([]);
  });
});

describe("checkSsrBoundary() — a self-import by published subpath, told from a third party by the manifest", () => {
  const judge = (source: string) => walkRuntimeTree("src/ui/core/button.tsx", source, { exports: EXPORTS });

  it("reports a component reaching the browser runtime through an entry point the package publishes", () => {
    expect(judge('import { mount } from "@y-core/forge/ui/core/client";\n')).toEqual(
      crossed("src/ui/core/button.tsx", [
        TSX_REASON,
        "line 1: `@y-core/forge/ui/core/client` loads the browser runtime through `src/ui/core/client.ts` → `src/ui/client/signal.ts`",
      ]),
    );
  });

  it("reports a subpath whose target is inside a client directory as readily as an entry point's", () => {
    expect(judge('import { signal } from "@y-core/forge/ui/client";\n')).toEqual(
      crossed("src/ui/core/button.tsx", [TSX_REASON, "line 1: `@y-core/forge/ui/client`"]),
    );
  });

  it("passes the same self-import when no manifest is supplied, which is what keeps the rule opt-in", () => {
    expect(walkRuntimeTree("src/ui/core/button.tsx", 'import { signal } from "@y-core/forge/ui/client";\n')).toEqual([]);
  });

  it("still passes a third party's bare specifier, which no published subpath names", () => {
    expect(judge('import { x } from "valibot";\n')).toEqual([]);
  });

  it("still passes a published subpath that stays on the server", () => {
    expect(judge('import { html } from "@y-core/forge/http";\n')).toEqual([]);
  });

  it("still passes a type-only self-import, which is erased before any bundle sees it", () => {
    expect(judge('import type { Signal } from "@y-core/forge/ui/client";\n')).toEqual([]);
  });
});

describe("checkSsrBoundary() — a `#` specifier through the `imports` map", () => {
  const judge = (source: string, imports?: PackageImports) =>
    walkRuntimeTree("src/ui/core/button.tsx", source, imports === undefined ? {} : { imports });

  it("reports a component reaching a client-owned target through a `#` specifier", () => {
    expect(judge('import { signal } from "#client/signal";\n', { "#client/*": "./src/ui/client/*.ts" })).toEqual(
      crossed("src/ui/core/button.tsx", [TSX_REASON, "line 1: `#client/signal`"]),
    );
  });

  it("reports a `#` specifier whose client-owned target sits only under `forge-dev`", () => {
    const imports = { "#relax/debug": { "forge-dev": "./src/auth/client/debug.ts", default: "./src/ui/core/noop.ts" } };

    expect(judge('import { debug } from "#relax/debug";\n', imports)).toEqual(
      crossed("src/ui/core/button.tsx", [TSX_REASON, "line 1: `#relax/debug`"]),
    );
  });

  it("passes a `#` specifier whose every target stays on the server", () => {
    const imports = { "#relax/debug": { "forge-dev": "./src/ui/core/debug.dev.ts", default: "./src/ui/core/noop.ts" } };

    expect(judge('import { debug } from "#relax/debug";\n', imports)).toEqual([]);
  });

  it("passes a `#` specifier the map does not name, and one judged with no map at all", () => {
    expect([
      judge('import { signal } from "#other/signal";\n', { "#client/*": "./src/ui/client/*.ts" }),
      judge('import { signal } from "#client/signal";\n'),
    ]).toEqual([[], []]);
  });

  it("passes a type-only `#` import of a client-owned target", () => {
    expect(judge('import type { Signal } from "#client/signal";\n', { "#client/*": "./src/ui/client/*.ts" })).toEqual([]);
  });
});

describe("listClientSubpaths", () => {
  it("collects a subpath inside a client directory and one whose target is a registration entry point", () => {
    const found = listClientSubpaths({ ...CONFIG, packageName: "@y-core/forge", exports: EXPORTS });

    expect(found.get("@y-core/forge/ui/client")).toBe("src/ui/client/mod.ts");
    expect(found.get("@y-core/forge/ui/core/client")).toBe("src/ui/core/client.ts");
    expect(found.has("@y-core/forge/http")).toBe(false);
  });

  it("collects nothing when the manifest was not supplied, which is what keeps the rule opt-in", () => {
    expect(listClientSubpaths(CONFIG).size).toBe(0);
  });
});

describe("checkSsrBoundary() — the walk and its vacuity refusal", () => {
  const roots: string[] = [];

  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const fixtureRoot = (files: Record<string, string>): string => {
    const root = gateFixtureRoot(files, "forge-ssr-boundary-");
    roots.push(root);
    return root;
  };

  const config = (root: string) => ({ root, sources: ["src/ui"], clientDirs: ["src/ui/client"], entryPoints: ["client.ts"] });

  it("passes a tree whose imports respect the boundary, and counts what it walked", () => {
    const result = checkSsrBoundary(
      config(fixtureRoot({ "src/ui/core/button.ts": "export const b = 1;\n", "src/ui/client/README.md": "# client\n" })),
    );

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.summary).toBe("1 files respect the src/ui/client boundary");
  });

  it("fails a `package.json` that does not parse, whose `imports` map could route a file to the browser runtime unseen", () => {
    const root = fixtureRoot({
      "package.json": "{ imports: ",
      "src/ui/core/button.ts": "export const b = 1;\n",
      "src/ui/client/README.md": "# client\n",
    });

    expect(checkSsrBoundary(config(root)).findings.map((finding) => [finding.file, finding.detail])).toEqual([
      ["package.json", ["an `imports` entry the gate cannot read may reach the browser runtime unseen"]],
    ]);
  });

  it("fails an empty `clientDirs`, since a boundary around no browser tree holds nothing", () => {
    const root = fixtureRoot({ "src/ui/core/button.ts": "export const b = 1;\n" });

    expect(checkSsrBoundary({ ...config(root), clientDirs: [] }).findings.map((finding) => finding.message)).toEqual([
      "`clientDirs` names no path",
    ]);
  });

  it("fails a `clientDirs` entry that is misspelled or names nothing under the root", () => {
    const root = fixtureRoot({ "src/ui/core/button.ts": "export const b = 1;\n", "src/ui/client/a.ts": "export const a = 1;\n" });
    const messages = (clientDirs: string[]) => checkSsrBoundary({ ...config(root), clientDirs }).findings.map((finding) => finding.message);

    expect(messages(["src/ui/clinet"])).toEqual(["clientDirs `src/ui/clinet` names no directory or source file under the root"]);
    expect(messages(["./src/ui/client"])).toEqual(["clientDirs `./src/ui/client` is not spelled as the walk reports it"]);
  });

  it("refuses a walk that matched no source, rather than reporting a green gate over nothing", () => {
    const result = checkSsrBoundary(config(fixtureRoot({ "README.md": "# forge\n" })));

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      createFailure("`src/ui` matched no source — refusing to report a green ssr-boundary gate that scanned nothing"),
    ]);
    expect(result.summary).toBe("");
  });

  it("fails on a `sources` entry naming no directory, even beside one that finds files", () => {
    const root = fixtureRoot({ "src/ui/core/button.ts": "export const b = 1;\n" });
    const result = checkSsrBoundary({ ...config(root), sources: ["src/ui", "src/auth"] });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["`sources` entry `src/auth` names no directory under the root"]);
  });

  it("reports a server file that imports the browser runtime, from a subdirectory the walk must descend into", () => {
    const root = fixtureRoot({
      "src/ui/client/signal.ts": "export const signal = 1;\n",
      "src/ui/server/deep/nested/panel.ts": 'import { signal } from "../../../client/signal";\nexport const panel = signal;\n',
    });

    const result = checkSsrBoundary(config(root));

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.file)).toEqual(["src/ui/server/deep/nested/panel.ts"]);
    expect(result.findings[0]?.detail?.at(-1)).toBe("line 1: `../../../client/signal`");
  });

  it("does not scan a spec or a `*.fixture.ts`, neither of which the tarball carries", () => {
    const root = fixtureRoot({
      "src/ui/client/signal.ts": "export const signal = 1;\n",
      "src/ui/server/panel.test.ts": 'import { signal } from "../client/signal";\nexport const a = signal;\n',
      "src/ui/server/panel.fixture.ts": 'import { signal } from "../client/signal";\nexport const b = signal;\n',
    });

    const result = checkSsrBoundary(config(root));

    expect(result.ok).toBe(true);
    expect(result.summary).toBe("1 files respect the src/ui/client boundary");
  });

  it("reads the root's manifest, so a server file reaching the runtime through a `#` specifier is reported", () => {
    const root = fixtureRoot({
      "package.json": JSON.stringify({ imports: { "#client/*": "./src/ui/client/*.ts" } }),
      "src/ui/client/signal.ts": "export const signal = 1;\n",
      "src/ui/server/panel.ts": 'import { signal } from "#client/signal";\nexport const panel = signal;\n',
    });

    const result = checkSsrBoundary(config(root));

    expect(result.findings.map((finding) => [finding.file, finding.detail?.at(-1)])).toEqual([
      ["src/ui/server/panel.ts", "line 1: `#client/signal`"],
    ]);
  });

  it("reports a server component importing a registration entry point, which loads the browser runtime one hop further", () => {
    const root = fixtureRoot({
      "src/ui/client/htmx.ts": "export const htmx = 1;\n",
      "src/ui/core/client.ts": 'import "../client/htmx";\nexport const registered = true;\n',
      "src/ui/server/panel.tsx": 'import { registered } from "../core/client";\nexport const panel = registered;\n',
    });

    expect(checkSsrBoundary(config(root)).findings).toEqual([
      createFailure("SSR boundary crossed", {
        file: "src/ui/server/panel.tsx",
        detail: [
          "a `.tsx` file renders on the server, so it may never import the browser runtime",
          "line 1: `../core/client` loads the browser runtime through `src/ui/core/client.ts` → `src/ui/client/htmx.ts`",
        ],
      }),
    ]);
  });

  it("follows the chain through a module outside `sources`, which still carries the runtime into its importer", () => {
    const root = fixtureRoot({
      "src/ui/client/dom.ts": "export const dom = 1;\n",
      "src/lib/client.ts": 'export { dom } from "../ui/client/dom";\n',
      "src/lib/relay.ts": 'export { dom } from "./client";\n',
      "src/ui/server/panel.ts": 'import { dom } from "../../lib/relay";\nexport const panel = dom;\n',
    });

    expect(checkSsrBoundary(config(root)).findings.map((finding) => [finding.file, finding.detail?.at(-1)])).toEqual([
      [
        "src/ui/server/panel.ts",
        "line 1: `../../lib/relay` loads the browser runtime through `src/lib/relay.ts` → `src/lib/client.ts` → `src/ui/client/dom.ts`",
      ],
    ]);
  });

  it("passes a server file importing a `client.ts` that never reaches the browser runtime, such as a database client", () => {
    const root = fixtureRoot({
      "src/ui/client/dom.ts": "export const dom = 1;\n",
      "src/storage/db/client.ts": "export const db = 1;\n",
      "src/ui/server/panel.tsx": 'import { db } from "../../storage/db/client";\nexport const panel = db;\n',
    });

    expect(checkSsrBoundary(config(root)).findings).toEqual([]);
  });

  it("honors a `!` exclusion, so a whole-tree walk can leave the build-time tree out", () => {
    const root = fixtureRoot({
      "src/ui/client/dom.ts": "export const dom = 1;\n",
      "src/ui/server/panel.ts": "export const panel = 1;\n",
      "src/tooling/probe.ts": 'import { dom } from "../ui/client/dom";\nexport const probe = dom;\n',
    });

    const result = checkSsrBoundary({ ...config(root), sources: ["src", "!src/tooling"] });

    expect([result.ok, result.summary]).toEqual([true, "2 files respect the src/ui/client boundary"]);
  });

  it("passes the same nested file when the crossing import is type-only, which is erased at emit", () => {
    const root = fixtureRoot({
      "src/ui/client/signal.ts": "export type Signal = number;\n",
      "src/ui/server/deep/nested/panel.ts": 'import type { Signal } from "../../../client/signal";\nexport const panel = (s: Signal) => s;\n',
    });

    expect(checkSsrBoundary(config(root)).findings).toEqual([]);
  });
});

describe("checkSsrBoundary() — a tsconfig `paths` alias", () => {
  const roots: string[] = [];

  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const fixtureRoot = (files: Record<string, string>): string => {
    const root = gateFixtureRoot(files, "forge-ssr-alias-");
    roots.push(root);
    return root;
  };

  const paths = { "@client/*": ["./src/ui/client/*"], "@core/*": ["./src/ui/core/*"] };
  const judge = (file: string, source: string) => walkRuntimeTree(file, source, { paths });

  it("reports a component reaching the browser runtime through an alias exactly as through its relative form", () => {
    expect([
      judge("src/ui/core/button.tsx", 'import { signal } from "@client/signal";\n'),
      judge("src/ui/core/button.tsx", 'import { signal } from "../client/signal";\n'),
    ]).toEqual([
      crossed("src/ui/core/button.tsx", [TSX_REASON, "line 1: `@client/signal`"]),
      crossed("src/ui/core/button.tsx", [TSX_REASON, "line 1: `../client/signal`"]),
    ]);
  });

  it("reports a component reaching the browser runtime through a `.js`-suffixed alias exactly as through its relative form", () => {
    expect([
      judge("src/ui/core/button.tsx", 'import { signal } from "@client/signal.js";\n'),
      judge("src/ui/core/button.tsx", 'import { signal } from "../client/signal.js";\n'),
    ]).toEqual([
      crossed("src/ui/core/button.tsx", [TSX_REASON, "line 1: `@client/signal.js`"]),
      crossed("src/ui/core/button.tsx", [TSX_REASON, "line 1: `../client/signal.js`"]),
    ]);
  });

  it("reports a non-entry `.ts` module reaching the browser runtime through an alias, with the entry-point reason", () => {
    expect(judge("src/ui/core/util.ts", 'import { signal } from "@client/signal";\n')).toEqual(
      crossed("src/ui/core/util.ts", [
        "only `client.ts` may import the browser runtime from outside `src/ui/client` / `src/auth/client`",
        "line 1: `@client/signal`",
      ]),
    );
  });

  const passes: { name: string; file: string; source: string }[] = [
    {
      name: "the registration entry point importing through the alias",
      file: "src/ui/core/client.ts",
      source: 'import { signal } from "@client/signal";\n',
    },
    {
      name: "a file inside the client directory importing through the alias",
      file: "src/ui/client/dom.ts",
      source: 'import { signal } from "@client/signal";\n',
    },
    { name: "a type-only import through the alias", file: "src/ui/core/button.tsx", source: 'import type { Signal } from "@client/signal";\n' },
    { name: "an alias to a server module", file: "src/ui/core/button.tsx", source: 'import { format } from "@core/format";\n' },
    { name: "an alias whose client target does not exist", file: "src/ui/core/button.tsx", source: 'import { gone } from "@client/missing";\n' },
  ];

  for (const { name, file, source } of passes) {
    it(`passes ${name}`, () => {
      expect(judge(file, source)).toEqual([]);
    });
  }

  const config = (dir: string) => ({ root: dir, sources: ["src/ui"], clientDirs: ["src/ui/client"], entryPoints: ["client.ts"] });

  it("reads the root's tsconfig.json, so checkSsrBoundary reports a component importing through its alias", () => {
    const result = checkSsrBoundary(
      config(
        fixtureRoot({
          "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@client/*": ["./src/ui/client/*"] } } }),
          "src/ui/client/signal.ts": "export const signal = 1;\n",
          "src/ui/core/button.tsx": 'import { signal } from "@client/signal";\nexport const b = signal;\n',
        }),
      ),
    );

    expect([result.ok, result.findings.map((finding) => [finding.file, finding.detail?.at(-1)])]).toEqual([
      false,
      [["src/ui/core/button.tsx", "line 1: `@client/signal`"]],
    ]);
  });

  it("fails checkSsrBoundary on a tsconfig.json that does not parse, since an alias it hides cannot be judged", () => {
    const result = checkSsrBoundary(
      config(
        fixtureRoot({
          "tsconfig.json": '{ "compilerOptions": ',
          "src/ui/core/button.tsx": "export const b = 1;\n",
          "src/ui/client/README.md": "# client\n",
        }),
      ),
    );
    const prefix = "`tsconfig.json` does not parse as JSONC";

    expect([result.ok, result.findings.map((finding) => [finding.file, finding.message.slice(0, prefix.length), finding.detail])]).toEqual([
      false,
      [["tsconfig.json", prefix, ["an alias the gate cannot read may reach the browser runtime unseen"]]],
    ]);
  });
});
