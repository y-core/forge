import { join } from "node:path";

import { sqlStatementSpans } from "./backup/split";
import { executeFile } from "./d1";
import type { DbRunContext, Home, RecordedUnit } from "./types";

function terminated(sql: string): string {
  const last = sqlStatementSpans(sql).at(-1);
  return last?.useful === true ? `${sql.trimEnd()}\n;` : sql.trimEnd();
}

/** Stages one unit under `.forge/scratch/` and loads it. @internal */
export async function applyRecordedSql(run: DbRunContext, home: Home, unit: RecordedUnit): Promise<void> {
  const scratch = join(run.config.root, ".forge", "scratch", unit.label);
  const file = join(scratch, `${unit.name}.sql`);
  run.io.mkdir(scratch);
  run.io.writeText(file, unit.record === null ? unit.sql : `${terminated(unit.sql)}\n${unit.record}`);
  try {
    await executeFile(run.io, home, file, unit.written);
  } finally {
    if (unit.remove) run.io.remove(file);
  }
}
