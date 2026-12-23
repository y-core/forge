import { describe, expect, it } from "bun:test";

import { callOn, identifier, member, nextLoc, other, runRule } from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { sqlInLoop } from "./sql-in-loop.ts";

const d1Call = (method: string) => callOn(member(identifier("db"), method), identifier("fragment"));
const awaited = (node: AstNode) => other("AwaitExpression", node);

function loop(type: string, parts: { body?: AstNode; init?: AstNode; right?: AstNode; test?: AstNode }): AstNode {
  const children = [parts.init, parts.right, parts.test, parts.body].filter((part) => part !== undefined);
  return { type, loc: nextLoc(), ...parts, children } as unknown as AstNode;
}

function arrow(body: AstNode): AstNode {
  return { type: "ArrowFunctionExpression", loc: nextLoc(), async: true, body, children: [body] } as unknown as AstNode;
}

const message = (method: string, where: string) =>
  `[forge-sql-in-loop] \`.${method}(…)\` runs once per item ${where} — read every key in one statement through \`json_each\`, or load them through \`createRowLoader\`.`;

describe("sql-in-loop", () => {
  it("reports each D1 read or write awaited in the body of every loop form", () => {
    for (const type of ["ForStatement", "ForOfStatement", "ForInStatement", "WhileStatement", "DoWhileStatement"]) {
      expect(runRule(sqlInLoop, loop(type, { body: other("BlockStatement", awaited(d1Call("queryOne"))) }))).toEqual([
        message("queryOne", "of a loop"),
      ]);
    }
  });

  it("reports a call awaited in a while loop's test, which runs on every pass", () => {
    expect(runRule(sqlInLoop, loop("WhileStatement", { test: awaited(d1Call("query")), body: other("BlockStatement") }))).toEqual([
      message("query", "of a loop"),
    ]);
  });

  it("accepts the call a for…of iterates over and a for loop's init, which run once", () => {
    expect(runRule(sqlInLoop, loop("ForOfStatement", { right: awaited(d1Call("query")), body: other("BlockStatement") }))).toEqual([]);
    expect(runRule(sqlInLoop, loop("ForStatement", { init: awaited(d1Call("execute")), body: other("BlockStatement") }))).toEqual([]);
  });

  it("reports a call in the header of a loop that a loop or a per-item callback repeats", () => {
    const iterated = () => loop("ForOfStatement", { right: awaited(d1Call("query")), body: other("BlockStatement") });
    const initialized = () => loop("ForStatement", { init: awaited(d1Call("execute")), body: other("BlockStatement") });
    expect(runRule(sqlInLoop, loop("ForOfStatement", { body: other("BlockStatement", iterated()) }))).toEqual([message("query", "of a loop")]);
    expect(runRule(sqlInLoop, loop("WhileStatement", { body: other("BlockStatement", initialized()) }))).toEqual([message("execute", "of a loop")]);
    expect(runRule(sqlInLoop, callOn(member(identifier("ids"), "map"), arrow(other("BlockStatement", iterated()))))).toEqual([
      message("query", "of a per-item callback"),
    ]);
  });

  it("reports a call made in a loop and gathered later, which is still one round trip per item", () => {
    const pushed = callOn(member(identifier("pending"), "push"), d1Call("execute"));
    expect(runRule(sqlInLoop, loop("ForOfStatement", { body: other("BlockStatement", pushed) }))).toEqual([message("execute", "of a loop")]);
  });

  it("reports an optional call, awaited through its chain", () => {
    const chained = other("ChainExpression", callOn(member(identifier("db"), "query"), identifier("fragment")));
    expect(runRule(sqlInLoop, loop("ForOfStatement", { body: other("BlockStatement", awaited(chained)) }))).toEqual([
      message("query", "of a loop"),
    ]);
  });

  it("reports a call inside every per-item array callback, awaited or not", () => {
    for (const method of [
      "map",
      "flatMap",
      "forEach",
      "filter",
      "some",
      "every",
      "find",
      "findIndex",
      "findLast",
      "findLastIndex",
      "reduce",
      "reduceRight",
    ]) {
      expect(runRule(sqlInLoop, callOn(member(identifier("ids"), method), arrow(awaited(d1Call("queryOne")))))).toEqual([
        message("queryOne", "of a per-item callback"),
      ]);
    }
    expect(runRule(sqlInLoop, callOn(member(identifier("ids"), "map"), arrow(d1Call("query"))))).toEqual([
      message("query", "of a per-item callback"),
    ]);
  });

  it("reports a call inside an `Array.from` mapping callback, and leaves its source alone", () => {
    const mapped = callOn(member(identifier("Array"), "from"), identifier("ids"), arrow(awaited(d1Call("queryOne"))));
    expect(runRule(sqlInLoop, mapped)).toEqual([message("queryOne", "of a per-item callback")]);
    expect(runRule(sqlInLoop, callOn(member(identifier("Array"), "from"), arrow(awaited(d1Call("queryOne")))))).toEqual([]);
  });

  it("stops at a function that is not a per-item callback, even inside a loop", () => {
    const helper = callOn(member(identifier("ready"), "then"), arrow(awaited(d1Call("query"))));
    expect(runRule(sqlInLoop, loop("ForOfStatement", { body: other("BlockStatement", helper) }))).toEqual([]);
  });

  it("reports a batch per item, and leaves other methods and a bare call alone", () => {
    const body = other("BlockStatement", awaited(d1Call("batch")), awaited(d1Call("get")), awaited(callOn(identifier("query"))));
    expect(runRule(sqlInLoop, loop("ForOfStatement", { body }))).toEqual([message("batch", "of a loop")]);
  });

  it("accepts a call outside any loop", () => {
    expect(runRule(sqlInLoop, other("Program", awaited(d1Call("query"))))).toEqual([]);
  });
});
