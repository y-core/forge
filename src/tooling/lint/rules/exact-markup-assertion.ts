import { childrenOf } from "../ast.ts";
import { defineLintRule } from "../report.ts";
import type { AstNode, CallNode, IdentifierNode, LiteralNode, RuleContext, VariableDeclaratorNode } from "../types.ts";

const SEED_RENDERER = /^render(?:[A-Z]\w*)?$/;

const SUBSTRING_MATCHERS = new Set(["toContain", "toMatch", "toInclude", "toStartWith", "toEndWith"]);

const ASYMMETRIC_MATCHERS = new Set(["stringContaining", "stringMatching"]);

const LIST_METHODS = new Set(["split", "map", "filter", "flatMap", "concat", "matchAll"]);

const LIST_HELPERS = ["readClasses", "findTags", "findElements", "readAttributeValues"];

interface FunctionNode extends AstNode {
  id?: AstNode | undefined;
  body?: AstNode | undefined;
}

const nameOf = (node: AstNode | null | undefined): string | undefined => (node?.type === "Identifier" ? (node as IdentifierNode).name : undefined);

function memberName(node: AstNode | null | undefined): string | undefined {
  if (node?.type !== "MemberExpression" || (node as unknown as { computed?: boolean }).computed === true) return undefined;
  return nameOf((node as unknown as { property?: AstNode }).property);
}

function spellsName(node: AstNode, child: AstNode): boolean {
  if (memberName(node) !== undefined) return child === (node as unknown as { property?: AstNode }).property;
  const property = node as unknown as { key?: AstNode; computed?: boolean; shorthand?: boolean };
  return node.type === "Property" && property.computed !== true && property.shorthand !== true && child === property.key;
}

function unwrap(node: AstNode | null | undefined): AstNode | null | undefined {
  if (node?.type === "AwaitExpression") return unwrap((node as unknown as { argument?: AstNode }).argument);
  if (node?.type === "TSAsExpression" || node?.type === "TSNonNullExpression" || node?.type === "ChainExpression") {
    return unwrap((node as unknown as { expression?: AstNode }).expression);
  }
  return node;
}

function isFunction(node: AstNode | null | undefined): boolean {
  return node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression" || node?.type === "FunctionDeclaration";
}

function producesList(node: AstNode | null | undefined, isList: (identifier: AstNode) => boolean): boolean {
  const value = unwrap(node);
  if (value == null) return false;
  if (value.type === "ArrayExpression") return true;
  if (value.type === "Identifier") return isList(value);
  // `a?.split(" ") ?? []` and `cond ? list : []` are lists on whichever branch is taken, and the
  // fallback branch is the one written precisely because the other yields a list too.
  if (value.type === "LogicalExpression" || value.type === "ConditionalExpression") {
    const branches = value.type === "LogicalExpression" ? ["left", "right"] : ["consequent", "alternate"];
    return branches.some((key) => producesList((value as unknown as Record<string, AstNode | undefined>)[key], isList));
  }
  if (value.type !== "CallExpression") return false;
  const callee = (value as CallNode).callee;
  const method = memberName(callee);
  if (method !== undefined && LIST_METHODS.has(method)) return true;
  if (isList(callee)) return true;
  return method === "from" && nameOf((callee as unknown as { object?: AstNode }).object) === "Array";
}

function annotatesList(node: AstNode | null | undefined): boolean {
  if (node == null) return false;
  if (node.type === "TSArrayType" || node.type === "TSTupleType") return true;
  if (node.type === "TSTypeReference") {
    const name = nameOf((node as unknown as { typeName?: AstNode }).typeName);
    if (name === "Array" || name === "ReadonlyArray") return true;
    // An `async` helper's list is behind a `Promise`, and its argument is the type actually returned.
    return name === "Promise" && childrenOf(node).some(annotatesList);
  }
  if (node.type === "TSTypeAnnotation" || node.type === "TSTypeOperator" || node.type === "TSUnionType") {
    return childrenOf(node).some(annotatesList);
  }
  return false;
}

const returnTypeOf = (node: AstNode): AstNode | null | undefined => (node as unknown as { returnType?: AstNode | null }).returnType;

function blockReturnsList(node: AstNode, isList: (identifier: AstNode) => boolean): boolean {
  return childrenOf(node).some((child) => {
    if (isFunction(child)) return false;
    if (child.type === "ReturnStatement") return producesList((child as unknown as { argument?: AstNode | null }).argument, isList);
    return blockReturnsList(child, isList);
  });
}

function yieldsList(node: AstNode | null | undefined, isList: (identifier: AstNode) => boolean): boolean {
  const value = unwrap(node);
  if (value == null) return false;
  if (isFunction(value)) {
    const body = (value as FunctionNode).body;
    return annotatesList(returnTypeOf(value)) || yieldsList(body, isList);
  }
  if (value.type === "BlockStatement") return blockReturnsList(value, isList);
  return producesList(value, isList);
}

const EQUALITY_MATCHERS = new Set(["toEqual", "toStrictEqual"]);

const itemsOf = (node: AstNode): (AstNode | null)[] => (node as unknown as { elements?: (AstNode | null)[] }).elements ?? [];

function keyOf(node: AstNode | null | undefined): string | undefined {
  const property = node as unknown as { key?: AstNode; computed?: boolean } | null | undefined;
  if (node?.type !== "Property" || property?.computed === true) return undefined;
  const key = property?.key;
  return (
    nameOf(key) ?? (key?.type === "Literal" && typeof (key as LiteralNode).value === "string" ? ((key as LiteralNode).value as string) : undefined)
  );
}

function matcherArgument(matcher: AstNode | null | undefined): AstNode | undefined {
  const call = matcher?.parent;
  return call?.type === "CallExpression" ? (call as CallNode).arguments[0] : undefined;
}

const isLiteral = (node: AstNode | null | undefined, value: boolean): boolean => node?.type === "Literal" && (node as LiteralNode).value === value;

function expectedInSlot(node: AstNode): AstNode | null | undefined {
  const holder = node.parent;
  let subject: AstNode | null | undefined;
  let pick: (expected: AstNode) => AstNode | null | undefined;
  if (holder?.type === "ArrayExpression") {
    const index = itemsOf(holder).indexOf(node);
    subject = holder;
    pick = (expected) => (expected.type === "ArrayExpression" ? itemsOf(expected)[index] : undefined);
  } else if (holder?.type === "Property" && (holder as unknown as { value?: AstNode }).value === node && keyOf(holder) !== undefined) {
    const key = keyOf(holder);
    subject = holder.parent;
    pick = (expected) =>
      expected.type === "ObjectExpression"
        ? (expected as unknown as { properties?: AstNode[] }).properties?.find((property) => keyOf(property) === key)
        : undefined;
  } else {
    return undefined;
  }
  const asserted = subject?.parent;
  if (
    asserted?.type !== "CallExpression" ||
    nameOf((asserted as CallNode).callee) !== "expect" ||
    (asserted as CallNode).arguments[0] !== subject
  ) {
    return undefined;
  }
  const expected = EQUALITY_MATCHERS.has(memberName(asserted.parent) ?? "") ? matcherArgument(asserted.parent) : undefined;
  const slot = expected === undefined ? undefined : pick(expected);
  return slot?.type === "Property" ? (slot as unknown as { value?: AstNode }).value : slot;
}

const isMinusOne = (node: AstNode | null | undefined): boolean => {
  const negation = node as unknown as { operator?: string; argument?: AstNode } | null | undefined;
  return (
    node?.type === "UnaryExpression" &&
    negation?.operator === "-" &&
    negation.argument?.type === "Literal" &&
    (negation.argument as LiteralNode).value === 1
  );
};

// Absence is the one claim an exact match cannot make: `not.toContain` and an `includes` asserted
// `false` both say a string appears *nowhere* in the document, so there is no element to pin.
function assertsAbsence(node: AstNode): boolean {
  if (isLiteral(expectedInSlot(node), false)) return true;
  const asserted = node.parent;
  if (asserted?.type !== "CallExpression" || nameOf((asserted as CallNode).callee) !== "expect") return false;
  const negated = memberName(asserted.parent) === "not";
  const matcher = negated ? asserted.parent?.parent : asserted.parent;
  if (memberName(matcher) !== "toBe") return false;
  return isLiteral(matcherArgument(matcher), negated);
}

const PRESENCE_COMPARISONS = new Set(["!==", "!=", ">"]);

// An `indexOf` is usually a position, which orders elements; it is a substring claim only when it is
// compared against `-1`, or asserted `.not.toBe(-1)`.
function claimsPresence(node: AstNode): boolean {
  const holder = node.parent;
  if (holder?.type === "BinaryExpression") {
    const { operator, left, right } = holder as unknown as { operator: string; left: AstNode; right: AstNode };
    return PRESENCE_COMPARISONS.has(operator) && isMinusOne(left === node ? right : left);
  }
  if (holder?.type !== "CallExpression" || nameOf((holder as CallNode).callee) !== "expect" || memberName(holder.parent) !== "not") return false;
  const matcher = holder.parent?.parent;
  return memberName(matcher) === "toBe" && isMinusOne(matcherArgument(matcher));
}

// `expect(x).toEqual(expect.stringContaining(…))` is the same substring claim, about the subject of the `expect` it sits in.
function asymmetricSubject(node: AstNode): AstNode | undefined {
  for (let at = node.parent; at != null; at = at.parent) {
    if (at.type !== "CallExpression") continue;
    const callee = (at as CallNode).callee;
    const receiver = (callee as unknown as { object?: AstNode }).object;
    if (receiver?.type === "CallExpression" && nameOf((receiver as CallNode).callee) === "expect") return (receiver as CallNode).arguments[0];
    if (memberName(receiver) === "not") return undefined;
  }
  return undefined;
}

function declarationOf(identifier: AstNode, sourceCode: RuleContext["sourceCode"]): AstNode | undefined {
  const name = nameOf(identifier);
  if (name === undefined) return undefined;
  for (let scope = sourceCode.getScope?.(identifier) ?? null; scope !== null; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (variable !== undefined) return variable.defs[0]?.node;
  }
  return undefined;
}

interface MarkupBindings {
  functions: Set<AstNode>;
  values: Set<AstNode>;
  /** Whether an awaited `.text()` seeds markup — true only where every response a test reads is a rendered page. */
  responseText: boolean;
}

const CALLBACK_RESULT_ARGS = new Map<string, readonly number[]>([
  ["then", [0, 1]],
  ["map", [0]],
  ["flatMap", [0]],
]);

function namesMarkupFunction(ref: AstNode, markup: MarkupBindings, resolve: (identifier: AstNode) => AstNode | undefined): boolean {
  if (SEED_RENDERER.test(nameOf(ref) ?? "")) return true;
  const declared = resolve(ref);
  return declared !== undefined && markup.functions.has(declared);
}

function callbackReturnsMarkup(
  callback: AstNode | undefined,
  markup: MarkupBindings,
  resolve: (identifier: AstNode) => AstNode | undefined,
): boolean {
  const fn = unwrap(callback);
  if (fn == null) return false;
  if (isFunction(fn)) return returnsMarkup(fn, markup, resolve);
  return fn.type === "Identifier" && namesMarkupFunction(fn, markup, resolve);
}

function reachesMarkup(node: AstNode | undefined, markup: MarkupBindings, resolve: (identifier: AstNode) => AstNode | undefined): boolean {
  if (node === undefined) return false;
  if (markup.responseText && node.type === "AwaitExpression" && memberName((unwrap(node) as CallNode | undefined)?.callee) === "text") return true;
  if (node.type === "CallExpression") {
    const callee = (node as CallNode).callee;
    if (namesMarkupFunction(callee, markup, resolve)) return true;
    const callbacks = CALLBACK_RESULT_ARGS.get(memberName(callee) ?? "") ?? [];
    if (callbacks.some((index) => callbackReturnsMarkup((node as CallNode).arguments[index], markup, resolve))) return true;
  }
  if (node.type === "Identifier") {
    const declared = resolve(node);
    if (declared !== undefined && markup.values.has(declared)) return true;
  }
  return childrenOf(node).some((child) => !spellsName(node, child) && reachesMarkup(child, markup, resolve));
}

function resultOf(node: AstNode): AstNode {
  const last = node.type === "SequenceExpression" ? (node as unknown as { expressions: AstNode[] }).expressions.at(-1) : undefined;
  return last === undefined ? node : resultOf(last);
}

function blockReturns(node: AstNode): AstNode[] {
  return childrenOf(node).flatMap((child) => {
    if (isFunction(child)) return [];
    if (child.type !== "ReturnStatement") return blockReturns(child);
    const argument = (child as unknown as { argument?: AstNode | null }).argument;
    return argument == null ? [] : [resultOf(argument)];
  });
}

const readsText = (node: AstNode | null | undefined): boolean => {
  const value = unwrap(node);
  return value?.type === "CallExpression" && memberName((value as CallNode).callee) === "text";
};

function returnsMarkup(node: AstNode, markup: MarkupBindings, resolve: (identifier: AstNode) => AstNode | undefined): boolean {
  const fn = unwrap(node);
  const body = isFunction(fn) ? (fn as FunctionNode).body : fn;
  if (body == null) return false;
  const returned = body.type === "BlockStatement" ? blockReturns(body) : [resultOf(body)];
  return returned.some((expression) => (markup.responseText && readsText(expression)) || reachesMarkup(expression, markup, resolve));
}

interface Binding {
  declaration: AstNode;
  body: AstNode;
  fn: boolean;
  /** A `function` declaration's annotation, which sits on the declaration rather than on its body. */
  returnType?: AstNode | null | undefined;
}

interface Candidate {
  subject: AstNode;
  matcher: string;
  loc: AstNode["loc"];
}

/** A substring assertion on rendered markup, which passes on markup that moved. */
export const exactMarkupAssertion = defineLintRule("libs-testing-exact-match", {
  meta: {
    type: "problem",
    docs: {
      description: "A substring assertion — `toContain`, `toMatch`, `.includes` and their kin — on rendered markup passes on markup that moved.",
    },
    // `responseText: false` is for a tree whose responses are not all markup, where a 429's plain-text body is not.
    schema: [{ type: "object", properties: { responseText: { type: "boolean" } }, additionalProperties: false }],
  },
  create(context, report) {
    const responseText = (context.options?.[0] as { responseText?: boolean } | undefined)?.responseText ?? true;
    const markup: MarkupBindings = { functions: new Set(), values: new Set(), responseText };
    const lists = new Set<AstNode>();
    const resolved = new Map<AstNode, AstNode | undefined>();
    const bindings: Binding[] = [];
    const candidates: Candidate[] = [];

    const resolve = (identifier: AstNode): AstNode | undefined => {
      if (resolved.has(identifier)) return resolved.get(identifier);
      const declared = declarationOf(identifier, context.sourceCode);
      resolved.set(identifier, declared);
      return declared;
    };

    const isList = (identifier: AstNode): boolean => {
      if (LIST_HELPERS.includes(nameOf(identifier) ?? "")) return true;
      const declared = resolve(identifier);
      return declared !== undefined && lists.has(declared);
    };

    const addCandidate = (node: AstNode): void => {
      const callee = (node as CallNode).callee;
      const method = memberName(callee);
      if (method === undefined) return;
      const receiver = (callee as unknown as { object?: AstNode }).object;

      if (method === "includes") {
        if (receiver !== undefined && !assertsAbsence(node)) candidates.push({ subject: receiver, matcher: ".includes", loc: node.loc });
        return;
      }
      if (method === "indexOf") {
        if (receiver !== undefined && claimsPresence(node)) candidates.push({ subject: receiver, matcher: ".indexOf", loc: node.loc });
        return;
      }
      if (ASYMMETRIC_MATCHERS.has(method) && nameOf(receiver) === "expect") {
        const subject = asymmetricSubject(node);
        if (subject !== undefined) candidates.push({ subject, matcher: `expect.${method}`, loc: node.loc });
        return;
      }
      if (!SUBSTRING_MATCHERS.has(method)) return;
      if (memberName(receiver) === "not") return;
      if (receiver?.type !== "CallExpression" || nameOf((receiver as CallNode).callee) !== "expect") return;
      const subject = (receiver as CallNode).arguments[0];
      if (subject !== undefined) candidates.push({ subject, matcher: method, loc: node.loc });
    };

    return {
      CallExpression(node: AstNode): void {
        addCandidate(node);
      },
      VariableDeclarator(node: AstNode): void {
        const declarator = node as VariableDeclaratorNode;
        if (nameOf(declarator.id) === undefined || declarator.init == null) return;
        bindings.push({ declaration: node, body: declarator.init, fn: isFunction(unwrap(declarator.init)) });
      },
      FunctionDeclaration(node: AstNode): void {
        const declared = node as FunctionNode;
        if (nameOf(declared.id) !== undefined && declared.body !== undefined) {
          bindings.push({ declaration: node, body: declared.body, fn: true, returnType: returnTypeOf(node) });
        }
      },
      "Program:exit"(): void {
        // A fixpoint rather than one pass: a wrapper may be declared after the wrapper it calls, and
        // the chain is arbitrarily deep. The sets only grow, so the loop terminates on the binding count.
        for (let size = -1; size !== markup.functions.size + markup.values.size + lists.size;) {
          size = markup.functions.size + markup.values.size + lists.size;
          for (const binding of bindings) {
            // A list is a list whether or not markup reaches it: the questions are independent,
            // and it is the listness that decides `toContain` is membership rather than a substring.
            if (annotatesList(binding.returnType) || yieldsList(binding.body, isList)) lists.add(binding.declaration);
            if (binding.fn) {
              if (returnsMarkup(binding.body, markup, resolve)) markup.functions.add(binding.declaration);
            } else if (!lists.has(binding.declaration) && reachesMarkup(binding.body, markup, resolve)) {
              markup.values.add(binding.declaration);
            }
          }
        }

        for (const { subject, matcher, loc } of candidates) {
          if (producesList(subject, isList) || !reachesMarkup(subject, markup, resolve)) continue;
          report(
            `\`${matcher}\` on rendered markup — assert the exact string: a substring assertion passes on markup that moved, so the attribute may have landed on the wrong element. \`toBe\` the whole render, or extract the fragment and \`toBe\` that`,
            loc,
          );
        }
      },
    };
  },
});
