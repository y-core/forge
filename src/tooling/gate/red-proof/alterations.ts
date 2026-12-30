import { createRequire } from "node:module";

import type { ChangedBlock } from "../../cli/types";
import type { Alteration, OxcModule, SyntaxNode } from "./types";

// Forge's shipped stub declares no `Transpiler`.
const { Transpiler } = createRequire(import.meta.url)("bun") as {
  Transpiler: new (options: { loader: "ts" | "tsx" }) => { transformSync(source: string): string };
};

const REMOVED = "the step does not put removed code back";

const LOOPS = new Set(["WhileStatement", "DoWhileStatement", "ForStatement"]);

// The TypeScript nodes whose names count as uses; any other `TS` node is passed over, a namespace included.
const RUNTIME_TS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSInstantiationExpression",
  "TSTypeAssertion",
  "TSExportAssignment",
  "TSParameterProperty",
]);

type Edit = Pick<Alteration, "start" | "end" | "text" | "change"> &
  Partial<Pick<Alteration, "code" | "unusable" | "coveredBy">> & { quoted?: SyntaxNode };

function isNode(value: unknown): value is SyntaxNode {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";
}

function childrenOf(node: SyntaxNode): { field: string; child: SyntaxNode }[] {
  return Object.entries(node).flatMap(([field, value]) =>
    (Array.isArray(value) ? value : [value]).filter(isNode).map((child) => ({ field, child })),
  );
}

function isPassedOver(node: SyntaxNode): boolean {
  return node.type.startsWith("TS") && !RUNTIME_TS.has(node.type);
}

function operandsOf(node: SyntaxNode): SyntaxNode[] {
  const left = node.left as SyntaxNode;
  return [...(left.operator === node.operator ? operandsOf(left) : [left]), node.right as SyntaxNode];
}

function mixesOperators(node: SyntaxNode, operator: unknown): boolean {
  const isMixed = node.type === "LogicalExpression" && node.operator !== operator;
  return isMixed || childrenOf(node).some(({ child }) => mixesOperators(child, operator));
}

function dropOf(operands: readonly SyntaxNode[], index: number): Pick<Alteration, "start" | "end"> {
  const [first, second] = operands as [SyntaxNode, SyntaxNode];
  const [before, operand] = [operands[index - 1], operands[index] as SyntaxNode];
  return before === undefined ? { start: first.start, end: second.start } : { start: before.end, end: operand.end };
}

function coverOf(test: SyntaxNode, operator: "&&" | "||"): Pick<Alteration, "coveredBy"> {
  if (test.operator !== operator || mixesOperators(test, operator)) return {};
  const operands = operandsOf(test);
  // Only the last: dropping an earlier one can throw, which a test notices for another reason.
  return { coveredBy: dropOf(operands, operands.length - 1).start };
}

function isSuperCall(node: SyntaxNode): boolean {
  const { expression } = node as { expression?: SyntaxNode };
  return expression?.type === "CallExpression" && (expression.callee as SyntaxNode).type === "Super";
}

function isDeletable(node: SyntaxNode, parents: readonly SyntaxNode[]): boolean {
  if (node.type === "ThrowStatement") return true;
  // A `return` in a function's own body is its result; one nested deeper leaves early.
  if (node.type === "ReturnStatement") return !/Function/.test(parents.at(-2)?.type ?? "");
  return node.type === "ExpressionStatement" && typeof node.directive !== "string" && !isSuperCall(node);
}

function soleGuardOf(parents: readonly SyntaxNode[]): SyntaxNode | undefined {
  const [outer, inner] = parents.slice(-2);
  const holder = inner?.type === "BlockStatement" && (inner.body as unknown[]).length === 1 ? outer : inner;
  // Forcing the condition of an `if` that holds one statement already deletes that statement.
  return holder?.type === "IfStatement" && holder.alternate === null ? (holder.test as SyntaxNode) : undefined;
}

function findEdits(program: SyntaxNode, isChanged: (start: number, end: number) => boolean, isChangedAt: (at: number) => boolean): Edit[] {
  const edits: Edit[] = [];

  const visit = (node: SyntaxNode, parents: readonly SyntaxNode[]): void => {
    const test = node.type === "IfStatement" || node.type === "ConditionalExpression" || LOOPS.has(node.type) ? node.test : undefined;
    if (isNode(test) && test.type !== "Literal" && isChanged(test.start, test.end)) {
      const { start, end } = test;
      const isLoop = LOOPS.has(node.type);
      if (!isLoop) edits.push({ start, end, text: "true", change: "forced to true", ...coverOf(test, "&&") });
      edits.push({ start, end, text: "false", change: "forced to false", ...(isLoop ? {} : coverOf(test, "||")) });
    }

    if (node.operator === "&&" || node.operator === "||") {
      const operands = operandsOf(node);
      for (const [index, operand] of operands.entries()) {
        if (!isChanged(operand.start, operand.end)) continue;
        edits.push({ ...dropOf(operands, index), text: "", change: `dropped from its \`${node.operator}\``, quoted: operand });
      }
    }

    const guard = soleGuardOf(parents);
    const isForced = guard !== undefined && isChanged(guard.start, guard.end);
    if (isDeletable(node, parents) && isChangedAt(node.start) && !isForced)
      edits.push({ start: node.start, end: node.end, text: ";", change: "deleted" });

    for (const { child } of childrenOf(node)) visit(child, [...parents, node]);
  };

  visit(program, []);
  return edits;
}

function collectNames(program: SyntaxNode): { bound: Set<string>; used: Set<string> } {
  const bound = new Set<string>();
  const used = new Set<string>();

  const bind = (pattern: unknown): void => {
    if (!isNode(pattern)) return;
    if (pattern.type === "Identifier") bound.add(pattern.name as string);
    else if (pattern.type === "ObjectPattern") {
      for (const property of pattern.properties as SyntaxNode[]) {
        bind(property.type === "RestElement" ? property : property.value);
      }
    } else if (pattern.type === "ArrayPattern") for (const element of pattern.elements as unknown[]) bind(element);
    else if (pattern.type === "RestElement") bind(pattern.argument);
    else if (pattern.type === "TSParameterProperty") bind(pattern.parameter);
    else bind(pattern.left);
  };

  const visit = (node: SyntaxNode): void => {
    if (node.type === "TSEnumDeclaration") return bind(node.id);
    if (isPassedOver(node) || node.type === "MetaProperty") return;
    if (node.type === "Identifier") return void used.add(node.name as string);
    if (node.type === "JSXOpeningElement") {
      const name = String((node.name as SyntaxNode).name);
      if (/^[A-Z]/.test(name)) used.add(name);
    }
    if (node.type.startsWith("Import") && isNode(node.local)) return bind(node.local);
    if (node.type.startsWith("Export") && isNode(node.source)) return;
    for (const binding of [node.id, node.param, ...(Array.isArray(node.params) ? node.params : [])]) bind(binding);
    const named = "key" in node ? "key" : "property";
    for (const { field, child } of childrenOf(node)) {
      if (field === "label" || field === "exported") continue;
      if (field === named && node.computed !== true) continue;
      visit(child);
    }
  };

  visit(program);
  return { bound, used };
}

function findUndeclared(program: SyntaxNode, original: SyntaxNode): string[] {
  const free = (names: { bound: Set<string>; used: Set<string> }): string[] => [...names.used].filter((name) => !names.bound.has(name));
  const known = new Set(free(collectNames(original)));
  return free(collectNames(program)).filter((name) => !known.has(name) && !(name in globalThis));
}

function createTranspile(file: string): (source: string) => string | undefined {
  const transpiler = new Transpiler({ loader: file.endsWith(".tsx") ? "tsx" : "ts" });
  return (source) => {
    let output: string | undefined;
    try {
      output = transpiler.transformSync(source);
    } catch {
      // The parser accepts what only binding refuses, such as one name declared twice.
    }
    return output;
  };
}

function mapLines(source: string): { rangeOf(block: ChangedBlock): { start: number; end: number }; lineOf(at: number): number } {
  const starts = [0];
  for (let at = source.indexOf("\n"); at >= 0; at = source.indexOf("\n", at + 1)) starts.push(at + 1);
  const offsetOf = (line: number): number => starts[line - 1] ?? source.length;
  return {
    rangeOf: ({ line, count }) => {
      const first = count === 0 ? line + 1 : line;
      return { start: offsetOf(first), end: offsetOf(first + count) };
    },
    lineOf: (at) => starts.findLastIndex((start) => start <= at) + 1,
  };
}

function isLinkage(program: SyntaxNode, start: number, end: number): boolean {
  return (program.body as SyntaxNode[]).every((node) => node.start >= end || node.end <= start || isNode(node.source));
}

/** What `source` compiles to without its imports and re-exports: empty where only types and comments are left, and `undefined` where it does not compile. @internal */
export function runtimeOf(oxc: OxcModule, file: string, source: string): string | undefined {
  const output = createTranspile(file)(source);
  if (output === undefined) return undefined;
  const { program } = oxc.parseSync("output.js", output);
  return (program.body as SyntaxNode[]).flatMap((node) => (isNode(node.source) ? [] : [output.slice(node.start, node.end)])).join("\n");
}

/** Every alteration of `source` its changed lines call for, one replacement each; `blocks` is `null` for a file `HEAD` does not hold, whose every line is changed. @internal */
export function findAlterations(oxc: OxcModule, file: string, source: string, blocks: readonly ChangedBlock[] | null): Alteration[] {
  const parsed = oxc.parseSync(file, source);
  if (parsed.errors.length > 0) throw new Error(`oxc-parser cannot parse ${file}`);

  const { rangeOf, lineOf } = mapLines(source);
  const spans = blocks?.map((block) => ({ ...rangeOf(block), old: block.old }));
  const isChanged = (start: number, end: number): boolean => spans?.some((span) => start < span.end && end > span.start) ?? true;

  const reverts = (spans ?? []).flatMap(({ start, end, old }): Edit[] => {
    // An import put back alone never links, and a re-export runs nothing, so neither could prove anything.
    if (start !== end && !isLinkage(parsed.program, start, end)) return [{ start, end, text: old, change: "put back to its old text" }];
    const restored = runtimeOf(oxc, file, source.slice(0, start) + old + source.slice(end));
    return restored === runtimeOf(oxc, file, source) ? [] : [{ start, end, text: old, code: old.trim(), change: "removed", unusable: REMOVED }];
  });

  const transpile = createTranspile(file);
  const seen = new Set([transpile(source)]);
  const edits = findEdits(parsed.program, isChanged, (at) => isChanged(at, at + 1));

  return [...edits, ...reverts]
    .flatMap((edit): Alteration[] => {
      const { quoted = edit, ...change } = edit;
      const taken = source.slice(quoted.start, quoted.end);
      const at = quoted.start + (taken.length - taken.trimStart().length);
      const alteration = { file, line: lineOf(at), code: taken.trim(), ...change };
      const refuse = (unusable: string): Alteration[] => [{ unusable, ...alteration }];
      const altered = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
      const tree = oxc.parseSync(file, altered);
      if (tree.errors.length > 0) return refuse("does not parse");
      // Equal output is a change to types, comments or layout alone, which no test can see.
      const output = transpile(altered);
      if (output === undefined) return refuse("does not compile");
      if (seen.has(output)) return [];
      seen.add(output);
      const undeclared = findUndeclared(tree.program, parsed.program);
      return undeclared.length === 0 ? [alteration] : refuse(`leaves \`${undeclared.join("`, `")}\` undeclared`);
    })
    .sort((a, b) => a.line - b.line);
}

/** The `alterations` of one file without each forced condition that a dropped operand among them covers, because a test that notices the drop notices the forcing too. @internal */
export function dropCovered(alterations: readonly Alteration[]): Alteration[] {
  const tried = new Set<number | undefined>(alterations.filter(({ unusable }) => unusable === undefined).map(({ start }) => start));
  return alterations.filter(({ coveredBy }) => !tried.has(coveredBy));
}
