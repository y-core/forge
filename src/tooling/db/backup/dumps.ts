import { DEFAULT_BACKUP_PREFIX, findLatestD1Backup } from "../../../storage/backup/list";
import { readD1Backup } from "../../../storage/backup/sidecar";
import type { D1BackupSidecar } from "../../../storage/backup/types";
import { withR2Jurisdiction } from "../../cf/api/jurisdiction";
import { readDeployment } from "../../cf/config/environment";
import { resolveLifecycleBucket } from "../../cf/lifecycle/commands";
import type { R2BucketConfig } from "../../cf/types";
import { CliError } from "../../cli/errors";
import { queryBatches, queryRows } from "../d1";
import { appHome } from "../home";
import { deployedAuth, queryDeployed } from "../remote";
import { rowCountSelect } from "../sql";
import { isRemotePlace } from "../target";
import type { DbIo, DbRunContext, Home } from "../types";
import { isAppObject, readSchemaRow, SCHEMA_SELECT } from "./census";
import { checkDumpHash, localTransfer } from "./local-transfer";
import { restBackupBucket } from "./rest-bucket";
import { restTransfer } from "./rest-transfer";
import { loadableDumpStatements, splitDumpStatements } from "./split";
import type { BackupPorts, CensusDatabase, DumpSource, WritableBackupBucket } from "./types";

/** The R2 binding the dumps are in when `--bucket` names none. @internal */
export const DEFAULT_BACKUP_BINDING = "BACKUPS";

function dumpDatabaseId(run: Pick<DbRunContext, "home" | "config">): string {
  if (run.home.place === "standby") return `standby:${run.home.database}`;
  return run.home.databaseId ?? run.config.entry.databaseId ?? run.config.entry.databaseName;
}

function declaredBuckets(config: DbRunContext["config"]): readonly R2BucketConfig[] | undefined {
  const read = readDeployment(config.config, config.env);
  return read.ok ? read.data.effective.r2_buckets : undefined;
}

/** Where the dumps of the run's database live. @internal */
export function resolveDumpSource(
  run: Pick<DbRunContext, "home" | "config">,
  flags: { readonly bucket?: string | undefined; readonly prefix?: string | undefined },
): DumpSource {
  const { config } = run;
  const declared = declaredBuckets(config);
  const bindings = (declared ?? []).map((bucket) => bucket.binding);
  const at = (binding: string): DumpSource => {
    const { name, jurisdiction } = resolveLifecycleBucket(declared, binding);
    return {
      binding,
      bucketName: name,
      ...(jurisdiction === undefined ? {} : { jurisdiction }),
      prefix: (flags.prefix ?? DEFAULT_BACKUP_PREFIX).replace(/\/+$/, ""),
      databaseId: dumpDatabaseId(run),
    };
  };
  if (flags.bucket !== undefined) return at(flags.bucket);
  if (bindings.includes(DEFAULT_BACKUP_BINDING)) return at(DEFAULT_BACKUP_BINDING);
  const others = bindings.length === 0 ? "" : ` (it binds ${bindings.join(", ")})`;
  throw new CliError(
    "invalid-args",
    `${config.configPath} binds no R2 bucket named ${DEFAULT_BACKUP_BINDING}${others} — declare one in r2_buckets to keep the dumps apart from other data, or pass --bucket`,
  );
}

/** The home the dump bucket is opened through: the app's own on standby, whose generated config binds no R2 bucket. @internal */
export function dumpHome(run: Pick<DbRunContext, "home" | "config">): Home {
  return run.config.target.place === "standby" ? appHome(run.config) : run.home;
}

/** The bucket the dumps are in: the dev session's own R2 for a local target, else the deployed bucket over REST. @internal */
export async function openDumpBucket(run: DbRunContext, source: DumpSource): Promise<WritableBackupBucket> {
  if (run.home.persistTo !== null) return run.io.bucket(dumpHome(run), source.binding);
  return restBackupBucket({ ...run.io, fetch: withR2Jurisdiction(run.io.fetch, source.jurisdiction) }, deployedAuth(run.home), source.bucketName);
}

function deployedCensusDatabase(io: DbIo, home: Home): CensusDatabase {
  return { prepare: (query) => ({ all: async () => ({ results: (await queryDeployed(io, home, [query], "the backup census"))[0] ?? [] }) }) };
}

/** The bucket, census and D1 transport a backup or restore of the run's database goes through, picked by its place. @internal */
export async function openBackupPorts(run: DbRunContext, source: DumpSource): Promise<BackupPorts> {
  const bucket = await openDumpBucket(run, source);
  if (isRemotePlace(run.config.target.place)) {
    if (run.home.databaseId === null) throw new CliError("invalid-args", `${run.home.label} (${run.home.database}) has no D1 id to address`);
    return {
      bucket,
      database: deployedCensusDatabase(run.io, run.home),
      transfer: restTransfer(run.io, deployedAuth(run.home), run.home.databaseId),
      upload: "stream",
    };
  }
  const database = await run.io.database(run.home, run.home.binding);
  return { bucket, database, transfer: localTransfer(database, (binding) => run.io.database(run.home, binding)), upload: "whole" };
}

function where(source: DumpSource): string {
  return `${source.binding}:${source.prefix}/${source.databaseId}/`;
}

/** The sidecar of the named dump, else of the newest complete one, read from the local R2 bucket. @internal */
export async function readLocalDump(run: DbRunContext, source: DumpSource, key: string | undefined): Promise<D1BackupSidecar> {
  const bucket = await run.io.bucket(dumpHome(run), source.binding);
  if (key !== undefined) {
    const sidecar = await readD1Backup(bucket, key);
    if (sidecar === null) throw new CliError("invalid-args", `${key} has no sidecar in ${source.binding}, so its backup never finished`);
    if (sidecar.databaseId !== source.databaseId) {
      throw new CliError("invalid-args", `${key} was taken from database ${sidecar.databaseId} and this target is ${source.databaseId}`);
    }
    return sidecar;
  }
  const latest = await findLatestD1Backup(bucket, { databaseId: source.databaseId, prefix: source.prefix });
  const sidecar = latest === null ? null : await readD1Backup(bucket, latest.key);
  if (sidecar === null) {
    throw new CliError("invalid-args", `no complete dump of ${run.home.database} under ${where(source)} — run \`forge db backup\` first`);
  }
  return sidecar;
}

/** The bytes of a dump in the local R2 bucket, refused unless they are the ones its sidecar recorded. @internal */
export async function readLocalDumpBytes(run: DbRunContext, source: DumpSource, sidecar: D1BackupSidecar): Promise<Uint8Array> {
  const object = await (await run.io.bucket(dumpHome(run), source.binding)).get(sidecar.key);
  if (object === null) throw new CliError("invalid-args", `${sidecar.key} is gone from ${source.binding}`);
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  if (bytes.byteLength !== sidecar.size) {
    throw new CliError("external", `${sidecar.key} holds ${bytes.byteLength} bytes, but its sidecar recorded ${sidecar.size}`);
  }
  checkDumpHash(bytes, sidecar.md5);
  return bytes;
}

/** Loads a dump from the local R2 bucket into an empty local home, in one transaction. @internal */
export async function loadLocalDump(run: DbRunContext, source: DumpSource, sidecar: D1BackupSidecar, into: Home): Promise<void> {
  const bytes = await readLocalDumpBytes(run, source, sidecar);
  await run.io.d1(into, loadableDumpStatements(splitDumpStatements(new TextDecoder().decode(bytes))));
}

/** Every table D1's dumper would write, with the rows it holds now. @internal */
export async function liveRowCounts(run: DbRunContext, home: Home): Promise<Map<string, number>> {
  const tables = (await queryRows(run.io, home, SCHEMA_SELECT))
    .map(readSchemaRow)
    .filter((row) => row.type === "table" && isAppObject(row.name, row.tableName))
    .map((row) => row.name)
    .sort();
  const counted = await queryBatches(run.io, home, tables.map(rowCountSelect));
  return new Map(tables.map((table, index) => [table, Number(counted[index]?.[0]?.rows ?? 0)]));
}

/** Each table whose live row count differs from the dump's, an empty table matching one the dump holds no row of. @internal */
export function compareRowCounts(sidecar: D1BackupSidecar, live: ReadonlyMap<string, number>): string[] {
  const own = Object.keys(sidecar.rows).filter((name) => isAppObject(name, name));
  const names = [...new Set([...live.keys(), ...own])].sort();
  return names.flatMap((name) => {
    const held = sidecar.rows[name] ?? 0;
    const now = live.get(name);
    if (now === undefined) return [`${name} is in the dump and this database no longer declares it`];
    return held === now ? [] : [`${name}: the dump holds ${held} row(s) and the database now holds ${now}`];
  });
}
