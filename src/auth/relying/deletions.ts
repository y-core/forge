import { createLogger } from "../../logging/logger";
import type { Logger } from "../../logging/types";
import { sql } from "../../storage/db/sql";
import type { D1Client } from "../../storage/db/types";
import { summarizeAuthFailure } from "../errors";
import { authLimit } from "../limits";
import { assertAuthClientId, authBackChannelTimeout, createAuthBackChannelClient, logAuthBackChannelFailure } from "./back-channel";
import type { AuthDeletionSyncOptions, AuthDeletionSyncReport } from "./types";

const OPERATION = "syncAuthDeletions";

const MAX_PAGES_DEFAULT = 20;
const MAX_PAGES_CEILING = 1_000;

const fallbackLogger = createLogger("auth/relying");

async function readCursor(db: D1Client): Promise<number | null> {
  const read = await db.queryOne<{ last_seq: number }>(sql`SELECT last_seq FROM auth_deletion_cursor WHERE id = 1`);
  if (!read.ok) return null;
  return read.data?.last_seq ?? 0;
}

// Never moved backwards: two overlapping runs each hand the same page over, and whichever writes
// last must not rewind the other's progress.
async function advanceCursor(db: D1Client, seq: number, at: number): Promise<boolean> {
  const written = await db.execute(
    sql`INSERT INTO auth_deletion_cursor (id, last_seq, updated_at) VALUES (1, ${seq}, ${at})
        ON CONFLICT (id) DO UPDATE SET last_seq = excluded.last_seq, updated_at = excluded.updated_at
        WHERE excluded.last_seq > auth_deletion_cursor.last_seq`,
    { idempotent: true },
  );
  return written.ok;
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

// The cursor is written only after `onDeletions` returns for the page, so a crash or a throw between
// the two hands the same page over again next run: at least once, never skipped (`AUTH_CENTRAL.md` §7).
/** Pulls the auth host's deletion feed from the app's cursor, hands each page to `onDeletions`, and advances the cursor past a page only once `onDeletions` returned for it. @public */
export async function syncAuthDeletions(options: AuthDeletionSyncOptions): Promise<AuthDeletionSyncReport> {
  assertAuthClientId(OPERATION, options.clientId);
  const maxPages = authLimit(OPERATION, "maxPages", options.maxPages, {
    fallback: MAX_PAGES_DEFAULT,
    min: 1,
    max: MAX_PAGES_CEILING,
    floor: "a run that reads no page never moves the cursor",
    ceiling: "one run must end inside a cron's time limit; the next run continues from the cursor",
  });
  const { binding, clientId, clientSecret, db } = options;
  const client = createAuthBackChannelClient({ binding, clientId, clientSecret, timeoutMs: authBackChannelTimeout(OPERATION, options.timeoutMs) });
  const log = options.logger ?? fallbackLogger;
  const now = options.now ?? Date.now;

  const start = await readCursor(db);
  if (start === null) return failed(log, { cursor: 0, pages: 0, deletions: 0, failedAt: "cursor" });
  let cursor = start;
  let pages = 0;
  let deletions = 0;
  while (pages < maxPages) {
    const page = await client.listDeletions(cursor);
    if (!page.ok) {
      logAuthBackChannelFailure(log, "deletions", page.error);
      return failed(log, { cursor, pages, deletions, failedAt: "feed" });
    }
    const { deletions: listed, cursor: next, more, oldest } = page.data;
    if (oldest > cursor + 1) return failed(log, { cursor, pages, deletions, failedAt: "gap", oldest }, { oldest });
    if (listed.length > 0) {
      try {
        await options.onDeletions(listed);
      } catch (thrown) {
        return failed(log, { cursor, pages, deletions, failedAt: "handler" }, { thrown: summarizeAuthFailure(thrown) });
      }
      if (!(await advanceCursor(db, next, now()))) return failed(log, { cursor, pages, deletions, failedAt: "advance" });
      cursor = next;
      deletions += listed.length;
    }
    pages += 1;
    if (!more) return { status: "caught-up", cursor, pages, deletions };
  }
  return { status: "more", cursor, pages, deletions };
}
