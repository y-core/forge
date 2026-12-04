import type { Database } from "bun:sqlite";

import { ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { renderMap } from "../catalogue/render";
import { parseCorpus } from "../corpus/ident";
import { changed } from "../impact/git";
import { impact } from "../impact/impact";
import { renderImpact } from "../impact/render";
import type { Knowledge } from "../index/open";
import { sweepRules } from "../rules/check";
import { corpusSections, rulesInScope, type StepSummary } from "../sdk/data";
import { runQuery } from "../sdk/query";
import { readSection } from "../search/read";
import { related } from "../search/related";
import { renderHit } from "../search/render";
import { corpusLabel, DEFAULT_LIMIT, NO_MATCH, search } from "../search/search";
import { CORPORA } from "../types";
import { cloneWorktree, diffRoot } from "../workflow/workspace";
import { CHARS_PER_TOKEN, MAP_TOKENS, OUTLINE_TOKENS, truncate } from "./truncate";

/** What a host may assume about a tool without calling it, as MCP's `tools/list` returns it. @public */
export interface ToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
  idempotentHint: boolean;
}

/** A tool's declared shape, as MCP's `tools/list` returns it. @public */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: ToolAnnotations;
  /** Host hints: `alwaysLoad` loads a tool upfront rather than behind tool search, and `maxResultSizeChars` keeps a result that size inline. */
  _meta?: { "anthropic/alwaysLoad": true; "anthropic/maxResultSizeChars"?: number };
}

/** Loads the map and the lookup pair upfront, so no tool search stands between an agent and a rule; the rest stay deferred. */
const ALWAYS_LOAD = { "anthropic/alwaysLoad": true } as const;

/** The larger of the map's two caps in characters, with room for the advisory line and a truncation notice, so a host never spills either to a file. */
const MAP_RESULT_CHARS = OUTLINE_TOKENS * CHARS_PER_TOKEN + 2_000;

const STRING = { type: "string" } as const;

function reading(title: string): ToolAnnotations {
  return { title, readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true };
}

/** The tools, described against the corpus this index actually holds. @public */
export function knowledgeTools(knowledge: Knowledge): readonly ToolSpec[] {
  const covers = coverage(knowledge.db);
  return [
    {
      name: "knowledge_search",
      annotations: reading("Search the governing corpus"),
      _meta: ALWAYS_LOAD,
      description:
        "Rank the governing corpus against a question. Returns a candidate list, one section per line as `id — Title — gloss` with a 0–1 coverage of your question: choose from it, then knowledge_read the id, such as `canon:CODE_RULES.md#5c`. An empty result means no word of the question matched, never that no rule governs it. Hits come from the fleet canon, this repository's documents and the installed library's consumer docs — read the last as advice on using the library, never as a rule on where this repository's code goes. Search before inferring any architectural rule." +
        covers,
      inputSchema: {
        type: "object",
        properties: {
          query: { ...STRING, description: "The question, in the words you would ask a colleague" },
          corpus: {
            ...STRING,
            enum: [...CORPORA],
            description: "`canon` for the fleet's law, `project` for this repository's own, `dependency` for the installed library's",
          },
          path: { ...STRING, description: "One directory or one document, matched whole — `docs` or `docs/NAMESPACES.md`, never a pattern" },
          limit: { type: "number", description: `Maximum hits (default ${DEFAULT_LIMIT})` },
        },
        required: ["query"],
      },
    },
    {
      name: "knowledge_read",
      annotations: reading("Read one section whole"),
      _meta: ALWAYS_LOAD,
      description:
        "Read one section whole, by the chunk id knowledge_search returned. A section that only heads its subsections comes back with them, so a `§N` never has to be re-read as `§Na`. `neighbours` also returns the sections either side, which is usually where the rule that scopes it lives.",
      inputSchema: {
        type: "object",
        properties: {
          id: { ...STRING, description: "A chunk id, e.g. `canon:CODE_RULES.md#5c`" },
          neighbours: { type: "number", description: "Also return N sections either side (default 0)" },
        },
        required: ["id"],
      },
    },
    {
      name: "knowledge_map",
      annotations: reading("Map the corpus"),
      _meta: { ...ALWAYS_LOAD, "anthropic/maxResultSizeChars": MAP_RESULT_CHARS },
      description:
        "Every governing document, one line each, by corpus, for when a search shows nothing that fits. Pass a `path` to list a document's sections and chunk ids.",
      inputSchema: { type: "object", properties: { path: { ...STRING, description: "A document path, e.g. `docs/A.md`, to list its sections" } } },
    },
    {
      name: "knowledge_related",
      annotations: reading("Trace what a section binds and what binds it"),
      description:
        "What a section defers to, what it cites, what cites it, and which published subpaths its prose governs. Ask this before changing a rule: the inbound edges are what else depends on it, and the `governs` edges are the code it binds.",
      inputSchema: {
        type: "object",
        properties: {
          id: { ...STRING, description: "A chunk id, or a document id without the `#section`" },
          kinds: {
            type: "array",
            items: STRING,
            description: "Filter to `defers`, `cites`, `governs`, or any of them with `-by` for the inbound direction",
          },
          depth: { type: "number", description: "Follow edges N levels (default 1)" },
        },
        required: ["id"],
      },
    },
    {
      name: "knowledge_impact",
      annotations: reading("Report the blast radius of a documentation change"),
      description:
        "Given a git ref, which governing sections a diff changed, what else depends on each of them, and which published subpaths each one governs. The blast radius of a documentation change, in the direction a reviewer reads it.",
      inputSchema: {
        type: "object",
        properties: { ref: { ...STRING, description: "A git ref to diff against, e.g. `HEAD~1` or `main`" } },
        required: ["ref"],
      },
    },
    {
      name: "warden_check",
      annotations: reading("Sweep files with the register's patterns"),
      description:
        "The Tier-2 review sweep in one call: the register's rg patterns over the tree, `files` or a `diff`. Returns JSON hits { rule, level, file, line, match } and, once per rule, its statement, rationale chunk id and triage. A `fail` hit breaks a gated rule; read a `warn` hit against its triage. From a host checkout, a `diff` needs `root`.",
      inputSchema: {
        type: "object",
        properties: {
          files: { type: "array", items: STRING, description: "Repository-relative files to check instead of the tree" },
          diff: { ...STRING, description: "Check only files changed against this git ref, e.g. `main`" },
          rules: { type: "array", items: STRING, description: "Rule ids to run instead of every rule in scope" },
          root: { ...STRING, description: "A worktree of the ~/work clone whose files are judged, e.g. the task's" },
        },
      },
    },
    {
      name: "warden_query",
      annotations: reading("Query the register, corpus and gate in code"),
      description:
        'Run an async arrow over frozen `rules` (id, statement, detectors, scope, rationale.chunk), `corpus` (sections: id, path, section, title, gloss, body, relations) and `steps` (tier, label, fixable, watches), returning only what it returns, as JSON. No require, process, I/O or timers; 2s limit. Filter and join here instead of paging through search results, e.g. `async () => rules.filter(r => r.detectors.every(d => d.kind === "review")).map(r => r.id)`.',
      inputSchema: {
        type: "object",
        properties: { code: { ...STRING, description: "An async arrow function expression; its resolved value is returned" } },
        required: ["code"],
      },
    },
  ];
}

/** How wide the document list may grow before it is cut short. */
const COVERS_BUDGET = 260;

const CORPUS_NOUNS: Record<string, string> = { canon: "canon", project: "project", dependency: "library" };

/** The one line that tells a model what this corpus is about, by filename only. */
function coverage(db: Database): string {
  const rows = db.query<{ corpus: string; path: string }, []>("SELECT corpus, path FROM source ORDER BY corpus, path").all();
  if (rows.length === 0) return "";

  const names = [...new Set(rows.map((row) => row.path.split("/").at(-1) ?? row.path))];
  const kept: string[] = [];
  let width = 0;
  for (const name of names) {
    width += name.length + 2;
    if (width > COVERS_BUDGET) break;
    kept.push(name);
  }

  const counts = CORPORA.map((corpus) => ({ corpus, count: rows.filter((row) => row.corpus === corpus).length }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.count} ${CORPUS_NOUNS[entry.corpus] ?? entry.corpus}`);

  return `\n\nCovers: ${kept.join(", ")}${kept.length < names.length ? ", …" : ""} (${counts.join(", ")} documents).`;
}

/** What a tool call returns, in MCP's content shape. @public */
export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

function text(body: string): ToolResult {
  return { content: [{ type: "text", text: body }] };
}

function failure(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** A caller's `limit`, clamped before it reaches SQL and the final slice. */
function boundedLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.min(50, Math.max(1, Math.floor(value)));
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;
}

function scopeKind(knowledge: Knowledge): "libs" | "apps" {
  return knowledge.kind === "libs" ? "libs" : "apps";
}

// The register is read from the server's root; only the files judged and the refs a diff names move to the worktree `root` names.
function sweepRoot(knowledge: Knowledge, args: Record<string, unknown>, workRoot: string | undefined): Result<string, string> {
  const env = { cwd: knowledge.root, ...(workRoot === undefined ? {} : { workRoot }) };
  if (typeof args.root === "string") return cloneWorktree(env, args.root);
  return typeof args.diff === "string" ? diffRoot(env) : ok(knowledge.root);
}

/** Runs one tool against an open index; `steps` is the repository's step table, which `warden_query` exposes, and `workRoot` holds the clone whose worktrees `root` may name, `~/work` by default. @public */
export async function callTool(
  knowledge: Knowledge,
  name: string,
  args: Record<string, unknown>,
  steps: readonly StepSummary[] = [],
  workRoot?: string,
): Promise<ToolResult> {
  const advisory = knowledge.advisory === "" ? "" : `! ${knowledge.advisory}\n\n`;

  switch (name) {
    case "knowledge_search": {
      const query = typeof args.query === "string" ? args.query : "";
      if (query.trim() === "") return failure("knowledge_search needs a `query`");
      const corpus = typeof args.corpus === "string" ? parseCorpus(args.corpus) : undefined;
      if (typeof args.corpus === "string" && corpus === undefined) {
        return failure(`knowledge_search: \`corpus\` must be one of ${CORPORA.join(", ")}, not "${args.corpus}"`);
      }
      const hits = search(knowledge.db, query, {
        ...(corpus === undefined ? {} : { corpus }),
        aliases: knowledge.aliases,
        ...(typeof args.path === "string" ? { path: args.path } : {}),
        limit: boundedLimit(args.limit),
        excerpt: true,
      });
      if (hits.length === 0) {
        return text(`${advisory}${NO_MATCH}`);
      }
      return text(advisory + truncate(hits.map((hit) => renderHit(hit)).join("\n"), hits[0]?.path ?? query));
    }

    case "knowledge_read": {
      const id = typeof args.id === "string" ? args.id : "";
      const sections = readSection(knowledge.db, id, typeof args.neighbours === "number" ? args.neighbours : 0);
      if (sections.length === 0) return failure(`No section with id "${id}". Run knowledge_search to find one.`);
      const body = sections
        .map((section) => `## ${section.section}. ${section.title}   (${section.id} — ${corpusLabel(section.corpus)})\n\n${section.body}`)
        .join("\n\n---\n\n");
      return text(advisory + truncate(body, sections[0]?.path ?? id));
    }

    case "knowledge_map": {
      const path = typeof args.path === "string" ? args.path : undefined;
      const body = renderMap(knowledge.db, path === undefined ? {} : { path });
      if (body === "") return failure(`No document at "${path}".`);
      const narrower =
        path === undefined
          ? "knowledge_search for a document past the cut."
          : "knowledge_read an id above, or knowledge_search with this `path` for a section past the cut.";
      return text(advisory + truncate(body, path ?? "", narrower, path === undefined ? MAP_TOKENS : OUTLINE_TOKENS));
    }

    case "knowledge_related": {
      const id = typeof args.id === "string" ? args.id : "";
      const kinds = Array.isArray(args.kinds) ? args.kinds.filter((kind): kind is string => typeof kind === "string") : undefined;
      const edges = related(knowledge.db, id, kinds, typeof args.depth === "number" ? args.depth : 1);
      if (edges.length === 0) return text(`${advisory}No relation from or to "${id}".`);
      return text(advisory + edges.map((edge) => `${edge.kind.padEnd(10)} ${edge.id ?? `(unresolved) ${edge.raw}`}`).join("\n"));
    }

    case "knowledge_impact": {
      const ref = typeof args.ref === "string" ? args.ref : "";
      if (ref === "") return failure("knowledge_impact needs a git ref.");
      try {
        const report = impact(knowledge.db, knowledge.root, knowledge.sources, ref, changed(knowledge.root, ref));
        return text(advisory + renderImpact(report));
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    }

    case "warden_check": {
      const rules = rulesInScope(knowledge.root, scopeKind(knowledge));
      if (!rules.ok) return failure(rules.error);
      const root = sweepRoot(knowledge, args, workRoot);
      if (!root.ok) return failure(`warden_check: ${root.error}`);
      const files = strings(args.files);
      const ids = strings(args.rules);
      const report = sweepRules({
        root: root.data,
        rules: rules.data,
        ...(files === undefined ? {} : { files }),
        ...(typeof args.diff === "string" ? { diff: args.diff } : {}),
        ...(ids === undefined ? {} : { ids }),
      });
      if (!report.ok) return failure(report.error);
      return text(truncate(JSON.stringify(report.data), "", "Narrow it with `files`, `diff` or `rules`."));
    }

    case "warden_query": {
      const code = typeof args.code === "string" ? args.code : "";
      if (code.trim() === "") return failure("warden_query needs `code`, an async arrow function");
      const rules = rulesInScope(knowledge.root, scopeKind(knowledge));
      if (!rules.ok) return failure(rules.error);
      const result = await runQuery(code, { rules: rules.data, corpus: corpusSections(knowledge.db), steps });
      if (!result.ok) return failure(result.error);
      return text(advisory + truncate(result.data, "", "Return less: filter, map to the fields you need, or slice."));
    }

    default:
      return failure(`Unknown tool "${name}".`);
  }
}
