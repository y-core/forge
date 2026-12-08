/** `ESC` — the byte every escape sequence forge emits opens with. @public */
export const ESC = "\u001B";

/** The single-byte `CSI`, an alternative opener some terminals still emit. @public */
export const CSI = "\u009B";

/** One escape sequence as a pattern string: a CSI/SGR sequence, an OSC such as an OSC 8 link up to its `BEL` or `ESC \`, or a DCS, SOS, PM or APC string up to its `ESC \`, either running to the next `ESC` or the end when unterminated. @internal */
export const ANSI_PATTERN =
  "[\\u001B\\u009B][[()#;?]{0,10}(?:\\d{1,4}(?:;\\d{0,4})*)?[0-9A-ORZcf-nqry=><]" +
  "|\\u001B\\][^\\u0007\\u001B]*(?:\\u0007|\\u001B\\\\|(?=\\u001B)|$)" +
  "|\\u001B[PX^_][^\\u001B]*(?:\\u001B\\\\|(?=\\u001B)|$)";

/** An SGR sequence alone — the subset that changes how following text is drawn — with its parameters captured. @internal */
export const SGR_PATTERN = "\\u001B\\[([0-9;]*)m";

/** The compiled pattern, carrying `g` so `stripAnsi` replaces every occurrence — replace with it, never scan. @public */
export const RE_ANSI: RegExp = new RegExp(ANSI_PATTERN, "g");

/** The SGR sequence that closes every open style. @internal */
export const RESET = `${ESC}[0m`;

/** Whether the string contains anything the width scanner would have to skip. @public */
export function hasAnsi(input: string): boolean {
  return input.includes(ESC) || input.includes(CSI);
}

/** Removes every escape sequence, leaving the text a terminal would actually show. @public */
export function stripAnsi(input: string): string {
  return hasAnsi(input) ? input.replace(RE_ANSI, "") : input;
}
