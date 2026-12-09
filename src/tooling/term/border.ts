import type { BorderSlot, BorderStyle } from "./types";

function createSlot(char: string): BorderSlot {
  return Object.freeze({ char, width: char === "" ? 0 : 1 });
}

function createStyle(chars: Record<keyof BorderStyle, string>): BorderStyle {
  const built = {} as Record<keyof BorderStyle, BorderSlot>;
  for (const [name, char] of Object.entries(chars)) built[name as keyof BorderStyle] = createSlot(char);
  return Object.freeze(built);
}

/** The border presets `renderGrid` accepts. @public */
export const BORDERS: Readonly<Record<"none" | "ascii" | "single" | "markdown", BorderStyle>> = Object.freeze({
  /** No rules and no verticals — columns separated by the grid's `gap`. */
  none: createStyle({
    topLeft: "",
    topBody: "",
    topJoin: "",
    topRight: "",
    joinLeft: "",
    joinBody: "",
    joinJoin: "",
    joinRight: "",
    bodyLeft: "",
    bodyJoin: "",
    bodyRight: "",
    bottomLeft: "",
    bottomBody: "",
    bottomJoin: "",
    bottomRight: "",
  }),
  /** A fully boxed grid in characters every terminal has. */
  ascii: createStyle({
    topLeft: "+",
    topBody: "-",
    topJoin: "+",
    topRight: "+",
    joinLeft: "+",
    joinBody: "-",
    joinJoin: "+",
    joinRight: "+",
    bodyLeft: "|",
    bodyJoin: "|",
    bodyRight: "|",
    bottomLeft: "+",
    bottomBody: "-",
    bottomJoin: "+",
    bottomRight: "+",
  }),
  /** A fully boxed grid in single-line box-drawing characters — what `forge cf sync` prints. */
  single: createStyle({
    topLeft: "┌",
    topBody: "─",
    topJoin: "┬",
    topRight: "┐",
    joinLeft: "├",
    joinBody: "─",
    joinJoin: "┼",
    joinRight: "┤",
    bodyLeft: "│",
    bodyJoin: "│",
    bodyRight: "│",
    bottomLeft: "└",
    bottomBody: "─",
    bottomJoin: "┴",
    bottomRight: "┘",
  }),
  /** Pipes and one rule under the header, with no line above or below — a Markdown table. */
  markdown: createStyle({
    topLeft: "",
    topBody: "",
    topJoin: "",
    topRight: "",
    joinLeft: "|",
    joinBody: "-",
    joinJoin: "|",
    joinRight: "|",
    bodyLeft: "|",
    bodyJoin: "|",
    bodyRight: "|",
    bottomLeft: "",
    bottomBody: "",
    bottomJoin: "",
    bottomRight: "",
  }),
});
