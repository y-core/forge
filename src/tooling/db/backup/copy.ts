import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";

import { deriveDatabasePrefix, deriveSidecarKey, listD1Backups, readBackupKey } from "../../../storage/backup/list";
import { parseSidecar, readSidecarValue } from "../../../storage/backup/sidecar";
import type { D1BackupRecord, D1BackupSidecar } from "../../../storage/backup/types";
import { CliError } from "../../cli/errors";
import { sha256 } from "../digest";
import type { DbRunContext } from "../types";
import { openDumpBucket } from "./dumps";
import type { DumpCopy, DumpSource } from "./types";

function measured(body: ReadableStream<Uint8Array>): { body: ReadableStream<Uint8Array>; measure(): { sha256: string; size: number } } {
  const hash = createHash("sha256");
  let size = 0;
  const counted = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        hash.update(chunk);
        size += chunk.byteLength;
        controller.enqueue(chunk);
      },
    }),
  );
  return { body: counted, measure: () => ({ sha256: hash.digest("hex"), size }) };
}

function mismatch(sidecar: D1BackupSidecar, got: { sha256: string; size: number }): string | null {
  if (got.size !== sidecar.size) return `${got.size} bytes where its sidecar records ${sidecar.size}`;
  if (got.sha256 !== sidecar.sha256) return `sha256 ${got.sha256} where its sidecar records ${sidecar.sha256}`;
  return null;
}

/** Every dump of the run's database in the bucket, newest first, each marked by whether its sidecar was written. @internal */
export async function listDumps(run: DbRunContext, source: DumpSource): Promise<D1BackupRecord[]> {
  return listD1Backups(await openDumpBucket(run, source), { databaseId: source.databaseId, prefix: source.prefix });
}

async function measureBody(body: ReadableStream<Uint8Array>): Promise<{ sha256: string; size: number }> {
  const passing = measured(body);
  await passing.body.pipeTo(new WritableStream());
  return passing.measure();
}

/** Streams the dump at `key` into `out`, hashing it as it lands, and writes its sidecar beside it once the bytes match, completing a copy that lacks only its sidecar. @internal */
export async function pullDump(run: DbRunContext, source: DumpSource, key: string, out: string): Promise<DumpCopy> {
  const bucket = await openDumpBucket(run, source);
  const dir = resolve(out);
  const path = join(dir, basename(key));
  const sidecarPath = join(dir, basename(deriveSidecarKey(key)));
  const copied = run.io.exists(path);
  if (run.io.exists(sidecarPath)) throw new CliError("invalid-args", `${copied ? path : sidecarPath} already exists`);

  const sidecarObject = await bucket.get(deriveSidecarKey(key));
  if (sidecarObject === null) throw new CliError("invalid-args", `${key} has no sidecar in ${source.binding}, so its backup never finished`);
  const sidecarText = await sidecarObject.text();
  const sidecar = parseSidecar(sidecarText, key);
  const writeSidecarFile = (): DumpCopy => {
    try {
      run.io.writeText(sidecarPath, sidecarText);
    } catch (error) {
      run.io.remove(sidecarPath);
      throw error;
    }
    return { key, path, sidecar: sidecarPath, size: sidecar.size, sha256: sidecar.sha256 };
  };
  if (copied) {
    const differs = mismatch(sidecar, await measureBody(run.io.readStream(path)));
    if (differs !== null) throw new CliError("invalid-args", `${path} already exists and is ${differs} — pull never replaces a file`);
    return writeSidecarFile();
  }
  const object = await bucket.get(key);
  if (object === null) throw new CliError("invalid-args", `${key} is gone from ${source.binding}, though its sidecar is there`);

  run.io.mkdir(dir);
  const passing = measured(object.body);
  try {
    await run.io.writeStream(path, passing.body);
  } catch (error) {
    run.io.remove(path);
    throw error;
  }
  const differs = mismatch(sidecar, passing.measure());
  if (differs !== null) {
    run.io.remove(path);
    throw new CliError("external", `${key} arrived as ${differs} — nothing was kept`);
  }
  return writeSidecarFile();
}

function readSidecarBeside(run: DbRunContext, path: string): { sidecar: D1BackupSidecar; text: string; path: string } {
  if (!path.endsWith(".sql")) throw new CliError("invalid-args", `${path} is not a dump — a dump's file name ends in .sql`);
  const sidecarPath = join(dirname(path), basename(deriveSidecarKey(path)));
  if (!run.io.exists(path)) throw new CliError("invalid-args", `${path} does not exist`);
  if (!run.io.exists(sidecarPath)) throw new CliError("invalid-args", `${path} has no sidecar beside it — push needs ${sidecarPath}`);
  const text = run.io.readText(sidecarPath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const sidecar = readSidecarValue(parsed);
  if (sidecar === null) throw new CliError("invalid-args", `${sidecarPath} is not a sidecar forge db backup wrote`);
  if (basename(sidecar.key) !== basename(path)) {
    throw new CliError("invalid-args", `${sidecarPath} is the sidecar of ${sidecar.key}, not of ${basename(path)}`);
  }
  return { sidecar, text, path: sidecarPath };
}

function assertDumpBelongs(source: DumpSource, sidecar: D1BackupSidecar, sidecarPath: string): void {
  if (sidecar.databaseId !== source.databaseId) {
    throw new CliError(
      "invalid-args",
      `${sidecarPath} records a dump of database ${sidecar.databaseId}, not of ${source.databaseId} — nothing was uploaded`,
    );
  }
  const options = { databaseId: source.databaseId, prefix: source.prefix };
  if (readBackupKey({ key: sidecar.key, size: sidecar.size, complete: false }, options) === null) {
    throw new CliError(
      "invalid-args",
      `${sidecarPath} records the key ${sidecar.key}, which is not a dump forge db backup names under ${deriveDatabasePrefix(options)} — nothing was uploaded`,
    );
  }
}

/** Uploads a dump file under the key its sidecar records, reading it once, and writes the sidecar only once the bytes match it, sending the sidecar alone when the bucket already holds those bytes. @internal */
export async function pushDump(run: DbRunContext, source: DumpSource, file: string): Promise<DumpCopy> {
  const path = resolve(file);
  const beside = readSidecarBeside(run, path);
  const { sidecar } = beside;
  assertDumpBelongs(source, sidecar, beside.path);

  const bucket = await openDumpBucket(run, source);
  const sidecarKey = deriveSidecarKey(sidecar.key);
  const complete = await bucket.get(sidecarKey);
  if (complete !== null) {
    await complete.body.cancel();
    throw new CliError("invalid-args", `${source.binding} already holds ${sidecarKey} — push never replaces an object`);
  }

  const held = await bucket.get(sidecar.key);
  if (held !== null) {
    const differs = mismatch(sidecar, await measureBody(held.body));
    if (differs !== null) {
      throw new CliError("invalid-args", `${source.binding} already holds ${sidecar.key}, which is ${differs} — push never replaces an object`);
    }
  } else if (run.home.persistTo !== null) {
    const bytes = await new Response(run.io.readStream(path)).bytes();
    const differs = mismatch(sidecar, { sha256: sha256(bytes), size: bytes.byteLength });
    if (differs !== null) throw new CliError("invalid-args", `${path} is ${differs} — nothing was uploaded`);
    await bucket.put(sidecar.key, bytes);
  } else {
    const passing = measured(run.io.readStream(path));
    await bucket.put(sidecar.key, passing.body, { contentLength: sidecar.size });
    const differs = mismatch(sidecar, passing.measure());
    if (differs !== null) {
      await bucket.delete(sidecar.key);
      throw new CliError("invalid-args", `${path} is ${differs} — nothing was kept`);
    }
  }
  await bucket.put(sidecarKey, beside.text, { httpMetadata: { contentType: "application/json" } });
  return { key: sidecar.key, path, sidecar: beside.path, size: sidecar.size, sha256: sidecar.sha256 };
}
