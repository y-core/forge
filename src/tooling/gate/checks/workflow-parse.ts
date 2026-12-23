import type { ShellLine, WorkflowLine } from "./types";

const PROSE_KEYS: ReadonlySet<string> = new Set(["name", "run-name", "description"]);
const BLOCK_HEADER = /^\s*(?:[&!]\S+\s+)*([|>])[-+\d]*\s*$/;

interface Located {
  line: number;
  literal: boolean;
}

function parseYaml(text: string): unknown {
  // Reached through `globalThis`, since forge's `bun` module stub declares no `YAML`.
  const { Bun } = globalThis as unknown as { Bun: { YAML: { parse(text: string): unknown } } };
  return Bun.YAML.parse(text);
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function createKeyLocator(text: string): (key: string) => Located {
  const lines = text.split("\n").map((line) => line.replace(/(?:^|\s)#.*$/, ""));
  let row = 0;
  let column = 0;
  return (key) => {
    const pattern = new RegExp(`(^|[\\s{,[])(["']?)${escapePattern(key)}\\2\\s*:(?=\\s|$)`);
    for (let at = row; at < lines.length; at++) {
      const from = at === row ? column : 0;
      const match = pattern.exec((lines[at] ?? "").slice(from));
      if (match === null) continue;
      const keyColumn = from + match.index + (match[1]?.length ?? 0);
      const rest = (lines[at] ?? "").slice(from + match.index + match[0].length);
      const block = BLOCK_HEADER.exec(rest)?.[1];
      row = at;
      column = from + match.index + match[0].length;
      if (block !== undefined) {
        const next = lines.findIndex((line, i) => i > at && line.trim() !== "" && line.search(/\S/) <= keyColumn);
        row = next === -1 ? lines.length : next;
        column = 0;
      }
      return { line: at + 1, literal: block === "|" };
    }
    return { line: row + 1, literal: false };
  };
}

/** Splits shell text into its command lines, joining each line a backslash continues and leaving blank ones out. */
export function readShellLines(text: string): ShellLine[] {
  const lines = text.split("\n");
  const read: ShellLine[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = at + 1;
    let command = lines[at] ?? "";
    while (command.trimEnd().endsWith("\\") && at + 1 < lines.length) command = `${command.trimEnd().slice(0, -1)} ${(lines[++at] ?? "").trim()}`;
    if (command.trim() !== "") read.push({ command, line });
  }
  return read;
}

/** Reads the value of every key and list item of a workflow or action file but its names and descriptions, one entry a shell line, with the line it starts on. Throws on text that is not YAML. */
export function parseWorkflowLines(text: string): WorkflowLine[] {
  const locate = createKeyLocator(text);
  const seen = new Set<object>();
  const visit = (key: string, value: unknown, at: Located): WorkflowLine[] => {
    if (typeof value === "string") {
      if (PROSE_KEYS.has(key)) return [];
      return readShellLines(value).map(({ command, line }) => ({ key, command, line: at.literal ? at.line + line : at.line }));
    }
    if (typeof value !== "object" || value === null || seen.has(value)) return [];
    seen.add(value);
    if (Array.isArray(value)) return value.flatMap((item) => visit(key, item, at));
    return Object.entries(value).flatMap(([name, item]) => visit(name, item, locate(name)));
  };
  return visit("", parseYaml(text), { line: 1, literal: false });
}
