import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { blankSourceLiterals, collectFiles, endOfString, findClosingBracket, isTestSource, unresolvedSourceEntries } from "./source-scan";
import type { MenuNamingCheckOptions } from "./types";

const isScannedSource = (name: string): boolean => (name.endsWith(".ts") || name.endsWith(".tsx")) && !isTestSource(name);

function endOfOpeningTag(source: string, from: number): number {
  for (let i = from; i < source.length; i++) {
    const char = source[i];
    if (char === "'" || char === '"' || char === "`") {
      const end = endOfString(source, i);
      if (end === -1) return -1;
      i = end - 1;
    } else if (char === "{") {
      const close = findClosingBracket(source, i);
      if (close === -1) return -1;
      i = close;
    } else if (char === ">") {
      return i;
    }
  }
  return -1;
}

const unreadableProps = Symbol("unreadable");

type Props = string | typeof unreadableProps;

function propsOf(source: string, at: number, from: number): Props | null {
  const open = source.slice(from).search(/\S/) + from;
  let end: number;
  if (source[at - 1] === "<") end = endOfOpeningTag(source, from);
  else if (source[open] === "(") end = findClosingBracket(source, open);
  else return null;
  if (end === -1) return unreadableProps;
  const span = source.slice(from, end);
  const children = blankSourceLiterals(span).search(/(?<![\w$-])children\s*[=:]/);
  return children === -1 ? span : span.slice(0, children);
}

function literalProp(props: string, name: string): string | null {
  return new RegExp(`(?<![\\w$-])${name}[=:]\\s*\\{?\\s*['"]([\\w-]+)['"]`).exec(props)?.[1] ?? null;
}

function occurrences(source: string, component: RegExp): Props[] {
  return [...source.matchAll(component)]
    .map((match) => propsOf(source, match.index ?? 0, (match.index ?? 0) + match[0].length))
    .filter((props): props is Props => props !== null);
}

function popups(source: string): Props[] {
  return occurrences(source, /(?<!\/)Menu\.Popup\b/g);
}

function triggeredPopups(source: string): string[] {
  return popups(source).filter((props): props is string => props !== unreadableProps && /\btriggered\b/.test(props));
}

/** Every popup id a `triggered` `Menu.Popup` in `source` claims a trigger for, literal ids only. @public */
export function findTriggeredPopupIds(source: string): string[] {
  return triggeredPopups(source)
    .map((props) => literalProp(props, "id"))
    .filter((id): id is string => id !== null);
}

/** What a source's menu triggers target: every literal id, and whether a trigger named an id, or a popup or trigger held props, the check cannot read. @public */
export function findTriggerTargets(source: string): { literal: Set<string>; opaque: boolean } {
  const targets = occurrences(source, /(?<!\/)Menu\.(?:Submenu)?Trigger\b/g).map((props) =>
    props === unreadableProps ? null : literalProp(props, "for"),
  );
  return {
    literal: new Set(targets.filter((target): target is string => target !== null)),
    opaque: targets.includes(null) || popups(source).includes(unreadableProps),
  };
}

/** Judges one source's `triggered` popups against the triggers rendered beside them. @public */
export function validateMenuNaming(file: string, source: string): Finding[] {
  const targets = findTriggerTargets(source);
  if (targets.opaque) return [];
  const orphans = findTriggeredPopupIds(source).filter((id) => !targets.literal.has(id));
  if (orphans.length === 0) return [];

  return [
    createFailure("Menu.Popup names itself after a trigger that is not there", {
      file,
      detail: orphans.map((id) => `\`triggered\` on id "${id}" — nothing in this file renders "${id}-trigger"; use \`label\` instead`),
    }),
  ];
}

/** Walk the configured sources and judge every `triggered` menu popup in them, refusing a run that judges none. @public */
export function checkMenuNaming(config: MenuNamingCheckOptions): CheckResult {
  const sources = config.sources ?? ["src"];
  const files = sources.flatMap((dir) => collectFiles(config.root, dir, isScannedSource)).map((file) => resolve(config.root, file));
  if (files.length === 0) return createEmptyScanResult(`\`${sources.join("`, `")}\` matched no module`, "menu-naming");
  const unresolved = unresolvedSourceEntries(config.root, sources);
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const sourcesByFile = files.map((file) => [relative(config.root, file), readFileSync(file, "utf-8")] as const);
  const judged = sourcesByFile
    .filter(([, source]) => !findTriggerTargets(source).opaque)
    .reduce((count, [, source]) => count + findTriggeredPopupIds(source).length, 0);
  if (judged === 0) {
    const present = sourcesByFile.reduce((count, [, source]) => count + triggeredPopups(source).length, 0);
    const what =
      present === 0
        ? "holds no `triggered` menu popup"
        : `holds ${present} \`triggered\` menu popup(s), none with a literal \`id\` and literal triggers the check can read`;
    return createEmptyScanResult(`\`${sources.join("`, `")}\` ${what}`, "menu-naming", "judged");
  }

  const findings = sourcesByFile.flatMap(([file, source]) => validateMenuNaming(file, source));

  if (findings.length > 0) {
    findings.push(createFailure("A `triggered` popup takes its accessible name from `${id}-trigger`, so something must render one."));
  }

  return createCheckResult(findings, `${judged} \`triggered\` menu popups across ${files.length} modules each pair with their trigger.`);
}
