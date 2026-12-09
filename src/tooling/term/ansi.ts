/** The `ESC` byte that opens every escape sequence forge emits. @public */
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

const RE_ANSI = new RegExp(ANSI_PATTERN, "g");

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

// oxlint-disable-next-line no-control-regex -- matching the control characters is the point
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Spells every control character but tab and newline as a visible `\uXXXX`, so text from outside forge cannot drive the terminal it prints to. @public */
export function escapeControls(text: string): string {
  return text.replace(CONTROL, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
