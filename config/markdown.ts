import type { MarkdownCheckOptions } from "../src/tooling/gate/mod";

export const MARKDOWN = {
  sources: ["src", "docs", "warden", "README.md", "SECURITY.md", "CLAUDE.md", "AGENTS.md"],
  // The agent sources are bodies and overlays, fragments of a file; warden's sync test holds the merged agents of both kinds to these rules.
  exclude: ["CHANGELOG.md", "warden/CATALOGUE.md", "warden/claude/agents", ".claude", "tmp"], // warden-allow plain-language-us-spelling-code — names the `warden catalogue` command or its `CATALOGUE.md`
  rules: {
    tables: "compact",
    bulletMarker: "-",
    orderedMarker: ".",
    listIndent: "content-column",
    emphasis: { strong: "**", em: "_" },
    fence: { style: "backtick", requireLanguage: true, aliases: { typescript: "ts", sh: "bash" } },
    hardTabs: "forbid",
    trailingWhitespace: { allowHardBreak: 2 },
    thematicBreak: "---",
    linkStyle: "off",
    bareUrls: "fail",
    singleH1: true,
    blankLineAround: ["heading", "fence", "table", "list", "blockquote"],
    // 148 is `.oxfmtrc.json`'s `printWidth`, so prose and TypeScript wrap at the same column.
    lineLength: { limit: 148, level: "fail", exempt: ["link", "table", "heading", "fence"] },
  },
} satisfies Omit<MarkdownCheckOptions, "root">;
