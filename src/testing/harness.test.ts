import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { serveWorker } from "./harness";

describe("serveWorker refusing FORGE_HARNESS_GENERATION", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "forge-harness-generation-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function config(name: string, extra: Record<string, unknown>): string {
    const path = join(root, `${name}.jsonc`);
    writeFileSync(path, JSON.stringify({ name, main: "missing.js", compatibility_date: "2026-01-01", ...extra }));
    return path;
  }

  const MISSING = "/nonexistent/wrangler.jsonc";

  it("refuses it in vars before reading any config", async () => {
    await expect(serveWorker({ config: MISSING, vars: { MODE: "test", FORGE_HARNESS_GENERATION: "1" } })).rejects.toThrow(
      new Error("serveWorker: `vars` sets `FORGE_HARNESS_GENERATION`, a var the harness reserves for itself"),
    );
  });

  it("refuses it in a companion's vars before reading any config", async () => {
    await expect(
      serveWorker({ config: MISSING, with: [{ config: "/nonexistent/notes.jsonc", vars: { FORGE_HARNESS_GENERATION: "1" } }] }),
    ).rejects.toThrow(
      new Error(
        "serveWorker: companion `/nonexistent/notes.jsonc`'s `vars` sets `FORGE_HARNESS_GENERATION`, a var the harness reserves for itself",
      ),
    );
  });

  it("refuses it in the primary config's top-level vars", async () => {
    const primary = config("app", { vars: { FORGE_HARNESS_GENERATION: "1" } });

    await expect(serveWorker({ config: primary })).rejects.toThrow(
      new Error(`serveWorker: \`${primary}\`'s \`vars\` sets \`FORGE_HARNESS_GENERATION\`, a var the harness reserves for itself`),
    );
  });

  it("refuses it in the served env.test block's vars of a companion's config", async () => {
    const primary = config("app", {});
    const companion = config("notes", { vars: { MODE: "top" }, env: { test: { vars: { FORGE_HARNESS_GENERATION: "1" } } } });

    await expect(serveWorker({ config: primary, with: [{ config: companion }] })).rejects.toThrow(
      new Error(`serveWorker: \`${companion}\`'s \`env.test.vars\` sets \`FORGE_HARNESS_GENERATION\`, a var the harness reserves for itself`),
    );
  });

  it("refuses it in a Worker's secrets", async () => {
    const primary = config("app", {});

    await expect(serveWorker({ config: primary, secrets: { FORGE_HARNESS_GENERATION: "1" } })).rejects.toThrow(
      new Error(`serveWorker: a secret of \`${primary}\` sets \`FORGE_HARNESS_GENERATION\`, a var the harness reserves for itself`),
    );
  });
});
