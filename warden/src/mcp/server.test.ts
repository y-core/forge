import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { openIndex } from "../index/open";
import type { Knowledge } from "../index/open";
import { search } from "../search/search";
import { handle, INSTRUCTIONS_LIMIT, SERVER_INSTRUCTIONS, serve, type Transport } from "./server";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const DOC =
  '---\ntitle: Rules\ndescription: "One."\n---\n\n## 0. Quick Reference\n\n- §1 One: the comment budget\n\n## 1. One\n\nThe comment budget is a ceiling.\n';

function served(): { index: Knowledge; root: string } {
  const root = mkdtempSync(join(tmpdir(), "warden-mcp-"));
  roots.push(root);
  const canonRoot = join(root, "canon");
  for (const path of [join(root, "docs/A.md"), join(canonRoot, "libs/CODE_RULES.md"), join(canonRoot, "shared/AGENT_GUIDE.md")]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, DOC, "utf-8");
  }
  return { index: openIndex(root, "libs", { path: ":memory:", canonRoot, canonVersion: "1.0.0" }), root };
}

function knowledge(): Knowledge {
  return served().index;
}

/** An in-memory transport: `lines` are fed in, everything written is captured. */
function pair(lines: readonly string[]): { transport: Transport; out: string[] } {
  const out: string[] = [];
  return {
    out,
    transport: {
      // Fed one chunk per line, and one split mid-line, so reassembly is exercised too.
      read: async function* () {
        for (const line of lines) {
          yield line.slice(0, 3);
          yield `${line.slice(3)}\n`;
        }
      },
      write: (line) => out.push(line),
    },
  };
}

const request = (id: number | null, method: string, params?: Record<string, unknown>) =>
  JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, ...(params === undefined ? {} : { params }) });

describe("handle()", () => {
  const index = knowledge();

  it("answers initialize with a protocol version and the two capabilities warden has", async () => {
    const result = (await handle(index, "initialize", {}, 1))?.result as { protocolVersion: string; capabilities: unknown } | undefined;

    expect(result?.protocolVersion).toBe("2024-11-05");
    expect(result?.capabilities).toEqual({ tools: {}, resources: { subscribe: false, listChanged: false } });
  });

  it("tells every session how to use warden in instructions within the bound, lookup order first", async () => {
    const result = (await handle(index, "initialize", {}, 1))?.result as { instructions?: string } | undefined;

    expect(result?.instructions).toBe(SERVER_INSTRUCTIONS);
    expect(SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(INSTRUCTIONS_LIMIT);
    expect(SERVER_INSTRUCTIONS.startsWith("Look rules up")).toBe(true);
    for (const word of [
      "knowledge_search",
      "knowledge_read",
      "chunk id",
      "candidates",
      "no word matched",
      "knowledge_map",
      "LSP",
      "rg",
      "subagent",
    ])
      expect(SERVER_INSTRUCTIONS).toContain(word);
    expect(SERVER_INSTRUCTIONS.indexOf("knowledge_search")).toBeLessThan(SERVER_INSTRUCTIONS.indexOf("knowledge_map"));
  });

  it("marks exactly knowledge_search, knowledge_read and knowledge_map to load upfront in tools/list", async () => {
    const tools = (await handle(index, "tools/list", {}, 1))?.result as
      | { tools: Array<{ name: string; _meta?: Record<string, unknown> }> }
      | undefined;
    const upfront = tools?.tools.filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === true).map((tool) => tool.name);

    expect(upfront).toEqual(["knowledge_search", "knowledge_read", "knowledge_map"]);
  });

  it("answers a notification with nothing at all", async () => {
    expect(await handle(index, "notifications/initialized", {}, null)).toBeUndefined();
  });

  it("lists the seven tools and the resources", async () => {
    const tools = (await handle(index, "tools/list", {}, 1))?.result as { tools: Array<{ name: string }> } | undefined;
    const resources = (await handle(index, "resources/list", {}, 1))?.result as { resources: unknown[] } | undefined;
    const templates = (await handle(index, "resources/templates/list", {}, 1))?.result as { resourceTemplates: unknown[] } | undefined;

    expect(tools?.tools.map((tool) => tool.name)).toEqual([
      "knowledge_search",
      "knowledge_read",
      "knowledge_map",
      "knowledge_related",
      "knowledge_impact",
      "warden_check",
      "warden_query",
    ]);
    expect(resources?.resources).toHaveLength(1);
    expect(templates?.resourceTemplates).toHaveLength(3);
  });

  it("refuses a resource URI it does not serve, by name", async () => {
    expect((await handle(index, "resources/read", { uri: "knowledge://nowhere" }, 1))?.error?.message).toBe('no resource at "knowledge://nowhere"');
  });

  it("refuses an unknown method rather than answering it", async () => {
    expect((await handle(index, "tools/invoke", {}, 1))?.error?.code).toBe(-32601);
  });
});

describe("serve() — stdout purity", () => {
  it("writes nothing to stdout that is not a JSON-RPC line", async () => {
    const index = knowledge();
    const { transport, out } = pair([
      request(1, "initialize"),
      request(null, "notifications/initialized"),
      request(2, "tools/list"),
      request(3, "tools/call", { name: "knowledge_search", arguments: { query: "comment budget" } }),
      request(4, "resources/read", { uri: "knowledge://catalogue" }),
      "{not json",
      request(5, "tools/invoke"),
    ]);

    await serve(transport, index);

    expect(out.length).toBeGreaterThan(0);
    for (const line of out) {
      expect(line.endsWith("\n")).toBe(true);
      expect(() => JSON.parse(line) as unknown).not.toThrow();
      expect((JSON.parse(line) as { jsonrpc: string }).jsonrpc).toBe("2.0");
    }
    index.close();
  });

  it("answers a notification with silence, so no unrequested line reaches the host", async () => {
    const index = knowledge();
    const { transport, out } = pair([request(null, "notifications/initialized"), request(null, "ping")]);

    await serve(transport, index);

    expect(out).toEqual([]);
    index.close();
  });

  it("survives a request that throws, and keeps answering the ones after it", async () => {
    const index = knowledge();
    const { transport, out } = pair([request(1, "tools/call", { name: "knowledge_read", arguments: { id: "nonsense" } }), request(2, "ping")]);

    await serve(transport, index);

    expect(out).toHaveLength(2);
    expect((JSON.parse(out[1] ?? "{}") as { id: number }).id).toBe(2);
    index.close();
  });
});

describe("serve() — concurrency", () => {
  it("answers a second request while a slow warden_query is still running", async () => {
    const index = knowledge();
    const slow = "async () => { const end = Date.now() + 800; while (Date.now() < end) {} return 'slow'; }";
    const { transport, out } = pair([request(1, "tools/call", { name: "warden_query", arguments: { code: slow } }), request(2, "ping")]);

    await serve(transport, index);

    const answered = out.map((line) => JSON.parse(line) as { id: number; result?: { content?: Array<{ text?: string }> } });
    expect(answered.map((response) => response.id)).toEqual([2, 1]);
    expect(answered[1]?.result?.content?.[0]?.text).toBe('"slow"');
    index.close();
  });
});

describe("handle() freshness", () => {
  /** The body of the one `content` entry a tool call answers with. */
  function body(response: Awaited<ReturnType<typeof handle>>): string {
    const result = (response as { result?: { content?: Array<{ text?: string }> } } | undefined)?.result;
    return result?.content?.[0]?.text ?? "";
  }

  it("serves a document edited after the server started, without a restart", async () => {
    const { index, root } = served();
    const call = { name: "knowledge_search", arguments: { query: "honeypots" } };

    expect(body(await handle(index, "tools/call", call, 1))).toContain("search found no word match");

    writeFileSync(join(root, "docs/A.md"), `${DOC}\nA sentence about honeypots.\n`, "utf-8");

    expect(body(await handle(index, "tools/call", call, 2))).toContain("docs/A.md");
    index.close();
  });

  it("serves a document added after the server started, through the resource templates too", async () => {
    const { index, root } = served();
    const uri = "knowledge://project/docs/B.md";

    expect(await handle(index, "resources/read", { uri }, 1)).toHaveProperty("error");

    writeFileSync(join(root, "docs/B.md"), DOC.replace("The comment budget is a ceiling.", "Turnstile fails closed."), "utf-8");

    expect(JSON.stringify(await handle(index, "resources/read", { uri }, 2))).toContain("Turnstile fails closed.");
    index.close();
  });

  it("does not rebuild for a method that only describes the server", async () => {
    const { index, root } = served();

    writeFileSync(join(root, "docs/A.md"), `${DOC}\nA sentence about honeypots.\n`, "utf-8");
    await handle(index, "initialize", {}, 1);
    await handle(index, "resources/templates/list", {}, 2);

    expect(search(index.db, "honeypots")).toEqual([]);
    index.close();
  });

  // `tools/list` is the exception among the describing methods: the search description names the
  // documents this index holds, so a stale one advertises a corpus that has moved on.
  it("rebuilds for tools/list, whose description is built from the corpus", async () => {
    const { index, root } = served();

    writeFileSync(join(root, "docs/B.md"), DOC, "utf-8");

    expect(JSON.stringify(await handle(index, "tools/list", {}, 1))).toContain("B.md");
    index.close();
  });
});
