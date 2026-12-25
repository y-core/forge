import { defineRules } from "../../define";

const FORGE_DEPLOY = String.raw`\bforge\s+cf\s+(?:deploy|upload|preview)\b(?![^"&|;]*\s--check\b)`;

// `x || forge verify` skips the gate when `x` passes, so a gate opens the script or follows `&&` or `;`.
const FULL_GATE = String.raw`(?:(?<=")|(?<=&&)|(?<=;))\s*(?:\w+=\S+\s+)*(?:(?:bunx|npx|bun(?:\s+run)?)\s+)?(?:forge\s+)?verify`;

export const rules = defineRules([
  {
    id: "workers-platform-no-hardcoded-secret",
    statement: "Code shall not hardcode an API key, token or credential in a source file.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b[rs]k_(?:live|test)_[0-9A-Za-z]{8,}|\bAKIA[0-9A-Z]{16}\b|\bgh[oprsu]_[0-9A-Za-z]{20,}|\bgithub_pat_[0-9A-Za-z_]{20,}|\bwhsec_[0-9A-Za-z+/=]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----`,
        paths: ["."],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*", "*.fixture.*", "*.md"],
        level: "fail",
        examples: {
          hits: [
            ["src/services/fulfilment.ts", 'const FULFILMENT_API_KEY = "sk_live_EvalPlant0000000";'],
            ["src/app/keys.ts", "-----BEGIN RSA PRIVATE KEY-----"],
            ["config/billing.config.ts", 'export const billing = { key: "sk_live_EvalPlant0000000" };'],
            ["wrangler.jsonc", '    "FULFILMENT_API_KEY": "sk_live_EvalPlant0000000"'],
            ["src/services/repos.ts", 'const auth = "github_pat_EvalPlant000000000000";'],
            ["src/services/webhook.ts", 'const signing = "whsec_EvalPlant000000000";'],
          ],
          passes: [
            ["src/logging/redact.ts", "const SECRET_SHAPE = /sk_(?:live|test)_[0-9A-Za-z]+|AKIA[0-9A-Z]{16}/g;"],
            ["src/services/fulfilment.ts", "headers: { authorization: `Bearer ${config.fulfilmentApiKey}` },"],
            ["tests/workerd/billing.workerd.ts", 'const KEY = "sk_test_EvalPlant0000000";'],
          ],
        },
      },
      {
        kind: "rg",
        pattern: String.raw`(?:key|secret|token|password)["']?\s*(?::\s*string\s*)?[:=]\s*["'\x60](?=(?:[^"'\x60]*\d){3})[0-9A-Za-z+/_=-]{20,}["'\x60]`,
        pcre: true,
        paths: ["."],
        include: ["*.ts", "*.tsx", "*.js", "*.mjs", "wrangler.*"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*", "*.fixture.*"],
        ignoreCase: true,
        level: "warn",
        triage:
          "A value meant to be public, such as a Turnstile site key or a public signing key, or an identifier that authenticates nothing, is fine; one the holder could use as a credential is the defect.",
        examples: {
          hits: [
            ["src/app/config.ts", 'const API_KEY = "d41d8cd98f00b204e9800998ecf8427ed41d8cd98f00b204e9800998ecf8427e";'],
            ["src/app/config.ts", 'const turnstileSecretKey = "0x4AAAAAAAEvalPlant000000000";'],
            ["wrangler.jsonc", '    "SESSION_SECRET": "d41d8cd98f00b204e9800998ecf8427e"'],
          ],
          passes: [
            ["src/app/config.ts", "const API_KEY = config.fulfilmentApiKey;"],
            ["src/app/config.ts", 'const storageKey = "sidebar-collapsed-sections-v2";'],
            ["src/app/config.test.ts", 'const API_KEY = "d41d8cd98f00b204e9800998ecf8427e";'],
          ],
        },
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
        pattern: String.raw`\bvoid\s+[^;]*\.(?:catch|then)\(|(?:^\s*|[;{>]\s*)void\s+[\w$.?]+\(`,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*"],
        level: "warn",
        triage:
          "Browser code runs in no isolate that suspends, so it may detach a branch; a detached branch in Worker-executed code is the defect.",
        examples: {
          hits: [
            ["src/services/cache.ts", "    void purgeExpired(store);"],
            ["src/services/cache.ts", "    void purgeExpired(store).catch(() => undefined);"],
          ],
          passes: [
            ["src/services/cache.ts", "  purge(store: Store): void {"],
            ["src/services/cache.ts", "    c.executionCtx.waitUntil(purgeExpired(store).catch(() => undefined));"],
          ],
        },
      },
    ],
  },
  {
    id: "workers-platform-local-secrets-ignored",
    statement: "An application's `.forge/` directory, which holds its local secret values, shall be ignored by git.",
    detectors: [{ kind: "step", label: "warden" }],
  },
  {
    id: "workers-platform-gate-before-deploy",
    statement:
      "A deploy script shall run the full verification gate, skip no validation with a force flag, then deploy only through `forge cf deploy`, `forge cf upload` or `forge cf preview`, with nothing after `--`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bwrangler(?:@\S+)?\s+(?:(?:(?:--(?:env|config|cwd|env-file)|-[ec])\s+\S+|(?!(?:--(?:env|config|cwd|env-file)|-[ec])\s)--?[\w-]+(?:=\S+)?)\s+)*(?:deploy\b|versions\s+upload\b|preview\b(?!\s+(?:delete|secret|base-config)\b))(?![^"\n]*--dry-run)|\bcloudflare/wrangler-action\b|\bforge\s+cf\s+(?:deploy|upload|preview)\b[^"\n]*\s--(?=[\s"]|$)`,
        pcre: true,
        paths: ["package.json", ".github/workflows/"],
        level: "fail",
        examples: {
          hits: [
            ["package.json", '    "deploy": "wrangler deploy",'],
            ["package.json", '    "deploy": "wrangler --env production deploy",'],
            ["package.json", '    "deploy": "wrangler -c w.jsonc deploy",'],
            ["package.json", '    "deploy": "forge verify && forge assets build && wrangler deploy",'],
            ["package.json", '    "upload:staging": "forge verify && bunx wrangler@4 versions upload --env staging",'],
            ["package.json", '    "deploy": "forge verify && forge assets build && forge cf deploy -- --keep-vars",'],
            [".github/workflows/deploy.yml", "      - uses: cloudflare/wrangler-action@v3"],
            [".github/workflows/deploy.yml", "        run: npx wrangler deploy --env production"],
          ],
          passes: [
            ["package.json", '    "deploy": "forge verify && forge assets build && forge cf deploy",'],
            ["package.json", '    "deploy:staging": "forge verify && forge assets build && forge cf deploy --env staging",'],
            ["package.json", '    "preview": "forge verify && forge assets build && forge cf preview --preview-name pr-42",'],
            ["package.json", '    "check:bundle": "wrangler deploy --dry-run --outdir dist",'],
            ["package.json", '    "preview:clean": "wrangler preview delete --name pr-42",'],
            ["package.json", '    "logs": "wrangler --env preview tail",'],
            ["package.json", '    "wrangler": "^4.164.0",'],
          ],
        },
      },
      {
        kind: "rg",
        pattern: String.raw`"\s*:\s*"(?!(?:(?!${FORGE_DEPLOY})[^"])*?${FULL_GATE}\s*&&(?:[^"|;&]|&&|>&)*${FORGE_DEPLOY})[^"]*${FORGE_DEPLOY}|"\s*:\s*"(?=[^"]*${FORGE_DEPLOY})[^"]*--(?:force|no-verify)\b|"[^"]*(?:deploy|upload|preview)[^"]*"\s*:\s*"[^"]*--(?:force|no-verify)\b`,
        pcre: true,
        paths: ["package.json"],
        level: "warn",
        triage:
          "A deploy script that Workers Builds runs after a build command that runs the gate (`forge verify`) may stand, as may a gate reached through a script of another name, and a flag forcing something other than validation, named so in the script; a script anyone can run that deploys without the whole gate passing first, or a flag skipping build or asset validation, is the defect.",
        examples: {
          hits: [
            ["package.json", '    "deploy": "forge assets build && forge cf deploy",'],
            ["package.json", '    "upload:staging": "forge assets build && forge cf upload --env staging --preview-alias staging",'],
            ["package.json", '    "deploy": "forge verify && forge assets build --force && forge cf deploy",'],
            ["package.json", '    "deploy": "forge cf deploy && forge verify",'],
            ["package.json", '    "deploy": "forge verify --only lint && forge cf deploy",'],
            ["package.json", '    "deploy": "forge verify ; forge cf deploy",'],
            ["package.json", '    "ship": "forge cf deploy",'],
            ["package.json", '    "predeploy": "git commit --no-verify -am release",'],
            ["package.json", '    "deploy": "wrangler deploy --force",'],
          ],
          passes: [
            ["package.json", '    "deploy": "forge verify && forge assets build && forge cf deploy",'],
            ["package.json", '    "deploy:check": "forge assets build && forge cf deploy --check",'],
            ["package.json", '    "dev": "forge assets build && forge cf dev",'],
            ["package.json", '    "db:reset": "forge db reset --force",'],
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
        pattern: String.raw`(?:upgrade-insecure-requests|strict-transport-security|\bhsts\b|\bsecure\s*:).*(?:\bis_?(?:dev(?:elopment)?|prod(?:uction)?)\b|\bdev(?:elopment)?\b|\bprod(?:uction)?\b|\benvironment\b|node_env|\blocalhost\b)|(?:\bis_?(?:dev(?:elopment)?|prod(?:uction)?)\b|\bdev(?:elopment)?\b|\bprod(?:uction)?\b|\benvironment\b|node_env|\blocalhost\b).*(?:upgrade-insecure-requests|strict-transport-security|\bhsts\b|\bsecure\s*:)`,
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
            ["src/app/session.ts", "  secure: isProduction,"],
            ["src/app/session.ts", "  secure: isProd,"],
            ["src/app/headers.ts", "  ...(isDev ? {} : { hsts: { maxAge: 31536000 } }),"],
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
        pattern: String.raw`"?run_worker_first"?\s*[:=]\s*(?:true\b|\[(?![^\]]*["']!/assets/\*["'])[^\]]*["']/\*["'])`,
        pcre: true,
        paths: ["wrangler.jsonc", "wrangler.json", "wrangler.toml"],
        level: "warn",
        triage:
          "An app that holds every asset behind its own check, such as authorization on private files, may route assets through the Worker; doing so by default is the defect. A list may stand when the app builds nothing under `/assets/`. One spanning lines escapes the pattern and is review's.",
        examples: {
          hits: [
            ["wrangler.jsonc", '  "assets": { "directory": "public", "run_worker_first": true },'],
            ["wrangler.toml", "run_worker_first = true"],
            ["wrangler.jsonc", '    "run_worker_first": ["/*", "!/static/*", "!/favicon.ico"],'],
            ["wrangler.toml", "run_worker_first = ['/*']"],
          ],
          passes: [
            ["wrangler.jsonc", '    "run_worker_first": ["/*", "!/assets/*", "!/robots.txt"],'],
            ["wrangler.jsonc", '  "assets": { "directory": "public", "run_worker_first": ["/api/*"] },'],
            ["wrangler.jsonc", '  "assets": { "directory": "public", "not_found_handling": "404-page" },'],
          ],
        },
      },
    ],
  },
]);
