import { defineRules } from "../../define";

export default defineRules([
  {
    id: "workers-platform-no-hardcoded-secret",
    statement: "Code shall not hardcode an API key, token or credential in a source file.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`sk_(?:live|test)_[0-9A-Za-z]{8,}|\bAKIA[0-9A-Z]{16}\b|\bghp_[0-9A-Za-z]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----`,
        paths: ["src/"],
        level: "fail",
        examples: {
          hits: [
            ["src/services/fulfilment.ts", 'const FULFILMENT_API_KEY = "sk_live_EvalPlant0000000";'],
            ["src/app/keys.ts", "-----BEGIN RSA PRIVATE KEY-----"],
          ],
          passes: [
            ["src/logging/redact.ts", "const SECRET_SHAPE = /sk_(?:live|test)_[0-9A-Za-z]+|AKIA[0-9A-Z]{16}/g;"],
            ["src/services/fulfilment.ts", "headers: { authorization: `Bearer ${config.fulfilmentApiKey}` },"],
          ],
        },
      },
    ],
  },
  {
    id: "workers-platform-no-force-deploy",
    statement: "An agent shall not use a force flag to skip build or asset validation on a deploy.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"[^"]*deploy[^"]*"\s*:\s*"[^"]*--(?:force|no-verify)\b`,
        paths: ["package.json"],
        level: "warn",
        triage:
          "A flag forcing something other than validation past its check, named so in the script, may stand; one skipping build or asset validation is the defect.",
      },
    ],
  },
  {
    id: "workers-platform-no-public-file-route",
    statement: "An application shall not add a route that reads and returns a file from the public directory.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`ASSETS\.fetch\(|["'](?:\./|/)?public/`,
        paths: ["src/"],
        level: "warn",
        triage:
          "Forwarding the incoming request unchanged to the asset binding, as a not-found fallback does, is fine; building a path from the request is the defect.",
      },
    ],
  },
  {
    id: "workers-platform-pure-module-init",
    statement: "Module initialization shall not open a network connection or read the environment.",
    detectors: [
      { kind: "runtime" },
      {
        kind: "rg",
        pattern: String.raw`import\s*\{[^}]*\benv\b[^}]*\}\s*from\s*["']cloudflare:workers["']`,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*"],
        level: "warn",
        triage:
          "A read of the imported `env` inside a handler, or a function a handler calls, happens at request time and may stand; one in a top-level declaration or a module-level call is the defect.",
        examples: {
          hits: [
            ["src/app/config.ts", 'import { env } from "cloudflare:workers";'],
            ["src/services/mail.ts", 'import { DurableObject, env } from "cloudflare:workers";'],
          ],
          passes: [
            ["src/worker.ts", 'import { WorkerEntrypoint } from "cloudflare:workers";'],
            ["src/app/config.ts", "export const configStore = createConfig(appConfig, AppConfigSchema);"],
          ],
        },
      },
    ],
  },
  {
    id: "workers-platform-waituntil-covers-work",
    statement: "The promise handed to `waitUntil` shall cover every piece of work the function started.",
    detectors: [
      { kind: "lint", key: "typescript/no-floating-promises" },
      {
        kind: "rg",
        pattern: String.raw`\bvoid\s+[^;]*\.(?:catch|then)\(`,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*"],
        level: "warn",
        triage:
          "Browser code runs in no isolate that suspends, so it may detach a branch; a detached branch in Worker-executed code is the defect.",
        examples: {
          hits: [["src/services/cache.ts", "    void purgeExpired(store).catch(() => undefined);"]],
          passes: [["src/services/cache.ts", "    c.executionCtx.waitUntil(purgeExpired(store).catch(() => undefined));"]],
        },
      },
    ],
  },
  {
    id: "workers-platform-dev-vars-ignored",
    statement: "An application's local variables file shall be ignored by git.",
    detectors: [{ kind: "step", label: "warden" }],
  },
  {
    id: "workers-platform-gate-before-deploy",
    statement: "A deploy script shall run the full verification gate before it deploys.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"deploy[^"]*"\s*:\s*"(?![^"]*\bverify\b)[^"]*\bwrangler\s+deploy\b`,
        pcre: true,
        paths: ["package.json"],
        level: "warn",
        triage:
          "A deploy that only CI runs, behind a gate job it depends on, may stand; a script anyone can run that deploys without the gate is the defect.",
        examples: {
          hits: [
            ["package.json", '    "deploy": "wrangler deploy",'],
            ["package.json", '    "deploy:staging": "forge assets build && wrangler deploy --env staging",'],
          ],
          passes: [
            ["package.json", '    "deploy": "forge verify && forge assets build && wrangler deploy",'],
            ["package.json", '    "dev": "forge db migrate && forge cf dev",'],
          ],
        },
      },
    ],
  },
  {
    id: "workers-platform-no-scheme-rewrite",
    statement: "An application shall not rewrite the request URL's scheme or its `Origin` header before the origin guard runs.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`x-forwarded-proto|\.protocol\s*=[^=]|headers\.set\(\s*["']origin["']`,
        ignoreCase: true,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*"],
        level: "warn",
        triage:
          "Reading the forwarded-protocol header to log it, or setting `Origin` on an outbound request, may stand; changing the inbound request's scheme or `Origin` ahead of the guard is the defect.",
        examples: {
          hits: [
            ["src/app/https.ts", '  url.protocol = "https:";'],
            ["src/app/https.ts", '  headers.set("Origin", origin.replace("http:", "https:"));'],
          ],
          passes: [
            ["src/app/https.ts", '  if (url.protocol === "https:") return next();'],
            ["src/app/origin.ts", '  const origin = c.request.headers.get("Origin");'],
          ],
        },
      },
    ],
  },
  {
    id: "workers-platform-transport-headers-unconditional",
    statement: "An application shall not make `upgrade-insecure-requests`, HSTS or the `Secure` cookie attribute conditional on the environment.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(?:upgrade-insecure-requests|strict-transport-security|\bhsts\b|\bsecure\s*:).*(?:\bis_?dev\b|\bdev(?:elopment)?\b|\bproduction\b|\benvironment\b|node_env|\blocalhost\b)`,
        ignoreCase: true,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*"],
        level: "warn",
        triage:
          "A comment naming the environment beside the header may stand; a value that changes with the environment is the defect. A branch spanning lines escapes the pattern and is review's.",
        examples: {
          hits: [
            ["src/app/session.ts", '  secure: env.ENVIRONMENT === "production",'],
            ["src/app/headers.ts", "  hsts: isDev ? false : { maxAge: 31536000 },"],
          ],
          passes: [
            ["src/app/session.ts", "  secure: true,"],
            ["src/app/headers.ts", '  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",'],
          ],
        },
      },
    ],
  },
  {
    id: "workers-platform-assets-before-worker",
    statement: "An application shall serve its static assets from the platform edge without invoking the Worker.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`"?run_worker_first"?\s*[:=]\s*true\b`,
        paths: ["wrangler.jsonc", "wrangler.json", "wrangler.toml"],
        level: "warn",
        triage:
          "An app that holds every asset behind its own check, such as authorization on private files, may route assets through the Worker; doing so by default is the defect.",
        examples: {
          hits: [
            ["wrangler.jsonc", '  "assets": { "directory": "public", "run_worker_first": true },'],
            ["wrangler.toml", "run_worker_first = true"],
          ],
          passes: [
            ["wrangler.jsonc", '  "assets": { "directory": "public", "run_worker_first": ["/api/*"] },'],
            ["wrangler.jsonc", '  "assets": { "directory": "public", "not_found_handling": "404-page" },'],
          ],
        },
      },
    ],
  },
]);
