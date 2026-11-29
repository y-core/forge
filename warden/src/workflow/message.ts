import { gitWithInput } from "./git";

const LEDGER_ID = /\b(?:bug|feat|chore|spike|decision)-\d{6}-\d+\b/;

// A path with a directory, or a bare file name whose extension opens with a letter, so `v0.9.0` and `e.g.` are not read as files.
const PATH_TOKEN = /^(?:[\w.@-]+\/)+[\w.@*-]*$|^[\w@-][\w.@-]*\.[A-Za-z][A-Za-z0-9]{0,7}$/;

function listsFiles(line: string): boolean {
  const tokens = line
    .replace(/^\s*[-*+]\s+/, "")
    .replaceAll("`", "")
    .split(/[\s,]+/)
    .filter((token) => token !== "");
  return tokens.length > 0 && tokens.every((token) => PATH_TOKEN.test(token));
}

/** What a commit message carries that the ledger or git already records — a ledger id, a trailer git reads, a line naming only files — or undefined. @internal */
export function commitMessageFault(cwd: string, message: string): string | undefined {
  const id = LEDGER_ID.exec(message);
  if (id !== null) return `names the ledger id \`${id[0]}\``;
  const trailers = gitWithInput(cwd, message.endsWith("\n") ? message : `${message}\n`, "interpret-trailers", "--parse");
  if (!trailers.ok) return `could not be read for trailers: ${trailers.error}`;
  if (trailers.data !== "") return `ends in the trailer \`${trailers.data.split("\n")[0] ?? ""}\``;
  const listed = message.split("\n").find(listsFiles);
  return listed === undefined ? undefined : `lists files — \`${listed.trim()}\``;
}

/** The refusal a script answers for a faulty message, naming what to drop. @internal */
export function refuseMessage(fault: string): string {
  return `the commit message ${fault} — the ledger records the work and git the files, so drop it from the message`;
}
