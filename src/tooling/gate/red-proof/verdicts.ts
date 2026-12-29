import { createFailure, createWarning } from "../finding";
import type { Finding } from "../types";
import { BASELINE_DEADLINE_MS } from "./judge";
import type { Alteration, JudgedAlteration, RedProofExemption } from "./types";

const SHOWN_CODE_LENGTH = 100;

function quote(code: string): string {
  const line = code.replace(/\s+/g, " ");
  return `\`${line.length > SHOWN_CODE_LENGTH ? `${line.slice(0, SHOWN_CODE_LENGTH)}…` : line}\``;
}

/** `alteration` in one line: where it is, the code, and what was done to it. @internal */
export function describeAlteration({ file, line, code, change }: Alteration): string {
  return `${file}:${line} ${quote(code)} ${change}`;
}

/** `count` of `noun`, the noun in the plural unless there is one. @internal */
export const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

const countOf = (text: string, part: string): number => (part.trim() === "" ? 0 : text.split(part).length - 1);

/** Whether `exemption` names the place that `alteration` alters in `source`. @internal */
export function isExempted(exemption: RedProofExemption, alteration: Alteration, source: string): boolean {
  const { file, code, within = code } = exemption;
  const at = source.indexOf(within) + within.indexOf(code);
  return file === alteration.file && code === alteration.code && alteration.start <= at && at < alteration.end;
}

/** A finding for each exemption that gives no reason or does not name exactly one place in its file. @internal */
export function validateExemptions(exempt: readonly RedProofExemption[], read: (file: string) => string | undefined): Finding[] {
  return exempt.flatMap(({ file, code, within = code, reason }) => {
    if (reason.trim() === "") return [createFailure(`the red-proof exemption of ${quote(code)} gives no reason`, { file })];
    const count = countOf(read(file) ?? "", within);
    if (count === 0)
      return [createFailure(`a red-proof exemption quotes ${quote(within)}, which the file does not hold — delete the entry`, { file })];
    if (count > 1)
      return [
        createFailure(`a red-proof exemption quotes ${quote(within)}, which the file holds ${count} times — quote a longer one in \`within\``, {
          file,
        }),
      ];
    if (countOf(within, code) === 1) return [];
    return [createFailure(`a red-proof exemption's \`within\` does not hold its \`code\` ${quote(code)} exactly once`, { file })];
  });
}

/** What an interrupt left untried. @internal */
export const describeInterrupt = (left: number, total: number): string => `interrupted with ${plural(left, "alteration")} of ${total} left to try`;

/** The findings that `judged` earns, unproved ones gathered into one warning. @internal */
export function validateVerdicts(judged: readonly JudgedAlteration[]): Finding[] {
  const findings: Finding[] = [];
  for (const { alteration, tests, loading, verdict } of judged) {
    const { file, line, code, change } = alteration;
    const at = { file, line };
    const which =
      tests.length < loading
        ? `none of the ${tests.length} nearest of ${loading} test files`
        : `none of the ${plural(tests.length, "test file")} that load it`;
    if (verdict === "survived")
      findings.push(
        createFailure(`no test fails with ${quote(code)} ${change}`, {
          ...at,
          detail: [
            `${which} noticed`,
            "add a test that fails without it, or exempt the code with a reason",
            ...(code.includes("\n") ? [code] : []),
          ],
        }),
      );
  }
  const broken = judged.filter(({ verdict }) => verdict === "broken").map(({ alteration }) => alteration.file);
  for (const file of new Set(broken)) {
    const count = broken.filter((other) => other === file).length;
    findings.push(
      createFailure(
        `the nearest tests fail, or run past ${BASELINE_DEADLINE_MS / 60_000} minutes, with nothing altered, so ${plural(count, "alteration")} cannot be proved`,
        { file },
      ),
    );
  }
  const left = judged.filter(({ verdict }) => verdict === "unreached");
  if (left.length > 0)
    findings.push(
      createFailure(describeInterrupt(left.length, judged.length), { detail: left.map(({ alteration }) => describeAlteration(alteration)) }),
    );
  const unproved = judged.filter(({ verdict }) => verdict === "unproved");
  if (unproved.length > 0)
    findings.push(
      createWarning(`${plural(unproved.length, "alteration")} not counted, each for the reason beside it`, {
        detail: unproved.map(
          ({ alteration }) => `${describeAlteration(alteration)}: ${alteration.unusable ?? "its module does not load, or its tests were killed"}`,
        ),
      }),
    );
  return findings;
}

/** One warning naming each of the `added` files, where only some forms of code are altered. @internal */
export function validateAdded(added: readonly string[]): Finding[] {
  if (added.length === 0) return [];
  return [
    createWarning(
      `only conditions, \`&&\` and \`||\` operands, throws, early returns and expression statements are altered in ${plural(added.length, "new file")}`,
      { detail: ["prove any other code that matters with `forge red-proof`", ...added] },
    ),
  ];
}
