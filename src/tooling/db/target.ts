import type { DbTarget, Place } from "./types";

const PLACES: readonly Place[] = ["local", "standby", "remote", "preview"];

/** What a D1 database name may be, here and in the wrangler config alike. @internal */
export const DATABASE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

/** What a D1 database id may be: the UUID wrangler and the REST API address a database by. @internal */
export const DATABASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parses `place[:database]`, or null when the spec is not one. @internal */
export function parseTarget(spec: string): DbTarget | null {
  const separator = spec.indexOf(":");
  const place = separator === -1 ? spec : spec.slice(0, separator);
  const database = separator === -1 ? null : spec.slice(separator + 1);
  if (!PLACES.includes(place as Place)) return null;
  if (database !== null && !DATABASE_NAME.test(database)) return null;
  return { place: place as Place, database };
}

/** The inverse of `parseTarget`. @internal */
export function formatTarget(target: DbTarget): string {
  return target.database === null ? target.place : `${target.place}:${target.database}`;
}

/** The message a target spec that is not one is refused with. @internal */
export function describeTargetGrammar(spec: string): string {
  return `--target ${spec} is not a target — use place[:database], place being ${PLACES.join(", ")}`;
}

/** True for a place that names a deployed database. @internal */
export function isRemotePlace(place: Place): boolean {
  return place === "remote" || place === "preview";
}

/** The wrangler config field that holds a deployed place's D1 id. @internal */
export function databaseIdField(place: Place): "preview_database_id" | "database_id" {
  return place === "preview" ? "preview_database_id" : "database_id";
}

/** Why a remote target is refused — an id that is not a D1 id — or null when it may be used. @internal */
export function refuseRemote(place: Place, databaseId: string | null): string | null {
  if (!isRemotePlace(place)) return null;
  const field = databaseIdField(place);
  const fix =
    place === "preview"
      ? `create it with \`wrangler d1 create\` and set its id as ${field}, then retry`
      : "run `forge cf sync --commit` to provision it, then retry";
  if (databaseId === null || databaseId === "") return `${place} is refused while wrangler.jsonc has no ${field} — ${fix}`;
  if (!DATABASE_ID.test(databaseId)) return `${place} is refused while wrangler.jsonc's ${field} is the placeholder ${databaseId} — ${fix}`;
  return null;
}
