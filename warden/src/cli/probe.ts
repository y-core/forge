import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { addCommand, createCommand } from "../../../src/tooling/cli/command";
import { CliError } from "../../../src/tooling/cli/errors";
import type { CommandBase } from "../../../src/tooling/cli/types";
import { type DependencyOptions, dependencyRootOf } from "../corpus/dependency";
import { discover } from "../corpus/source";
import { duplicatePairs } from "../gate/duplicates";
import { build } from "../index/build";
import { openDatabase } from "../index/db";
import { packageNameOf, resolveRepoRoot } from "../paths";
import { ruleStatements } from "../rules/render";
import { aliasesFor } from "../search/aliases";
import { bridgeFrequency } from "../search/coverage";
import { resolveKind } from "../sync/kind";
import type { Tree } from "../types";
import { canonVersion } from "../version";
import { KIND_FLAG, ROOT_FLAG } from "./flags";

/** What one probe measures. @public */
export interface ProbeOptions extends DependencyOptions {
  root: string;
  kind: Tree;
  canonRoot?: string;
  docsDir?: string;
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : `${value}${" ".repeat(width - value.length)}`;
}

/** Builds the corpus into a scratch database and reports its counts, gloss-less rules, dead bridges and duplicate pairs. @public */
export function probe(options: ProbeOptions): string {
  const dependencyRoot = dependencyRootOf(options, options.root);
  const sources = discover(options.root, options.kind, {
    ...(options.canonRoot === undefined ? {} : { canonRoot: options.canonRoot }),
    ...(options.docsDir === undefined ? {} : { docsDir: options.docsDir }),
    ...(dependencyRoot === undefined ? {} : { dependencyRoot }),
  });
  if (sources.length === 0) throw new CliError("invalid-args", "discovery found no document to index — the corpus roots are wrong");

  // The table this repository's tree earns, exactly as `openIndex` and the gate resolve it.
  const aliases = aliasesFor(options.kind);
  const scratch = mkdtempSync(resolve(tmpdir(), "warden-probe-"));
  const db = openDatabase(resolve(scratch, "probe.sqlite"));
  const lines: string[] = [];
  try {
    const statements = ruleStatements({ root: options.root, kind: options.kind, ...(dependencyRoot === undefined ? {} : { dependencyRoot }) });
    const report = build(db, sources, canonVersion(), packageNameOf(options.root), statements);

    lines.push(`# probe ${options.root} (${options.kind})`, "");
    lines.push("## corpora");
    const counts = db
      .query<{ corpus: string; documents: number; chunks: number }, []>(
        `SELECT source.corpus AS corpus, count(DISTINCT source.id) AS documents, count(chunk.id) AS chunks
         FROM source LEFT JOIN chunk ON chunk.source_id = source.id GROUP BY source.corpus ORDER BY source.corpus`,
      )
      .all();
    for (const row of counts) lines.push(`${pad(row.corpus, 12)}${pad(String(row.documents), 5)} documents  ${row.chunks} chunks`);
    lines.push(`${pad("total", 12)}${pad(String(report.documents), 5)} documents  ${report.chunks} chunks  ${report.relations} relations`);
    lines.push("");

    lines.push("## rules");
    const glossless = db
      .query<{ id: string; rules: string }, []>("SELECT id, rules FROM chunk WHERE searchable = 1 AND gloss = '' AND rules <> '' ORDER BY id")
      .all();
    for (const row of glossless) lines.push(`${pad(String(row.rules.split(/\s+/).length), 4)}${pad(row.id, 56)} ${row.rules}`);
    lines.push(`${glossless.length} gloss-less chunks carry rules`);
    lines.push("");

    lines.push("## dead bridges");
    for (const [term, targets] of aliases) {
      for (const target of targets) if (bridgeFrequency(db, target) === 0) lines.push(`${term} -> ${target}`);
    }
    lines.push("");

    lines.push("## duplicates");
    const pairs = duplicatePairs({
      root: options.root,
      kind: options.kind,
      ...(options.canonRoot === undefined ? {} : { canonRoot: options.canonRoot }),
      ...(options.docsDir === undefined ? {} : { docsDir: options.docsDir }),
      ...(dependencyRoot === undefined ? {} : { dependencyRoot }),
    });
    for (const pair of pairs) lines.push(`k${pair.klass} ${pair.score.toFixed(3)}  ${pair.a}  ${pair.b}`);
    lines.push(`${pairs.length} pairs`);
  } finally {
    db.close();
    rmSync(scratch, { recursive: true, force: true });
  }
  return `${lines.join("\n")}\n`;
}

/** Builds the `warden probe` command — the diffable measurement one stage is judged against. @public */
export function createProbeCommand(parent: CommandBase): void {
  addCommand(
    parent,
    createCommand({
      name: "probe",
      description: "Measure the corpus over a scratch index — its counts, gloss-less rules, dead bridges and duplicates — as one diffable block",
      flags: {
        root: ROOT_FLAG,
        kind: KIND_FLAG,
        dependency: { type: "boolean", description: "Also index the installed library's consumer-facing documents" },
      },
      run: (_args, flags) => {
        const root = resolveRepoRoot(flags.root);
        process.stdout.write(probe({ root, kind: resolveKind(root, flags.kind), dependency: flags.dependency === true }));
      },
    }),
  );
}
