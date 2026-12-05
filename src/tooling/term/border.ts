import type { BorderSlot, BorderStyle } from "./types";

const SKIP: BorderSlot = { char: "", width: 0 };

function slot(char: string): BorderSlot {
  return { char, width: 1 };
}

function style(chars: Record<keyof BorderStyle, string>): BorderStyle {
  const built = {} as Record<keyof BorderStyle, BorderSlot>;
  for (const [name, char] of Object.entries(chars)) {
    built[name as keyof BorderStyle] = char === "" ? SKIP : slot(char);
  }
  return built;
}

/** The border presets `renderGrid` accepts. @public */
export const BORDERS: Readonly<Record<"none" | "ascii" | "single" | "markdown", BorderStyle>> = Object.freeze({
  /** No rules and no verticals — columns separated by the grid's `gap`. */
  none: style({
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
  ascii: style({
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
  single: style({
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
  markdown: style({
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
