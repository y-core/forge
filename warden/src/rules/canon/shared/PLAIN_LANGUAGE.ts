import { BRITISH_WORDS } from "../../../checks/docs-style";
import { defineRules } from "../../define";

export default defineRules([
  {
    id: "plain-language-us-spelling",
    statement: "Markdown prose outside code spans and fenced blocks shall use US English spelling.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "plain-language-us-spelling-code",
    statement: "Identifiers, comments, messages and stylesheets shall use US English spelling.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`colo(?:u)r`,
        paths: ["."],
        include: ["*.ts", "*.tsx", "*.mjs", "*.css"],
        ignoreCase: true,
        level: "fail",
        examples: {
          hits: [
            ["src/render/pdf/types.ts", "  colo\u0075rSpace: string;"],
            ["src/ui/design/tokens.css", "  --colo\u0075r-primary: oklch(0.6 0.1 250);"],
          ],
          passes: [
            ["src/render/pdf/types.ts", "  colorSpace: string;"],
            ["src/ui/design/tokens.css", "  --color-primary: oklch(0.6 0.1 250);"],
          ],
        },
      },
      {
        kind: "rg",
        pattern: BRITISH_WORDS,
        paths: ["."],
        include: ["*.ts", "*.tsx", "*.mjs", "*.css"],
        ignoreCase: true,
        level: "warn",
        triage:
          "A public export spelled the British way is renamed only as a breaking change of its own; a private identifier, a comment or a message is the defect.",
        examples: {
          hits: [
            ["src/auth/web/guards.ts", "export function requireEnrolment(): Middleware {"],
            ["src/http/headers.ts", "// The header is normalised before the match."],
          ],
          passes: [
            ["src/http/headers.ts", "// The header is normalized before the match."],
            ["src/auth/web/guards.ts", "if (otherwise && promise) return exercise;"],
          ],
        },
      },
    ],
  },
]);
