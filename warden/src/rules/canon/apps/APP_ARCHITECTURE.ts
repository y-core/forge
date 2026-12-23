import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "app-architecture-worker-factory",
    statement:
      "An application shall be assembled in one exported factory that takes every deployment difference as a parameter, not exported as an app built at module scope.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^(?:export\s+default\s+(?:createApp\b|app\b)|(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*createApp\b)`,
        paths: ["src/"],
        level: "fail",
        examples: {
          hits: [
            ["src/worker.ts", "export default createApp<Bindings>({ config: appConfig });"],
            ["src/worker.ts", "export const app = createApp<Bindings>({ config: appConfig });"],
            ["src/worker.ts", "export default app;"],
            ["src/worker.ts", "const worker = createApp<Bindings>({ config: appConfig });"],
            ["src/worker.ts", "let app = createApp<Bindings>({ config: appConfig });"],
          ],
          passes: [
            ["src/worker.ts", "export default createWorker(securityHeaders);"],
            ["src/worker.ts", "export function createWorker(security: SecurityHeadersOptions) {"],
            ["src/worker.ts", "  const app = createApp<Bindings>({ config: appConfig, security });"],
          ],
        },
      },
    ],
  },
  {
    id: "app-architecture-model-directory",
    statement: "An application shall keep its domain types and schemas in `model/`, not in a directory named for a location such as `core/`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^(?:export|import)\b`,
        paths: ["src/core/", "src/domain/"],
        level: "warn",
        triage:
          "A module holding domain types or schemas under `src/core/` or `src/domain/` is the defect; one holding no domain content is a placement question for review, since it belongs in a layer §2a names.",
        examples: { hits: [["src/core/user.ts", "export interface User {"]], passes: [["src/model/user.ts", "export interface User {"]] },
      },
    ],
  },
  {
    id: "app-architecture-no-internal-barrel",
    statement:
      "An application's own code shall import each symbol from the file that declares it, and the application shall define no `mod` or `index` barrel to import it through.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:from|import|require)\s*\(?\s*["']\.\.?(?:(?:/[^"'\n]*)?/(?:mod|index)(?:\.[cm]?[jt]sx?)?|(?:/\.\.)*/?)["']`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        level: "fail",
        examples: {
          hits: [
            ["src/controllers/home.ts", 'import { renderHome } from "../views/mod";'],
            ["src/controllers/home.ts", 'import { siteService } from "../services/index.ts";'],
            ["src/app/handlers.ts", 'export { home } from "./mod";'],
            ["src/views/home.tsx", 'import { Card } from "./index";'],
            ["src/views/home.tsx", 'import { Card } from ".";'],
            ["tests/app.test.ts", 'const app = await import("../src/app/mod.ts");'],
          ],
          passes: [
            ["src/controllers/home.ts", 'import { renderHome } from "../views/home";'],
            ["src/controllers/home.ts", 'import { siteService } from "../services/site";'],
            ["src/views/home.tsx", 'import { Card } from "./models/card";'],
            ["src/worker.ts", 'import { createApp } from "@y-core/forge/app";'],
          ],
        },
      },
      { kind: "step", label: "validate-app-barrels" },
    ],
  },
  {
    id: "app-architecture-controller-imports-controller",
    statement: "A controller shall not import another controller.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "app-architecture-service-imports-ui",
    statement: "A service shall not import a controller or a view.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "app-architecture-view-imports-service",
    statement: "A view shall not import a service or a controller, because every value it renders was resolved before it was called.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "app-architecture-view-reads-config",
    statement: "A view shall not read config.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^\s*import\s+(?!type\b)[^;]*from\s+["'](?:[^"']*/app/config|@y-core/forge/config)["']|\.get\(\s*c\.env\s*\)`,
        paths: ["src/views/"],
        pcre: true,
        level: "fail",
        examples: {
          hits: [
            ["src/views/home.tsx", 'import { appConfig } from "../app/config";'],
            ["src/views/home.tsx", "const config = appConfig.get(c.env);"],
          ],
          passes: [
            ["src/views/home.tsx", 'import type { AppConfig } from "../app/config";'],
            ["src/controllers/home.ts", 'import { appConfig } from "../app/config";'],
          ],
        },
      },
      {
        kind: "rg",
        pattern: String.raw`^\s*\}\s*from\s+["'](?:[^"']*/app/config|@y-core/forge/config)["']`,
        paths: ["src/views/"],
        level: "warn",
        triage: "The last line of an `import type` spread over several lines is fine; one that imports a value is the defect.",
        examples: { hits: [["src/views/home.tsx", '} from "../app/config";']], passes: [["src/views/home.tsx", '} from "./models/card";']] },
      },
    ],
  },
  {
    id: "app-architecture-context-typed-accessor",
    statement: "Code shall read and write a context value that middleware sets through a typed accessor, not through a string-keyed variables bag.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:c|ctx|context)\.(?:get|set)\(\s*["'\x60]`,
        paths: ["src/"],
        level: "warn",
        triage:
          "A `get` or `set` on something that is no request context — a `Map` or a `URLSearchParams` that happens to be named `c` — is fine; a request-context read or write by string key is the defect (APP_ARCHITECTURE.md §3b).",
        examples: {
          hits: [
            ["src/controllers/contact.ts", 'const nonce = c.get("nonce");'],
            ["src/app/middleware.ts", "ctx.set('requestId', id);"],
          ],
          passes: [
            ["src/controllers/contact.ts", "const nonce = nonceVar.get(c);"],
            ["src/controllers/contact.ts", 'const host = c.request.headers.get("host");'],
          ],
        },
      },
    ],
  },
  {
    id: "app-architecture-dev-policy-module",
    statement:
      "An application shall express a development environment's weaker policy as a module the build selects, not as a runtime flag or a second entry.",
    detectors: [{ kind: "step", label: "validate-dev-boundary" }],
  },
  {
    id: "app-architecture-one-relax-alias",
    statement: "An application shall declare one `imports` alias with a `forge-dev` target, never a second alias or file pair.",
    detectors: [{ kind: "step", label: "validate-dev-boundary" }],
  },
  {
    id: "app-architecture-handler-no-nesting",
    statement: "A controller shall return early once per failure, with no block nested inside another and no `else` after a `return`.",
    detectors: [
      { kind: "lint", key: "eslint/max-depth" },
      { kind: "lint", key: "eslint/no-else-return" },
    ],
  },
]);
