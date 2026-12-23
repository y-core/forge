import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CliError } from "../../cli/errors";
import { syncBindings } from "../account/engine";
import { kvHandler } from "../account/handlers/kv";
import type { WranglerConfig } from "../types";
import { loadWranglerConfig } from "./parse";
import { commitWranglerConfigWrite, prepareWranglerConfigWrite, writeWranglerConfig } from "./write";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const AUTH = { apiToken: "tok", accountId: "acc" };

function project(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), "forge-write-"));
  roots.push(dir);
  const path = join(dir, "wrangler.jsonc");
  writeFileSync(path, source, "utf-8");
  return path;
}

const kvFetch: typeof globalThis.fetch = async (_url, init) => {
  if ((init?.method ?? "GET").toUpperCase() === "POST") {
    return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: { id: "ns-created", title: "MY_SITE_MAIN_KV" } }));
  }
  return new Response(
    JSON.stringify({ success: true, errors: [], messages: [], result: [], result_info: { page: 1, per_page: 100, count: 0, total_count: 0 } }),
  );
};

const COMMENTED_WITH_URLS_AND_A_BARE_KV_ENTRY = `{
  "name": "my-site",
  // Production deploys this binding. dev uses the workers config.
  // See https://developers.cloudflare.com/kv/ for the semantics.
  "vars": {
    "BASE_URL": "https://www.example.test" // the canonical origin
  },
  /* The namespace id is filled in by \`forge cf sync --commit\`. */
  "kv_namespaces": [
    {
      "binding": "MAIN_KV"
    }
  ]
}
`;

const EXPECTED = `{
  "name": "my-site",
  // Production deploys this binding. dev uses the workers config.
  // See https://developers.cloudflare.com/kv/ for the semantics.
  "vars": {
    "BASE_URL": "https://www.example.test" // the canonical origin
  },
  /* The namespace id is filled in by \`forge cf sync --commit\`. */
  "kv_namespaces": [
    {
      "binding": "MAIN_KV",
      "id": "ns-created"
    }
  ]
}
`;

describe("write-back round trip, which must leave every byte it did not resolve as it was", () => {
  it("inserts the resolved id and leaves every other byte identical", async () => {
    const path = project(COMMENTED_WITH_URLS_AND_A_BARE_KV_ENTRY);
    const loaded = loadWranglerConfig(path);

    const out = await syncBindings(loaded.config, { auth: AUTH }, [kvHandler], kvFetch);
    expect(out.results[0]?.action).toBe("created");
    expect(out.configChanged).toBe(true);

    const write = writeWranglerConfig(loaded, out.updatedConfig);
    expect(write.ok).toBe(true);

    expect(readFileSync(path, "utf-8")).toBe(EXPECTED);
  });

  it("leaves the file untouched when nothing changed", () => {
    const path = project(COMMENTED_WITH_URLS_AND_A_BARE_KV_ENTRY);
    const loaded = loadWranglerConfig(path);
    const write = writeWranglerConfig(loaded, loaded.config);

    expect(write.ok).toBe(true);
    if (!write.ok) return;
    expect(write.data.written).toBe(false);
    expect(readFileSync(path, "utf-8")).toBe(COMMENTED_WITH_URLS_AND_A_BARE_KV_ENTRY);
  });

  it("leaves no temp file behind", async () => {
    const path = project(COMMENTED_WITH_URLS_AND_A_BARE_KV_ENTRY);
    const loaded = loadWranglerConfig(path);
    const out = await syncBindings(loaded.config, { auth: AUTH }, [kvHandler], kvFetch);
    writeWranglerConfig(loaded, out.updatedConfig);

    const stray = readdirSync(join(path, "..")).filter((f) => f.includes("tmp"));
    expect(stray).toEqual([]);
  });

  it("surfaces the staging failure itself when the temp file could not be created", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-write-"));
    roots.push(dir);
    const path = join(dir, "absent", "wrangler.jsonc");
    const source = `{\n  "name": "w",\n  "kv_namespaces": [\n    {\n      "binding": "A"\n    }\n  ]\n}\n`;
    const loaded = { path, source, config: { name: "w", kv_namespaces: [{ binding: "A" }] } };

    let thrown: unknown;
    try {
      writeWranglerConfig(loaded, { name: "w", kv_namespaces: [{ binding: "A", id: "x" }] });
    } catch (e) {
      thrown = e;
    }

    const { code, syscall } = thrown as { code?: string; syscall?: string };
    expect({ code, syscall }).toEqual({ code: "ENOENT", syscall: "open" });
  });

  it("reports how many values it spliced", async () => {
    const path = project(COMMENTED_WITH_URLS_AND_A_BARE_KV_ENTRY);
    const loaded = loadWranglerConfig(path);
    const out = await syncBindings(loaded.config, { auth: AUTH }, [kvHandler], kvFetch);
    const write = writeWranglerConfig(loaded, out.updatedConfig);
    if (!write.ok) throw write.error;
    expect(write.data.edits).toBe(1);
    expect(write.data.written).toBe(true);
  });
});

describe("write-back refusals", () => {
  const commented: WranglerConfig = { name: "w", kv_namespaces: [{ binding: "A" }] };

  function loadedFrom(source: string) {
    return loadWranglerConfig(project(source));
  }

  it("refuses an inexpressible change and names the path", () => {
    const loaded = loadedFrom(`{\n  // a comment\n  "name": "w"\n}\n`);
    const write = writeWranglerConfig(loaded, { ...loaded.config, kv_namespaces: [{ binding: "A" }] });

    expect(write.ok).toBe(false);
    if (write.ok) return;
    expect(write.error.message).toMatch(/Refusing to write/);
    expect(write.error.message).toMatch(/kv_namespaces \(added array value\)/);
  });

  it("counts the comments at risk in the refusal", () => {
    const loaded = loadedFrom(`{\n  // one\n  // two\n  "name": "w"\n}\n`);
    const write = writeWranglerConfig(loaded, { ...loaded.config, extra: [{ nested: 1 }] });
    if (write.ok) throw new Error("expected refusal");
    expect(write.error.message).toMatch(/2 comments in that file would be lost/);
    expect(write.error.message).toMatch(/--commit --force/);
  });

  it("does not write the file when it refuses", () => {
    const source = `{\n  // keep\n  "name": "w"\n}\n`;
    const path = project(source);
    const loaded = loadWranglerConfig(path);
    writeWranglerConfig(loaded, { ...loaded.config, kv_namespaces: [{ binding: "A" }] });
    expect(readFileSync(path, "utf-8")).toBe(source);
  });

  it("--force rewrites as plain JSON and reports what it destroyed", () => {
    const path = project(`{\n  // this note is about to die\n  "name": "w"\n}\n`);
    const loaded = loadWranglerConfig(path);
    const write = writeWranglerConfig(loaded, { ...loaded.config, kv_namespaces: [{ binding: "A" }] }, { force: true });

    if (!write.ok) throw write.error;
    expect(write.data.written).toBe(true);
    expect(write.data.lost?.comments).toBe(1);
    expect(write.data.lost?.unsupported).toEqual(["kv_namespaces (added array value)"]);

    const after = readFileSync(path, "utf-8");
    expect(after).not.toMatch(/this note is about to die/);
    expect(JSON.parse(after)).toEqual({ name: "w", kv_namespaces: [{ binding: "A" }] });
  });

  it("treats a removed key as inexpressible rather than dropping it", () => {
    const loaded = loadedFrom(`{\n  "name": "w",\n  "gone": 1\n}\n`);
    const { gone: _gone, ...without } = loaded.config as Record<string, unknown>;
    const write = writeWranglerConfig(loaded, without as unknown as WranglerConfig);
    if (write.ok) throw new Error("expected refusal");
    expect(write.error.message).toMatch(/gone \(key removed\)/);
  });

  for (const force of [false, true]) {
    it(`refuses a splice whose reparse differs from the update, and leaves the file unchanged (force: ${force})`, () => {
      const source = `{\n  "name": "w",\n  "stray": 1,\n  "kv_namespaces": [\n    {\n      "binding": "A"\n    }\n  ]\n}\n`;
      const parsed = loadedFrom(source);
      const loaded = { ...parsed, config: { name: "w", kv_namespaces: [{ binding: "A" }] } };
      const updated: WranglerConfig = { name: "w", kv_namespaces: [{ binding: "A", id: "x" }] };

      const write = writeWranglerConfig(loaded, updated, { force });

      if (write.ok) throw new Error("expected refusal");
      expect(write.error).toBeInstanceOf(CliError);
      expect(write.error.message).toContain("did not reproduce the expected result");
      expect(readFileSync(loaded.path, "utf-8")).toBe(source);
    });
  }

  it("refuses a splice whose result no longer decodes, and leaves the file unchanged", () => {
    const source = `{\n  "name": "w",\n  "stray": "\\q",\n  "kv_namespaces": [\n    {\n      "binding": "A"\n    }\n  ]\n}\n`;
    const path = project(source);
    const loaded = { path, source, config: { name: "w", kv_namespaces: [{ binding: "A" }] } };
    const updated: WranglerConfig = { name: "w", kv_namespaces: [{ binding: "A", id: "x" }] };

    const write = writeWranglerConfig(loaded, updated);

    if (write.ok) throw new Error("expected refusal");
    expect(write.error.message).toContain("did not reproduce the expected result (the result no longer parses — ");
    expect(write.error.message).toContain("malformed wrangler config at <edited config>: invalid JSON — ");
    expect(readFileSync(path, "utf-8")).toBe(source);
  });

  it("refuses a config whose bare token is no JSON value before splicing, and leaves the file unchanged", () => {
    const source = `{\n  "name": "w",\n  "stray": tru,\n  "kv_namespaces": [\n    {\n      "binding": "A"\n    }\n  ]\n}\n`;
    const path = project(source);
    const loaded = { path, source, config: { name: "w", kv_namespaces: [{ binding: "A" }] } };

    const write = writeWranglerConfig(loaded, { name: "w", kv_namespaces: [{ binding: "A", id: "x" }] });

    if (write.ok) throw new Error("expected refusal");
    expect(write.error.message).toContain('could not parse the config for editing: unexpected token "tru"');
    expect(readFileSync(path, "utf-8")).toBe(source);
  });

  it("still splices when the file carries no comments at all", () => {
    const path = project(`{\n  "name": "w",\n  "kv_namespaces": [\n    {\n      "binding": "A"\n    }\n  ]\n}\n`);
    const loaded = loadWranglerConfig(path);
    const updated = JSON.parse(JSON.stringify(loaded.config)) as typeof commented;
    updated.kv_namespaces![0]!.id = "x";
    const write = writeWranglerConfig(loaded, updated);
    if (!write.ok) throw write.error;
    expect(readFileSync(path, "utf-8")).toContain(`      "binding": "A",\n      "id": "x"\n`);
  });
});

describe("prepareWranglerConfigWrite and commitWranglerConfigWrite", () => {
  const SOURCE = `{\n  // the selector\n  "name": "w",\n  "vars": { "APP_KEY_ACTIVE": "A" } // trailing\n}\n`;

  it("prepares a splice without writing it, then writes exactly the prepared text", () => {
    const path = project(SOURCE);
    const loaded = loadWranglerConfig(path);
    const prepared = prepareWranglerConfigWrite(loaded, { ...loaded.config, vars: { APP_KEY_ACTIVE: "B" } });
    if (!prepared.ok) throw prepared.error;
    const untouched = readFileSync(path, "utf-8");
    const outcome = commitWranglerConfigWrite(prepared.data);
    expect([untouched, outcome, readFileSync(path, "utf-8")]).toEqual([
      SOURCE,
      { ok: true, data: { path, written: true, edits: 1 } },
      SOURCE.replace('"A"', '"B"'),
    ]);
  });

  for (const [name, options] of [
    ["a splice", {}],
    ["a splice under --force", { force: true }],
    ["a forced rewrite", { force: true }],
  ] as const) {
    it(`refuses ${name} of a file edited after it was read, and leaves that edit in place`, () => {
      const path = project(SOURCE);
      const loaded = loadWranglerConfig(path);
      const edited = SOURCE.replace("trailing", "saved meanwhile");
      writeFileSync(path, edited);
      const change = name === "a forced rewrite" ? { kv_namespaces: [{ binding: "A" }] } : { vars: { APP_KEY_ACTIVE: "B" } };

      const write = writeWranglerConfig(loaded, { ...loaded.config, ...change }, options);

      if (write.ok) throw new Error("expected refusal");
      expect(write.error).toBeInstanceOf(CliError);
      expect(write.error.message).toStartWith(`Refusing to write ${path}: it changed after this command read it`);
      expect(readFileSync(path, "utf-8")).toBe(edited);
    });
  }

  it("commits nothing when the change holds no edit", () => {
    const path = project(SOURCE);
    const loaded = loadWranglerConfig(path);
    const prepared = prepareWranglerConfigWrite(loaded, loaded.config);
    if (!prepared.ok) throw prepared.error;
    expect([commitWranglerConfigWrite(prepared.data), readFileSync(path, "utf-8")]).toEqual([
      { ok: true, data: { path, written: false, edits: 0 } },
      SOURCE,
    ]);
  });

  it("refuses to prepare a change it cannot splice, naming no --force path, writing nothing", () => {
    const path = project(SOURCE);
    const loaded = loadWranglerConfig(path);
    const prepared = prepareWranglerConfigWrite(loaded, { ...loaded.config, kv_namespaces: [{ binding: "A" }] });
    const message = prepared.ok ? "" : prepared.error.message;
    expect([prepared.ok, message.startsWith(`Refusing to write ${path}`), message.includes("--force"), readFileSync(path, "utf-8")]).toEqual([
      false,
      true,
      false,
      SOURCE,
    ]);
    expect(message).toEndWith("Make this change in the file by hand, then re-run.");
  });
});
