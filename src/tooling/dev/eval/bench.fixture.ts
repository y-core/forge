const usage = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 1 };

function assistant(id: string, content: Record<string, unknown>[], stopReason: string | null = null): string {
  return JSON.stringify({ type: "assistant", message: { id, usage, stop_reason: stopReason, content } });
}

function toolUse(id: string, name: string, input: Record<string, unknown>): Record<string, unknown> {
  return { type: "tool_use", id, name, input };
}

function toolResult(id: string, content: string): string {
  return JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });
}

/** A map-route session as Claude Code writes it: the map, one document's sections, three reads, and an answer naming its picks among prose. */
export const MAP_TRANSCRIPT: readonly string[] = [
  JSON.stringify({
    type: "user",
    message: { content: "Find the sections of this repository's governing documents that answer the question below." },
  }),
  assistant("m1", [toolUse("t1", "mcp__warden__knowledge_map", {})]),
  toolResult("t1", "- `APP_ARCHITECTURE.md` — App Architecture\n  §5a The Ordered Steps"),
  assistant("m2", [toolUse("t2", "mcp__warden__knowledge_map", { path: "forge/ROUTING_AND_MIDDLEWARE.md" })]),
  toolResult("t2", "  dependency:forge/ROUTING_AND_MIDDLEWARE.md#1a Declarative Route Map Pattern"),
  assistant("m3", [
    toolUse("t3", "mcp__warden__knowledge_read", { id: "canon:APP_ARCHITECTURE.md#5a" }),
    toolUse("t4", "mcp__warden__knowledge_read", { id: "dependency:forge/src/router/README.md#~typing-a-helper-from-a-route-s-params" }),
  ]),
  toolResult("t3", "## 5a. The Ordered Steps"),
  toolResult("t4", "## Typing a helper from a route's params"),
  assistant("m4", [toolUse("t5", "mcp__warden__knowledge_read", { id: "canon:APP_ARCHITECTURE.md#2a" })]),
  toolResult("t5", "## 2a. Layer Roster"),
  assistant("m5", [{ type: "text", text: "Mentioned canon:BOUNDARIES.md#2b while working, before the answer." }], "tool_use"),
  assistant(
    "m6",
    [
      {
        type: "text",
        text: [
          "canon:APP_ARCHITECTURE.md#5a",
          "- `dependency:forge/src/router/README.md#~typing-a-helper-from-a-route-s-params`.",
          "canon:APP_ARCHITECTURE.md#5a (again)",
          "project:docs/NAMESPACES.md#5b, then canon:APP_ARCHITECTURE.md#2a",
        ].join("\n"),
      },
    ],
    "end_turn",
  ),
];
