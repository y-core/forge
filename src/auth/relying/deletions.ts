import type { Logger } from "../../logging/types";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { sql } from "../../storage/db/sql";
import type { D1Client, D1Outcome, SqlFragment } from "../../storage/db/types";
import { AuthStoreError, summarizeAuthFailure } from "../errors";
import { resolveAuthLimit } from "../limits";
import {
  assertAuthClientId,
  resolveAuthBackChannelTimeout,
  createAuthBackChannelClient,
  logAuthBackChannelFailure,
  relyingFallbackLogger,
} from "./back-channel";
import type { AuthBackChannelFailure, AuthDeletionSyncOptions, AuthDeletionSyncReport, AuthUserExistsOptions } from "./types";

const OPERATION = "syncAuthDeletions";

const MAX_PAGES_DEFAULT = 20;
const MAX_PAGES_CEILING = 1_000;

/** Asks the auth host whether `userId` still names an account: `false` only on its answer, and a failure for an outage or a refusal. @public */
export async function checkAuthUserExists(options: AuthUserExistsOptions, userId: string): Promise<Result<boolean, AuthBackChannelFailure>> {
  assertAuthClientId("checkAuthUserExists", options.clientId);
  const { binding, clientId, clientSecret } = options;
  const timeoutMs = resolveAuthBackChannelTimeout("checkAuthUserExists", options.timeoutMs);
  return createAuthBackChannelClient({ binding, clientId, clientSecret, timeoutMs }).userExists(userId);
}

interface DeletionCursor {
  readonly seq: number;
  readonly deletedAt: number | null;
}

async function readCursor(db: D1Client): Promise<DeletionCursor | null> {
  const read = await db.queryOne<{ last_seq: number; last_deleted_at: number | null }>(
    sql`SELECT last_seq, last_deleted_at FROM auth_deletion_cursor WHERE id = 1`,
  );
  if (!read.ok) return null;
  return { seq: read.data?.last_seq ?? 0, deletedAt: read.data?.last_deleted_at ?? null };
}

function writeCursor(
  db: D1Client,
  { seq, deletedAt }: DeletionCursor,
  at: number,
  moves: SqlFragment,
): Promise<D1Outcome<{ rowsWritten: number; lastRowId?: number | null }>> {
  return db.execute(
    sql`INSERT INTO auth_deletion_cursor (id, last_seq, last_deleted_at, updated_at) VALUES (1, ${seq}, ${deletedAt}, ${at})
        ON CONFLICT (id) DO UPDATE SET last_seq = excluded.last_seq, last_deleted_at = excluded.last_deleted_at, updated_at = excluded.updated_at
        WHERE ${moves}`,
    { idempotent: true },
  );
}

// Two overlapping runs each hand the same page over, and whichever writes last must not rewind the other's progress.
const movesForward = sql`excluded.last_seq > auth_deletion_cursor.last_seq`;

const movesEitherWay = sql`excluded.last_seq != auth_deletion_cursor.last_seq`;

/** Moves the deletion cursor to `oldest - 1` after a `gap`, or to `0` for an empty feed, once the app has reconciled every local user; `true` when it moved, `false` when it already stood there. After a restore of the auth host it moves backwards, and the kept tombstones are handed over again. @public */
export async function markAuthDeletionGapReconciled(
  db: D1Client,
  oldest: number,
  at: number = Date.now(),
): Promise<Result<boolean, AuthStoreError>> {
  if (!Number.isSafeInteger(oldest) || oldest < 0) return err(new AuthStoreError("invalid", "relying.markAuthDeletionGapReconciled"));
  const written = await writeCursor(db, { seq: Math.max(oldest - 1, 0), deletedAt: null }, at, movesEitherWay);
  if (!written.ok) return err(new AuthStoreError("unavailable", "relying.markAuthDeletionGapReconciled", { cause: written.error }));
  return ok(written.data.rowsWritten > 0);
}

async function failed(
  log: Logger,
  report: Omit<AuthDeletionSyncReport, "status">,
  details: Record<string, unknown> = {},
): Promise<AuthDeletionSyncReport> {
  log.error("auth relying deletion sync failed", { operation: OPERATION, failedAt: report.failedAt, cursor: report.cursor, ...details });
  await log.flush();
  return { status: "failed", ...report };
}

/** Pulls the auth host's deletion feed from the app's cursor, hands each page to `onDeletions`, and advances the cursor past a page only once `onDeletions` returned for it. @public */
export async function syncAuthDeletions(options: AuthDeletionSyncOptions): Promise<AuthDeletionSyncReport> {
  assertAuthClientId(OPERATION, options.clientId);
  const maxPages = resolveAuthLimit(OPERATION, "maxPages", options.maxPages, {
    fallback: MAX_PAGES_DEFAULT,
    min: 1,
    max: MAX_PAGES_CEILING,
    floor: "a run that reads no page never moves the cursor",
    ceiling: "one run must end inside a cron's time limit; the next run continues from the cursor",
  });
  const { binding, clientId, clientSecret, db } = options;
  const client = createAuthBackChannelClient({
    binding,
    clientId,
    clientSecret,
    timeoutMs: resolveAuthBackChannelTimeout(OPERATION, options.timeoutMs),
  });
  const log = options.logger ?? relyingFallbackLogger;
  const now = options.now ?? Date.now;

  const start = await readCursor(db);
  if (start === null) return failed(log, { cursor: 0, pages: 0, deletions: 0, failedAt: "cursor" });
  let { seq: cursor, deletedAt } = start;
  let pages = 0;
  let deletions = 0;
  while (pages < maxPages) {
    const page = await client.listDeletions(cursor, deletedAt);
    if (!page.ok) {
      logAuthBackChannelFailure(log, "deletions", page.error);
      return failed(log, { cursor, pages, deletions, failedAt: "feed" });
    }
    const { deletions: listed, cursor: next, more, oldest, reset } = page.data;
    if (reset || oldest > cursor + 1) return failed(log, { cursor, pages, deletions, failedAt: "gap", oldest }, { oldest, reset });
    const last = listed.at(-1);
    if (last !== undefined) {
      try {
        await options.onDeletions(listed);
      } catch (thrown) {
        return failed(log, { cursor, pages, deletions, failedAt: "handler" }, { thrown: summarizeAuthFailure(thrown) });
      }
      const advanced = await writeCursor(db, { seq: next, deletedAt: last.deletedAt }, now(), movesForward);
      if (!advanced.ok) return failed(log, { cursor, pages, deletions, failedAt: "advance" });
      cursor = next;
      deletedAt = last.deletedAt;
      deletions += listed.length;
    }
    pages += 1;
    if (!more) return { status: "caught-up", cursor, pages, deletions };
  }
  return { status: "more", cursor, pages, deletions };
}
