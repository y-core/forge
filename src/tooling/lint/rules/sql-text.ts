import type { AstNode, SqlTagTracker, TemplateLiteralNode } from "../types.ts";

interface TaggedTemplateNode extends AstNode {
  tag: AstNode & { name?: string | undefined };
  quasi: TemplateLiteralNode;
}

interface NamedNode extends AstNode {
  name?: string | undefined;
}

interface ImportSpecifierNode extends AstNode {
  imported?: (NamedNode & { value?: unknown }) | undefined;
  local?: NamedNode | undefined;
}

const LEADING_NOISE = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/;

const isBareSql = (tag: AstNode | null | undefined): boolean => tag?.type === "Identifier" && (tag as NamedNode).name === "sql";

/** A tracker that starts from the bare `sql` and learns each alias and namespace import a file declares. @internal */
export function trackSqlTag(): SqlTagTracker {
  const aliases = new Set(["sql"]);
  const namespaces = new Set<string>();
  const isSqlTag = (tag: AstNode | null | undefined): boolean => {
    if (tag?.type === "Identifier") return aliases.has((tag as NamedNode).name ?? "");
    const member = tag as unknown as { object?: NamedNode; property?: NamedNode; computed?: boolean } | null | undefined;
    if (tag?.type !== "MemberExpression" || member?.computed === true || member?.property?.name !== "sql") return false;
    return member.object?.type === "Identifier" && namespaces.has(member.object.name ?? "");
  };
  return {
    ImportDeclaration(node) {
      for (const specifier of (node as unknown as { specifiers?: ImportSpecifierNode[] }).specifiers ?? []) {
        const local = specifier.local?.name;
        if (local === undefined) continue;
        const imported = specifier.imported?.name ?? specifier.imported?.value;
        if (specifier.type === "ImportSpecifier" && imported === "sql") aliases.add(local);
        if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(local);
      }
    },
    VariableDeclarator(node) {
      const { id, init } = node as unknown as { id?: AstNode & NamedNode; init?: AstNode | null };
      if (id?.type === "Identifier" && id.name !== undefined && isSqlTag(init)) aliases.add(id.name);
    },
    isSqlTag,
  };
}

/** The `sql` template's text with each interpolation read as `?`, its leading whitespace and comments dropped; `undefined` for any other tag. @internal */
export function sqlTemplateText(node: AstNode, isSqlTag: (tag: AstNode | null | undefined) => boolean = isBareSql): string | undefined {
  const tagged = node as TaggedTemplateNode;
  if (!isSqlTag(tagged.tag)) return undefined;
  return tagged.quasi.quasis
    .map((quasi) => quasi.value.cooked ?? quasi.value.raw)
    .join("?")
    .replace(LEADING_NOISE, "");
}

const STATEMENT_KEYWORD = /^(SELECT|INSERT|REPLACE|UPDATE|DELETE|VALUES)\b/i;

const PROSE = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;

const TRIGGER_OPEN = /^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i;

/** Each statement of `sql`, split at a `;` outside a string, quoted name, comment or trigger body, its leading whitespace and comments dropped. @internal */
export function sqlStatements(sql: string): string[] {
  const blanked = sql.replace(PROSE, (match) => " ".repeat(match.length));
  const statements: string[] = [];
  let statementStart = 0;
  let pieceStart = 0;
  let trigger = false;
  for (let at = 0; at <= blanked.length; at += 1) {
    if (at < blanked.length && blanked[at] !== ";") continue;
    // A trigger's body holds statements of its own, each ended by `;`, and the trigger ends at the `END` after them.
    if (!trigger && pieceStart === statementStart) trigger = TRIGGER_OPEN.test(blanked.slice(statementStart, at));
    const closesTrigger = /^\s*END\s*$/i.test(blanked.slice(pieceStart, at));
    pieceStart = at + 1;
    if (trigger && !closesTrigger && at < blanked.length) continue;
    trigger = false;
    const statement = sql.slice(statementStart, at).replace(LEADING_NOISE, "");
    if (statement.trim() !== "") statements.push(statement);
    statementStart = pieceStart;
  }
  return statements;
}

const AFTER_CTE_PART = /^\s*(,|AS\b)/i;

/** The statement's verb, reading past every common table expression of a `WITH` clause to the statement they feed; strings, quoted names and comments are blanked first. @internal */
export function sqlStatementVerb(sql: string): string | undefined {
  const text = sql.replace(PROSE, (match) => " ".repeat(match.length));
  if (!/^WITH\b/i.test(text)) return /^(\w+)/.exec(text)?.[1]?.toUpperCase();
  let depth = 0;
  for (let i = 4; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    if (text[i] !== ")") continue;
    depth -= 1;
    if (depth > 0) continue;
    const rest = text.slice(i + 1);
    if (!AFTER_CTE_PART.test(rest)) return STATEMENT_KEYWORD.exec(rest.trimStart())?.[1]?.toUpperCase();
  }
  return undefined;
}
