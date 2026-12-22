import { afterAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Command, CommandBase } from "../cli/types";
import { createAssetsCommands } from "./commands";
import { spriteCacheDir } from "./sprites";

function runnableCommands(root: CommandBase): CommandBase[] {
  const out: CommandBase[] = [];
  const walk = (cmd: CommandBase): void => {
    if (cmd.commands.length === 0) out.push(cmd);
    for (const child of cmd.commands) walk(child);
  };
  walk(root);
  return out;
}

describe("createAssetsCommands", () => {
  it("registers the eight asset subcommands", () => {
    const root = createAssetsCommands();
    const names = runnableCommands(root)
      .map((c) => c.name)
      .sort();
    expect(names).toEqual(["all", "css", "fonts", "icons", "js", "rasters", "sprites", "types"]);
  });

  it("groups by verb — `build` produces assets, `gen` produces a module describing them", () => {
    const root = createAssetsCommands();
    expect(root.commands.map((c) => c.name).sort()).toEqual(["build", "gen", "sprites"]);
    expect(root.commands.find((c) => c.name === "gen")?.commands.map((c) => c.name)).toEqual(["types"]);
  });

  it("makes a bare `assets build` mean `build all`, which is the union and so cannot do less", () => {
    const build = createAssetsCommands().commands.find((c) => c.name === "build") as Command | undefined;
    const all = build?.commands.find((c) => c.name === "all") as Command | undefined;
    expect(build?.run).toBeDefined();
    expect(build?.run).toBe(all?.run);
    expect(build?.flags).toBe(all?.flags);
  });

  it("gives every runnable subcommand the shared config flag", () => {
    const root = createAssetsCommands();
    for (const cmd of runnableCommands(root)) {
      expect(cmd.flags.config).toEqual({ type: "string", description: "Path to assets.config.ts" });
    }
  });

  it("gives every runnable subcommand the shared root flag", () => {
    const root = createAssetsCommands();
    for (const cmd of runnableCommands(root)) {
      expect(cmd.flags.root).toEqual({ type: "string", description: "Application root (default: derived from forge's install path)" });
    }
  });
});

describe("createAssetsCommands — a single stage after a hashed build", () => {
  const roots: string[] = [];

  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const CONFIG = `export const assetsConfig = {
  css: [{ tool: "tailwindcss", input: "src/main.css", output: "css/main.css" }],
  js: { bundles: [{ entry: "src/main.ts", outdir: "js", format: "esm" }] },
  sprites: { ui: { target: "sprites/ui.svg", sources: [{ path: "src/svg", files: ["check.svg"] }] } },
};\n`;

  function appRoot(published: readonly string[]): string {
    const root = mkdtempSync(join(tmpdir(), "forge-assets-stage-"));
    roots.push(root);
    mkdirSync(join(root, "config"));
    writeFileSync(join(root, "config", "assets.config.ts"), CONFIG, "utf-8");
    for (const file of published) {
      mkdirSync(dirname(join(root, "public/assets", file)), { recursive: true });
      writeFileSync(join(root, "public/assets", file), "built", "utf-8");
    }
    return root;
  }

  const stage = (...path: string[]): Command => {
    let command: CommandBase | undefined = createAssetsCommands();
    for (const name of path) command = command?.commands.find((child) => child.name === name);
    return command as Command;
  };

  const runStage = (path: readonly string[], root: string | undefined, minify?: boolean): Promise<unknown> =>
    Promise.resolve(stage(...path).run?.([], { config: undefined, root, minify, out: undefined } as never));

  for (const [path, hashed] of [
    [["build", "css"], "css/main.0123abcd.css"], // warden-allow forge-assets-test-logical-name — a stale hashed output the test plants for the stage to refuse
    [["build", "js"], "js/main-ABCD1234.js"],
    [["sprites"], "sprites/ui.0123abcd.svg"], // warden-allow forge-assets-test-logical-name — a stale hashed output the test plants for the stage to refuse
  ] as const) {
    it(`refuses \`${path.join(" ")}\`, naming the hashed file it would delete`, async () => {
      const root = appRoot([hashed]);

      await expect(runStage(path, root)).rejects.toThrow(`would delete ${join(root, "public/assets", hashed)}`);
      expect(existsSync(join(root, "public/assets", hashed))).toBe(true);
    });
  }

  it("reads a remote sprite from the cache under --root, not the working directory", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>';
    const sha256 = createHash("sha256").update(svg).digest("hex");
    const root = mkdtempSync(join(tmpdir(), "forge-assets-stage-"));
    roots.push(root);
    mkdirSync(join(root, "config"));
    const remote = { path: "https://sprites.invalid/", files: [{ key: "check", file: "check.svg", sha256 }] };
    writeFileSync(
      join(root, "config", "assets.config.ts"),
      `export const assetsConfig = { sprites: { ui: { target: "sprites/ui.svg", sources: [${JSON.stringify(remote)}] } } };\n`,
      "utf-8",
    );
    mkdirSync(join(root, spriteCacheDir), { recursive: true });
    writeFileSync(join(root, spriteCacheDir, `${sha256}.svg`), svg, "utf-8");

    await runStage(["sprites"], root);
    expect(readFileSync(join(root, "public/assets/sprites/ui.svg"), "utf-8")).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" style="display:none">\n' +
        '  <symbol id="icon-check" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></symbol>\n</svg>',
    );
  });

  async function underAppRootVariable<T>(value: string, body: () => Promise<T>): Promise<T> {
    const saved = process.env.FORGE_APP_ROOT;
    process.env.FORGE_APP_ROOT = value;
    try {
      return await body();
    } finally {
      if (saved === undefined) delete process.env.FORGE_APP_ROOT;
      else process.env.FORGE_APP_ROOT = saved;
    }
  }

  it("falls back to FORGE_APP_ROOT when no --root is stated", async () => {
    const root = appRoot(["css/main.0123abcd.css"]); // warden-allow forge-assets-test-logical-name — a stale hashed output the test plants for the stage to refuse
    await underAppRootVariable(
      root,
      () => expect(runStage(["build", "css"], undefined)).rejects.toThrow(`would delete ${join(root, "public/assets/css/main.0123abcd.css")}`), // warden-allow forge-assets-test-logical-name — a stale hashed output the test plants for the stage to refuse
    );
  });

  it("takes an empty FORGE_APP_ROOT as absent, deriving the root, which forge's own checkout cannot", async () => {
    await underAppRootVariable("", () => expect(runStage(["build", "css"], undefined)).rejects.toThrow("Cannot determine the application root"));
  });

  it("refuses `sprites --minify`, which would hash a sprite no module names", async () => {
    await expect(runStage(["sprites"], appRoot([]), true)).rejects.toThrow("`forge assets sprites --minify` would hash the sprite");
  });
});
