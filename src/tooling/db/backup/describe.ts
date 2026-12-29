import type { D1BackupHazard, D1BackupSidecar } from "../../../storage/backup/types";
import { D1_LIMITS } from "../../../storage/db/limits";
import type { D1RestoreReport, ResetPlan } from "./types";

/** What one hazard means for a restore, led by the table or column it is in. @internal */
export function describeHazard(hazard: D1BackupHazard): string {
  const at = hazard.column === null ? hazard.table : `${hazard.table}.${hazard.column}`;
  switch (hazard.kind) {
    case "escape":
      return `${at}: ${hazard.count} text value(s) holding a real newline or carriage return beside the two characters \\n or \\r, which D1's dumper turns into a newline or carriage return too`;
    case "integer":
      return `${at}: ${hazard.count} integer(s) past ±2^53, which D1's dumper rounds`;
    case "real":
      return `${at}: ${hazard.count} REAL(s) with no fraction in a column without REAL affinity, which D1's dumper restores as INTEGER`;
    case "oversized":
      return `${at}: ${hazard.count} row(s) whose INSERT is over D1's ${D1_LIMITS.statementBytes}-byte statement limit, so a restore of this dump should fail`;
    case "unscanned":
      return `${at}: not scanned for hazards, because the scan failed`;
  }
}

/** The lines `forge db backup` prints for a stored dump, its hazards last. @internal */
export function describeSidecar(sidecar: D1BackupSidecar): string[] {
  const rows = Object.entries(sidecar.rows).map(([table, count]) => `${table} ${count}`);
  const lines = [
    `✓ ${sidecar.key}`,
    `  ${sidecar.size} bytes at bookmark ${sidecar.bookmark}, migration head ${sidecar.migrationHead ?? "none"}`,
    `  rows: ${rows.join(", ") || "none"}`,
  ];
  if (sidecar.hazards.length === 0) return lines;
  const timeTravel = sidecar.bookmark.startsWith("local-")
    ? "local D1 keeps no Time Travel, so no exact restore exists"
    : `forge db bookmark restore --bookmark ${sidecar.bookmark} restores them exactly while Time Travel keeps that bookmark`;
  const unpruned = sidecar.hazards.some((hazard) => hazard.kind === "oversized")
    ? ["  ! `--keep` prunes nothing on a run whose dump may not restore"]
    : [];
  return [
    ...lines,
    ...sidecar.hazards.map((hazard) => `  ! ${describeHazard(hazard)}`),
    `  ! the dump will not reproduce these — ${timeTravel}`,
    ...unpruned,
  ];
}

/** What a reset's confirmation says of the rows it removes: their dump, and each value that dump will not bring back. @internal */
export function describeResetPlan({ rows, backedUpBy, hazards }: ResetPlan): string {
  if (backedUpBy === null) return `${rows} row(s), no dump relied on`;
  const held = `${rows} row(s), backed up by ${backedUpBy}`;
  return hazards.length === 0
    ? held
    : [`${held}, which will not reproduce:`, ...hazards.map((hazard) => `  ! ${describeHazard(hazard)}`)].join("\n");
}

/** The lines `forge db restore --from` prints for a restore, each mismatch last. @internal */
export function describeRestore(report: D1RestoreReport): string[] {
  const head = `${report.key} into ${report.name} (${report.databaseId})${report.bookmark === null ? "" : ` at bookmark ${report.bookmark}`}`;
  if (report.mismatches.length === 0) return [`✓ restored ${head}`, "  it holds what the dump's sidecar recorded"];
  return [`✗ restored ${head}, but it differs from the dump's sidecar:`, ...report.mismatches.map((mismatch) => `  ! ${mismatch}`)];
}
