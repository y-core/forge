import { BRITISH_WORDS } from "../../../checks/docs-style";
import { defineRules } from "../../define";

export const rules = defineRules([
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
        pcre: true,
        paths: ["."],
        include: ["*.ts", "*.tsx", "*.mjs", "*.css"],
        ignoreCase: true,
        level: "warn",
        triage:
          "A public export spelled the British way is renamed only as a breaking change of its own, and a name the fleet's tooling spells that way, such as `warden catalogue` and `CATALOGUE.md`, keeps its spelling wherever code names it (`PLAIN_LANGUAGE.md` §11a); any other private identifier, comment or message is the defect.",
        examples: {
          hits: [
            ["src/auth/web/guards.ts", "export function requireEnrolment(): Middleware {"],
            ["src/http/headers.ts", "// The header is normalised before the match."],
            ["src/storage/r2/serve.ts", "// A body the client cancelled is never read; the range is honoured."],
            ["src/ui/core/switch.tsx", "const unlabelled = true;"],
          ],
          passes: [
            ["src/http/headers.ts", "// The header is normalized before the match."],
            ["src/auth/web/guards.ts", "if (otherwise && promise) return exercise;"],
            ["src/ui/core/switch.tsx", '<button aria-labelledby={id} data-labelledby="x" />'],
          ],
        },
      },
    ],
  },
]);
