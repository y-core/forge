import { readFileSync } from "node:fs";

import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { CliError } from "../../cli/errors";
import { countComments, formatPath } from "../../cli/jsonc";
import { applyJsoncEdits } from "../../cli/jsonc-edit";
import type { JsoncEdit } from "../../cli/types";
import type { WranglerConfig } from "../types";
import { writeFileAtomic } from "../write-atomic";
import { diffConfig } from "./diff";
import { decodeWranglerSource } from "./parse";
import type { ConfigDiff, LoadedWranglerConfig, PreparedConfigWrite, WriteOutcome } from "./types";

function describeUnsupported(diffs: ConfigDiff[]): string[] {
  return diffs
    .filter((d): d is Extract<ConfigDiff, { kind: "unsupported" }> => d.kind === "unsupported")
    .map((d) => `${formatPath(d.path)} (${d.reason})`);
}

function planSplice(loaded: LoadedWranglerConfig, updated: WranglerConfig): Result<PreparedConfigWrite, string[]> {
  const diffs = diffConfig(loaded.config, updated);
  if (diffs.length === 0) return ok({ path: loaded.path, source: loaded.source, text: loaded.source, edits: 0 });

  const unsupported = describeUnsupported(diffs);
  if (unsupported.length > 0) return err(unsupported);
  const edits: JsoncEdit[] = diffs
    .filter((d): d is Extract<ConfigDiff, { kind: "set" }> => d.kind === "set")
    .map((d) => ({ path: d.path, value: d.value }));

  const spliced = applyJsoncEdits(loaded.source, edits);
  if (!spliced.ok) return err([spliced.error.message]);
  return ok({ path: loaded.path, source: loaded.source, text: spliced.data, edits: edits.length });
}

function verified(loaded: LoadedWranglerConfig, updated: WranglerConfig, planned: PreparedConfigWrite): Result<PreparedConfigWrite, CliError> {
  const verification = planned.edits === 0 ? null : verify(planned.text, updated);
  if (verification === null) return ok(planned);
  return err(
    new CliError(
      "invalid-args",
      `Refusing to write ${loaded.path}: the edited config did not reproduce the expected result (${verification}). ` +
        "This is a bug in forge's config writer, not something --force can fix. The file is unchanged.",
    ),
  );
}

const HAND_EDIT_REMEDY = "Make this change in the file by hand, then re-run.";
const FORCE_REMEDY = "Re-run without --commit to inspect the plan, or with --commit --force to rewrite anyway.";

/** Splices and verifies a config change without writing it, refusing one that would need the whole file rewritten. @internal */
export function prepareWranglerConfigWrite(
  loaded: LoadedWranglerConfig,
  updated: WranglerConfig,
  remedy: string = HAND_EDIT_REMEDY,
): Result<PreparedConfigWrite, CliError> {
  const planned = planSplice(loaded, updated);
  if (!planned.ok) return err(refusal(loaded, planned.error, countComments(loaded.source), remedy));
  return verified(loaded, updated, planned.data);
}

function replaceUnchanged(path: string, source: string, text: string): CliError | null {
  if (readFileSync(path, "utf-8") !== source) {
    return new CliError(
      "invalid-args",
      `Refusing to write ${path}: it changed after this command read it, and writing now would undo that change. The file is as you left it; run the command again.`,
    );
  }
  writeFileAtomic(path, text, "preserve");
  return null;
}

/** Writes a prepared config change atomically, or nothing when it holds no edit, refusing a file that changed since it was read. @internal */
export function commitWranglerConfigWrite(prepared: PreparedConfigWrite): Result<WriteOutcome, CliError> {
  if (prepared.edits === 0) return ok({ path: prepared.path, written: false, edits: 0 });
  const refused = replaceUnchanged(prepared.path, prepared.source, prepared.text);
  return refused === null ? ok({ path: prepared.path, written: true, edits: prepared.edits }) : err(refused);
}

/** Writes resolved IDs back into the config, preserving every byte the change does not touch. @internal */
export function writeWranglerConfig(
  loaded: LoadedWranglerConfig,
  updated: WranglerConfig,
  options: { force?: boolean } = {},
): Result<WriteOutcome, CliError> {
  if (!options.force) {
    const prepared = prepareWranglerConfigWrite(loaded, updated, FORCE_REMEDY);
    return prepared.ok ? commitWranglerConfigWrite(prepared.data) : prepared;
  }
  const planned = planSplice(loaded, updated);
  if (!planned.ok) return forceRewrite(loaded, updated, countComments(loaded.source), planned.error);
  const prepared = verified(loaded, updated, planned.data);
  return prepared.ok ? commitWranglerConfigWrite(prepared.data) : prepared;
}

function verify(text: string, expected: WranglerConfig): string | null {
  let reparsed: unknown;
  try {
    reparsed = decodeWranglerSource(text, "<edited config>");
  } catch (e) {
    return `the result no longer parses — ${(e as Error).message}`;
  }
  const residual = diffConfig(reparsed, expected);
  const first = residual[0];
  if (first === undefined) return null;
  return `${residual.length} difference(s) remain, first at ${formatPath(first.path)}`;
}

function refusal(loaded: LoadedWranglerConfig, reasons: string[], comments: number, remedy: string): CliError {
  const atRisk =
    comments > 0 ? `${comments} comment${comments === 1 ? "" : "s"} in that file would be lost` : "the file's formatting would be rewritten";

  return new CliError(
    "invalid-args",
    [
      `Refusing to write ${loaded.path}: this change cannot be made without rewriting the whole file.`,
      `  ${reasons.join("\n  ")}`,
      `${atRisk}. ${remedy}`,
    ].join("\n"),
  );
}

function forceRewrite(
  loaded: LoadedWranglerConfig,
  updated: WranglerConfig,
  comments: number,
  unsupported: string[],
): Result<WriteOutcome, CliError> {
  const refused = replaceUnchanged(loaded.path, loaded.source, `${JSON.stringify(updated, null, 2)}\n`);
  return refused === null ? ok({ path: loaded.path, written: true, edits: 0, lost: { comments, unsupported } }) : err(refused);
}
