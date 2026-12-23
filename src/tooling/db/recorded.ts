import { join } from "node:path";

import { CliError } from "../cli/errors";
import { sqlStatementSpans } from "./backup/split";
import { executeFile } from "./d1";
import { scanSql } from "./schema/normalize";
import type { DbRunContext, Home, RecordedUnit } from "./types";

function terminated(sql: string): string {
  const last = sqlStatementSpans(sql).at(-1);
  return last?.useful === true ? `${sql.trimEnd()}\n;` : sql.trimEnd();
}

function endsInOpenComment(sql: string): boolean {
  const last = scanSql(sql).at(-1);
  return last?.kind === "comment" && last.text.startsWith("/*") && (last.text.length < 4 || !last.text.endsWith("*/"));
}

/** Stages one unit under `.forge/scratch/` and loads it, refusing one whose open comment would swallow the row that records it. @internal */
export async function applyRecordedSql(run: DbRunContext, home: Home, unit: RecordedUnit): Promise<void> {
  if (unit.record !== null && endsInOpenComment(unit.sql)) {
    throw new CliError(
      "invalid-args",
      `${unit.name} ends inside a block comment that is never closed, which would hide the row that records it — close the comment with \`*/\`; ${unit.name} was not run`,
    );
  }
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
