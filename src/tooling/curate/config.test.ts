import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CliError } from "../cli/errors";
import { defineFeatures, loadFeatures } from "./config";

const roots: string[] = [];

function project(source: string | null, path = "config/features.config.ts"): string {
  const root = mkdtempSync(join(tmpdir(), "forge-curate-config-"));
  roots.push(root);
  if (source !== null) {
    mkdirSync(join(root, "config"), { recursive: true });
    writeFileSync(join(root, path), source, "utf-8");
  }
  return root;
}

async function refusal(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a refusal");
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("defineFeatures()", () => {
  it("returns the manifest it is given", () => {
    const manifest = { features: { showcase: { directories: ["src/showcase/"], seams: [] } } };
    expect(defineFeatures(manifest)).toBe(manifest);
  });
});

describe("loadFeatures()", () => {
  it("loads the `features` export of `config/features.config.ts`", async () => {
    const root = project('export const features = { features: { showcase: { directories: ["src/showcase/"], seams: ["src/worker.ts"] } } };\n');
    expect(await loadFeatures({ root })).toEqual({ features: { showcase: { directories: ["src/showcase/"], seams: ["src/worker.ts"] } } });
  });

  it("loads the module an explicit path names", async () => {
    const root = project('export const features = { features: { demo: { directories: ["demo"], seams: [] } } };\n', "config/other.ts");
    expect(await loadFeatures({ root, path: "config/other.ts" })).toEqual({ features: { demo: { directories: ["demo"], seams: [] } } });
  });

  it("refuses a root with no manifest as invalid arguments, naming where it looked", async () => {
    const error = await refusal(loadFeatures({ root: project(null) }));
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).kind).toBe("invalid-args");
    expect(error.message).toBe(
      "No feature manifest at `config/features.config.ts` — forge curate needs one, exporting features = defineFeatures({...})",
    );
  });

  it("refuses an explicit path naming a module that does not exist", async () => {
    const error = await refusal(loadFeatures({ root: project(null), path: "config/missing.ts" }));
    expect(error.message).toContain("does not exist");
  });

  it("refuses a module that still exports its manifest as a default", async () => {
    const error = await refusal(loadFeatures({ root: project("export default { features: { demo: { directories: ['demo'], seams: [] } } };\n") }));
    expect(error.message).toContain("has no `features` export");
  });

  it("refuses an invalid manifest by the dot path of the field at fault", async () => {
    const error = await refusal(
      loadFeatures({ root: project('export const features = { features: { showcase: { directories: [], seams: ["/abs.ts"] } } };\n') }),
    );
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).kind).toBe("invalid-args");
    expect(error.message).toBe("config/features.config.ts: features.showcase.seams.0: must be root-relative with no `..` segment");
  });

  it("joins every issue, each by its dot path", async () => {
    const error = await refusal(
      loadFeatures({
        root: project(
          'export const features = { features: { Demo: { directories: [], seams: ["src/worker.ts"] }, contact: { directories: [], seams: [] } } };\n',
        ),
      }),
    );
    expect(error.message).toBe(
      "config/features.config.ts: features.Demo: must be lowercase letters, digits and `-`, starting with a letter; features.contact: a feature must name something to remove",
    );
  });
});
