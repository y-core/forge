import type {
  DelimiterConstruct,
  MarkdownExtensionBlock,
  MarkdownExtensionInline,
  MarkdownNode,
  MarkdownSyntax,
  MarkdownSyntaxDefinition,
} from "./types";

/** The longest window an inline construct may scan from its trigger. @internal */
export const MAX_CONSTRUCT_LENGTH = 1024;

/** The characters CommonMark and GFM give inline meaning to, line endings included. @internal */
export const CORE_SPECIAL = "\n\r\\`*_~[]!<&";

const MAX_CODE_UNIT = 0xffff;

const CORE_NODE_TYPES: Readonly<Record<Exclude<MarkdownNode["type"], (MarkdownExtensionInline | MarkdownExtensionBlock)["type"]>, true>> = {
  blockquote: true,
  break: true,
  code: true,
  definition: true,
  delete: true,
  emphasis: true,
  footnoteDefinition: true,
  footnoteReference: true,
  heading: true,
  image: true,
  imageReference: true,
  inlineCode: true,
  link: true,
  linkReference: true,
  list: true,
  listItem: true,
  paragraph: true,
  strong: true,
  table: true,
  tableCell: true,
  tableRow: true,
  text: true,
  thematicBreak: true,
};

function isDelimiterChar(char: number): boolean {
  return Number.isInteger(char) && char >= 0 && char <= MAX_CODE_UNIT && !CORE_SPECIAL.includes(String.fromCharCode(char));
}

function groupBy<T, K>(items: readonly T[], keysOf: (item: T) => readonly K[]): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    for (const key of keysOf(item)) {
      const group = groups.get(key);
      if (group === undefined) groups.set(key, [item]);
      else group.push(item);
    }
  }
  return groups;
}

/** Validates a syntax definition and indexes it for the engine; a malformed one throws, since it is a programming error. */
export function defineMarkdownSyntax(definition: MarkdownSyntaxDefinition): MarkdownSyntax {
  const inline = definition.inline ?? [];
  for (const construct of inline) {
    if (construct.triggers.length === 0) throw new Error(`defineMarkdownSyntax: \`${construct.name}\` has no trigger characters.`);
    if (!Number.isInteger(construct.maxLength) || construct.maxLength < 1 || construct.maxLength > MAX_CONSTRUCT_LENGTH)
      throw new Error(`defineMarkdownSyntax: \`${construct.name}\` needs an integer maxLength from 1 to ${MAX_CONSTRUCT_LENGTH}.`);
  }
  const triggers = groupBy(inline, (construct) => construct.triggers);
  const delimiters = new Map<number, MarkdownExtensionInline["type"]>();
  for (const { char, type } of definition.delimiters ?? []) {
    if (!isDelimiterChar(char))
      throw new Error(`defineMarkdownSyntax: delimiter character ${String(char)} must be one code unit CommonMark gives no meaning to.`);
    if (delimiters.has(char) || triggers.has(char))
      throw new Error(`defineMarkdownSyntax: delimiter character ${String.fromCharCode(char)} is already taken.`);
    if (Object.hasOwn(CORE_NODE_TYPES, type)) throw new Error(`defineMarkdownSyntax: delimiter type \`${type}\` names a core node type.`);
    delimiters.set(char, type);
  }
  return { triggers, delimiters, blocks: groupBy(definition.blocks ?? [], (transform) => [transform.type]) };
}

/** CommonMark and GFM with no extensions. @internal */
export const commonmark: MarkdownSyntax = defineMarkdownSyntax({});

/** The `==text==` highlight, an exact run of two `=` on the shared delimiter stack. */
export const HIGHLIGHT_DELIMITER: DelimiterConstruct = { char: 0x3d, type: "highlight" };
