import { describe, expect, it } from "bun:test";

import { createFakeBackupBucket } from "../../../storage/backup/backup.fixture";
import type { FakeBackupBucket } from "../../../storage/backup/backup.fixture";
import { deriveSidecarKey } from "../../../storage/backup/list";
import type { D1BackupSidecar } from "../../../storage/backup/types";
import type { WranglerConfig } from "../../cf/types";
import { stylePlain } from "../../term/color";
import { createFakeDbIo, r2RestRules, REMOTE_AUTH } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import { sha256 } from "../digest";
import { appHome } from "../home";
import type { DbConfig, DbRunContext, Home } from "../types";
import { listDumps, pullDump, pushDump } from "./copy";
import { resolveDumpSource } from "./dumps";
import { restBackupBucket } from "./rest-bucket";
import { backupKey } from "./store";

const DB_ID = "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";
const fixedKey = backupKey({ databaseId: DB_ID, at: new Date("2026-09-11T09:00:00Z"), bookmark: "local-1" });
const fixedFile = fixedKey.split("/").at(-1) ?? "";
const DUMP = `PRAGMA defer_foreign_keys=TRUE;\nCREATE TABLE notes (body TEXT);\n${"INSERT INTO \"notes\" VALUES('BEGIN TRANSACTION; ü');\n".repeat(40)}`;

function sidecarOf(dump: string, over: Partial<D1BackupSidecar> = {}): D1BackupSidecar {
  return {
    key: fixedKey,
    databaseId: DB_ID,
    bookmark: "local-1",
    takenAt: "2026-09-11T09:00:00.000Z",
    size: new TextEncoder().encode(dump).byteLength,
    md5: "0".repeat(32),
    sha256: sha256(dump),
    schemaDigest: "2".repeat(64),
    migrationHead: "0001_init",
    rows: { notes: 40 },
    hazards: [],
    ...over,
  };
}

const formatSidecarText = ({ rows, ...rest }: D1BackupSidecar) =>
  // Key order differs from the schema's, so a copy that re-serialized the sidecar would show.
  JSON.stringify({ rows, ...rest });

const CONFIG: DbConfig = {
  root: "/app",
  configPath: "/app/wrangler.jsonc",
  config: {
    name: "app",
    compatibility_date: "2026-01-01",
    d1_databases: [{ binding: "DB", database_name: "app-db", database_id: DB_ID }],
    r2_buckets: [{ binding: "BACKUPS", bucket_name: "app-backups" }],
  } as WranglerConfig,
  env: null,
  entry: { binding: "DB", databaseName: "app-db", databaseId: DB_ID, previewDatabaseId: null },
  target: { place: "local", database: null },
};

const REMOTE_HOME: Home = { ...appHome(CONFIG), label: "remote", persistTo: null, place: "remote", databaseId: DB_ID, auth: REMOTE_AUTH };

async function context(
  where: "local" | "remote",
  dump: string | null = DUMP,
  sidecar: D1BackupSidecar | null = sidecarOf(DUMP),
): Promise<{ run: DbRunContext; io: FakeDbIo; bucket: FakeBackupBucket }> {
  const io = createFakeDbIo();
  const bucket = createFakeBackupBucket(1);
  if (dump !== null) await bucket.put(fixedKey, dump);
  if (sidecar !== null) await bucket.put(deriveSidecarKey(fixedKey), formatSidecarText(sidecar));
  if (where === "local") io.buckets.set("BACKUPS", bucket);
  else io.restRules.push(...r2RestRules(bucket));
  const home = where === "local" ? appHome(CONFIG) : REMOTE_HOME;
  const config = where === "local" ? CONFIG : { ...CONFIG, target: { place: "remote" as const, database: null } };
  return { run: { config, home, io, host: {}, json: false, yes: true, style: stylePlain, print: () => {} }, io, bucket };
}

const source = (run: DbRunContext) => resolveDumpSource(run, {});

const puts = (io: FakeDbIo) => io.restCalls.filter((call) => call.method === "PUT");

describe("listDumps()", () => {
  it("lists the remote bucket across truncated pages, newest first, marking a dump with no sidecar incomplete", async () => {
    const { run, io, bucket } = await context("remote");
    const older = backupKey({ databaseId: DB_ID, at: new Date("2026-09-10T09:00:00Z"), bookmark: "local-0" });
    await bucket.put(older, "x");
    const records = await listDumps(run, source(run));
    expect(records.map(({ key, complete, size }) => ({ key, complete, size }))).toEqual([
      { key: fixedKey, complete: true, size: sidecarOf(DUMP).size },
      { key: older, complete: false, size: 1 },
    ]);
    expect(io.restCalls.filter((call) => call.url.includes("cursor=")).length).toBeGreaterThan(0);
    expect(io.restCalls.every((call) => call.url.includes("/r2/buckets/app-backups/objects"))).toBe(true);
  });

  it("lists the dev session's own bucket for a local target, sending nothing to Cloudflare", async () => {
    const { run, io } = await context("local", DUMP, null);
    expect((await listDumps(run, source(run))).map((record) => record.complete)).toEqual([false]);
    expect(io.restCalls).toEqual([]);
  });
});

describe("pullDump()", () => {
  for (const where of ["local", "remote"] as const) {
    it(`copies a ${where} dump and its sidecar to disk byte for byte`, async () => {
      const { run, io } = await context(where);
      const copy = await pullDump(run, source(run), fixedKey, "/out");
      expect(copy).toEqual({
        key: fixedKey,
        path: `/out/${fixedFile}`,
        sidecar: `/out/${fixedFile.replace(/\.sql$/, ".json")}`,
        size: sidecarOf(DUMP).size,
        sha256: sha256(DUMP),
      });
      expect([io.files.get(copy.path), io.files.get(copy.sidecar)]).toEqual([DUMP, formatSidecarText(sidecarOf(DUMP))]);
    });
  }

  it("leaves no file and refuses when a byte of the dump differs from what its sidecar records", async () => {
    const corrupted = `${DUMP.slice(0, 40)}X${DUMP.slice(41)}`;
    const { run, io } = await context("remote", corrupted, sidecarOf(DUMP));
    await expect(pullDump(run, source(run), fixedKey, "/out")).rejects.toThrow(
      `${fixedKey} arrived as sha256 ${sha256(corrupted)} where its sidecar records ${sha256(DUMP)}`,
    );
    expect([...io.files.keys()]).toEqual([]);
  });

  it("refuses a size that differs from the sidecar's before it compares the digest", async () => {
    const { run, io } = await context("local", `${DUMP}\n`, sidecarOf(DUMP));
    await expect(pullDump(run, source(run), fixedKey, "/out")).rejects.toThrow(`bytes where its sidecar records ${sidecarOf(DUMP).size}`);
    expect([...io.files.keys()]).toEqual([]);
  });

  it("fails a pull whose body stalls mid-stream on the idle timeout, leaving no file at the target path", async () => {
    const { run, io } = await context("local", null, null);
    io.restRules.push({ match: (url) => url.endsWith(".json"), reply: () => new Response(formatSidecarText(sidecarOf(DUMP))) });
    io.restRules.push({
      match: (url) => url.endsWith(".sql"),
      reply: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(DUMP.slice(0, 10)));
            },
          }),
        ),
    });
    io.buckets.set("BACKUPS", restBackupBucket(io, REMOTE_AUTH, "app-backups", { requestMs: 20, idleMs: 20 }));
    await expect(pullDump(run, source(run), fixedKey, "/out")).rejects.toThrow("sent nothing within 0.02 s");
    expect([...io.files.keys()]).toEqual([]);
  });

  it("refuses a dump and sidecar already on disk, reading nothing from the bucket", async () => {
    const { run, io } = await context("remote");
    io.files.set(`/out/${fixedFile}`, "mine");
    io.files.set(`/out/${fixedFile.replace(/\.sql$/, ".json")}`, "{}");
    await expect(pullDump(run, source(run), fixedKey, "/out")).rejects.toThrow(`/out/${fixedFile} already exists`);
    expect([io.files.get(`/out/${fixedFile}`), io.restCalls]).toEqual(["mine", []]);
  });

  describe("a pull whose sidecar write failed", () => {
    const sidecarFile = `/out/${fixedFile.replace(/\.sql$/, ".json")}`;

    it("keeps the dump, leaves no part of a sidecar, and completes on the next pull", async () => {
      const { run, io } = await context("remote");
      const writeText = io.writeText;
      io.writeText = (path, text) => {
        io.writeText = writeText;
        writeText(path, text.slice(0, 5));
        throw new Error("ENOSPC");
      };
      await expect(pullDump(run, source(run), fixedKey, "/out")).rejects.toThrow("ENOSPC");
      expect([...io.files.keys()]).toEqual([`/out/${fixedFile}`]);

      expect((await pullDump(run, source(run), fixedKey, "/out")).sidecar).toBe(sidecarFile);
      expect([io.files.get(`/out/${fixedFile}`), io.files.get(sidecarFile)]).toEqual([DUMP, formatSidecarText(sidecarOf(DUMP))]);
    });

    it("refuses a file whose bytes are not the dump's, keeping it", async () => {
      const { run, io } = await context("remote");
      io.files.set(`/out/${fixedFile}`, "mine");
      await expect(pullDump(run, source(run), fixedKey, "/out")).rejects.toThrow(
        `/out/${fixedFile} already exists and is 4 bytes where its sidecar records ${sidecarOf(DUMP).size} — pull never replaces a file`,
      );
      expect([...io.files.entries()]).toEqual([[`/out/${fixedFile}`, "mine"]]);
    });
  });

  it("refuses a dump whose sidecar was never written", async () => {
    const { run } = await context("remote", DUMP, null);
    await expect(pullDump(run, source(run), fixedKey, "/out")).rejects.toThrow(
      `${fixedKey} has no sidecar in BACKUPS, so its backup never finished`,
    );
  });
});

describe("pullDump() of a dump the bucket has lost", () => {
  it("refuses, naming the sidecar left behind, and keeps no file", async () => {
    const { run, io } = await context("remote", null);
    await expect(pullDump(run, source(run), fixedKey, "/out")).rejects.toThrow(`${fixedKey} is gone from BACKUPS, though its sidecar is there`);
    expect([...io.files.keys()]).toEqual([]);
  });
});

describe("pushDump()", () => {
  async function pulled(where: "local" | "remote"): Promise<{ run: DbRunContext; io: FakeDbIo; bucket: FakeBackupBucket; path: string }> {
    const from = await context(where);
    const copy = await pullDump(from.run, source(from.run), fixedKey, "/out");
    const to = await context(where, null, null);
    for (const path of [copy.path, copy.sidecar]) to.io.files.set(path, from.io.files.get(path) ?? "");
    return { ...to, path: copy.path };
  }

  for (const where of ["local", "remote"] as const) {
    it(`uploads a pulled dump and its sidecar to a ${where} bucket under the original key, byte for byte`, async () => {
      const { run, bucket, path } = await pulled(where);
      expect((await pushDump(run, source(run), path)).key).toBe(fixedKey);
      const text = (key: string) => new TextDecoder().decode(bucket.objects.get(key)?.bytes);
      expect([[...bucket.objects.keys()].sort(), text(fixedKey), text(deriveSidecarKey(fixedKey))]).toEqual([
        [fixedKey, deriveSidecarKey(fixedKey)].sort(),
        DUMP,
        formatSidecarText(sidecarOf(DUMP)),
      ]);
    });
  }

  it("sends the dump to a deployed bucket as a stream of its stated length", async () => {
    const { run, io, path } = await pulled("remote");
    await pushDump(run, source(run), path);
    expect(puts(io).map((call) => [decodeURIComponent(call.url).endsWith(fixedFile), call.headers["content-length"]])).toEqual([
      [true, String(sidecarOf(DUMP).size)],
      [false, String(formatSidecarText(sidecarOf(DUMP)).length)],
    ]);
  });

  it("refuses a dump with no sidecar beside it, before any request", async () => {
    const { run, io, path } = await pulled("remote");
    io.files.delete(path.replace(/\.sql$/, ".json"));
    await expect(pushDump(run, source(run), path)).rejects.toThrow(`${path} has no sidecar beside it`);
    expect(io.restCalls).toEqual([]);
  });

  it("refuses a path that is no dump's, is absent, or whose sidecar forge did not write, before any request", async () => {
    const { run, io, path } = await pulled("remote");
    const sidecarPath = path.replace(/\.sql$/, ".json");
    await expect(pushDump(run, source(run), sidecarPath)).rejects.toThrow(`${sidecarPath} is not a dump — a dump's file name ends in .sql`);
    await expect(pushDump(run, source(run), "/out/absent.sql")).rejects.toThrow("/out/absent.sql does not exist");
    for (const text of ["{", JSON.stringify({ key: fixedKey })]) {
      io.files.set(sidecarPath, text);
      await expect(pushDump(run, source(run), path)).rejects.toThrow(`${sidecarPath} is not a sidecar forge db backup wrote`);
    }
    expect(io.restCalls).toEqual([]);
  });

  it("refuses a sidecar that names another dump file", async () => {
    const { run, io, path } = await pulled("remote");
    const sidecarPath = path.replace(/\.sql$/, ".json");
    io.files.set(sidecarPath, JSON.stringify(sidecarOf(DUMP, { key: `d1-backups/${DB_ID}/other.sql` })));
    await expect(pushDump(run, source(run), path)).rejects.toThrow(`is the sidecar of d1-backups/${DB_ID}/other.sql, not of ${fixedFile}`);
  });

  for (const where of ["local", "remote"] as const) {
    it(`reads the dump file once when it pushes to a ${where} bucket`, async () => {
      const { run, io, path } = await pulled(where);
      const reads: string[] = [];
      const readStream = io.readStream;
      io.readStream = (p) => {
        reads.push(p);
        return readStream(p);
      };
      await pushDump(run, source(run), path);
      expect(reads).toEqual([path]);
    });

    it(`leaves neither the dump nor its sidecar in a ${where} bucket when the file's sha256 differs from its sidecar's`, async () => {
      const { run, io, bucket, path } = await pulled(where);
      const corrupted = `${DUMP.slice(0, 40)}X${DUMP.slice(41)}`;
      io.files.set(path, corrupted);
      await expect(pushDump(run, source(run), path)).rejects.toThrow(
        `${path} is sha256 ${sha256(corrupted)} where its sidecar records ${sha256(DUMP)}`,
      );
      expect([...bucket.objects.keys()]).toEqual([]);
    });
  }

  it("refuses a dump of one database pushed under another's id, before any request", async () => {
    const { run, io, bucket, path } = await pulled("remote");
    const other = "9e8d7c6b-5a49-4382-a716-0f1e2d3c4b5a";
    await expect(pushDump(run, { ...source(run), databaseId: other }, path)).rejects.toThrow(
      `records a dump of database ${DB_ID}, not of ${other} — nothing was uploaded`,
    );
    expect([io.restCalls, [...bucket.objects.keys()]]).toEqual([[], []]);
  });

  it("refuses a sidecar whose key lies outside the database's prefix, before any request", async () => {
    const { run, io, path } = await pulled("remote");
    io.files.set(path.replace(/\.sql$/, ".json"), JSON.stringify(sidecarOf(DUMP, { key: `elsewhere/${DB_ID}/${fixedFile}` })));
    await expect(pushDump(run, source(run), path)).rejects.toThrow(
      `records the key elsewhere/${DB_ID}/${fixedFile}, which is not a dump forge db backup names under d1-backups/${DB_ID}/ — nothing was uploaded`,
    );
    expect(io.restCalls).toEqual([]);
  });

  for (const key of [`d1-backups/${DB_ID}/restores/${fixedFile}`, `d1-backups/${DB_ID}/notes/${fixedFile}`]) {
    it(`refuses a sidecar key under the database's prefix that names no dump, ${key}, before any request`, async () => {
      const { run, io, bucket, path } = await pulled("remote");
      io.files.set(path.replace(/\.sql$/, ".json"), JSON.stringify(sidecarOf(DUMP, { key })));
      await expect(pushDump(run, source(run), path)).rejects.toThrow(
        `records the key ${key}, which is not a dump forge db backup names under d1-backups/${DB_ID}/ — nothing was uploaded`,
      );
      expect([io.restCalls, [...bucket.objects.keys()]]).toEqual([[], []]);
    });
  }

  for (const where of ["local", "remote"] as const) {
    it(`completes a push to a ${where} bucket whose sidecar write failed, sending the sidecar alone`, async () => {
      const { run, bucket, path } = await pulled(where);
      const put = bucket.put.bind(bucket);
      bucket.put = (key, value, options) => {
        if (!key.endsWith(".json")) return put(key, value, options);
        return Promise.reject(new Error("R2 put failed"));
      };
      await expect(pushDump(run, source(run), path)).rejects.toThrow();
      expect([...bucket.objects.keys()]).toEqual([fixedKey]);

      const sent: string[] = [];
      bucket.put = (key, value, options) => {
        sent.push(key);
        return put(key, value, options);
      };
      expect((await pushDump(run, source(run), path)).key).toBe(fixedKey);
      expect([sent, new TextDecoder().decode(bucket.objects.get(deriveSidecarKey(fixedKey))?.bytes)]).toEqual([
        [deriveSidecarKey(fixedKey)],
        formatSidecarText(sidecarOf(DUMP)),
      ]);
    });
  }

  it("refuses a key the bucket already holds with other bytes, before any PUT", async () => {
    const { run, io, bucket, path } = await pulled("remote");
    await bucket.put(fixedKey, "already here");
    await expect(pushDump(run, source(run), path)).rejects.toThrow(
      `BACKUPS already holds ${fixedKey}, which is 12 bytes where its sidecar records ${sidecarOf(DUMP).size} — push never replaces an object`,
    );
    expect([puts(io), new TextDecoder().decode(bucket.objects.get(fixedKey)?.bytes)]).toEqual([[], "already here"]);
  });

  it("refuses a sidecar key the bucket already holds, before any PUT", async () => {
    const { run, io, bucket, path } = await pulled("remote");
    await bucket.put(deriveSidecarKey(fixedKey), "{}");
    await expect(pushDump(run, source(run), path)).rejects.toThrow(`already holds ${deriveSidecarKey(fixedKey)}`);
    expect(puts(io)).toEqual([]);
  });
});
