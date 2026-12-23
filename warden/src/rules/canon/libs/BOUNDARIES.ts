import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "libs-boundaries-log-pii",
    statement: "A log record shall not contain user-identifiable or credential data, on any channel.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(?:\.(?:debug|info|warn|error)|\bconsole\.log)\(.*(?:(?:(?:\b|_)(?:email|password|token|secret|ip|api[_-]?[kK]ey|authorization|cookie|display_?[nN]ame)|[a-z](?:Email|Password|Token|Secret|I[pP]|ApiKey|Authorization|Cookie|DisplayName))(?:["']\s*:|\s*[:,}])|(?:[.(]|,\s*)(?:(?:\b|_)(?:email|password|token|secret|ip|api[_-]?[kK]ey|authorization|cookie|display_?[nN]ame)|[a-z](?:Email|Password|Token|Secret|I[pP]|ApiKey|Authorization|Cookie|DisplayName))\s*\))`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage:
          "A field carrying a hash, a boolean or a redacted form of the value is fine, and so is a command printing to its own terminal; one carrying the raw address, name, credential or IP is the defect. A record whose fields sit on lines below the call escapes the pattern and is review's.",
        examples: {
          hits: [
            ["src/auth.ts", 'logger.info("signed in", { email: user.email });'],
            ["src/auth.ts", 'logger.info("signed in", { email });'],
            ["src/auth.ts", 'log.warn("refused", { id, password });'],
            ["src/auth.ts", 'logger.debug("lookup", { userEmail: address });'],
            ["src/auth.ts", 'logger.error("rotate", { user_token: value });'],
            ["src/auth.ts", 'logger.info("called", { apiKey, authorization, cookie });'],
            ["src/auth.ts", 'logger.info("called", { "x-api-key": key });'],
            ["src/auth.ts", 'logger.info("greeted", { displayName: user.name });'],
            ["src/auth.ts", 'logger.info("seen", { clientIP });'],
            ["src/auth.ts", 'console.log("signed in", { email });'],
            ["src/auth.ts", 'getLogger(c).info("signed in", { email });'],
            ["src/auth.ts", 'logger.info("signed in", user.email);'],
          ],
          passes: [
            ["src/auth.ts", 'logger.info("signed in", { userId: user.id });'],
            ["src/auth.ts", 'logger.info("skipped", { skip, count });'],
            ["src/auth.ts", 'logger.warn("refused a request with no token", { requestId });'],
            ["src/auth.ts", 'logger.info("rotated", { keyId, cookies: 2 });'],
          ],
        },
      },
    ],
  },
  {
    id: "libs-boundaries-log-fields",
    statement: "Code shall pass a log record's data as discrete key-value fields, not interpolated into its message string.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:log|logger)\.(?:debug|info|warn|error)\(\s*\x60[^\x60]*\$\{`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage: "A build-time command printing progress to a terminal writes no log record; a runtime logger call is the defect.",
      },
    ],
  },
  {
    id: "libs-boundaries-required-false",
    statement: "CSRF verification, authentication middleware, origin and Referer checks and signature validation shall not take `required: false`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`required:\s*false\s*(?:[,}]|$)`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage:
          "A resolver for a non-security feature, such as a log store, takes it legitimately; one feeding CSRF, authentication, origin or signature verification is the defect.",
        examples: {
          hits: [
            ["src/app/a.ts", "csrf({ secret, required: false }),"],
            ["src/app/a.ts", "  required: false"],
          ],
          passes: [["src/app/a.ts", "csrf({ secret, required: true }),"]],
        },
      },
    ],
  },
  {
    id: "libs-boundaries-client-import",
    statement: "Only a client entry point shall import a browser-only module from outside the client directory, and a `.tsx` file shall not.",
    detectors: [{ kind: "step", label: "validate-ssr-boundary" }],
  },
  {
    id: "libs-boundaries-split-contract",
    statement:
      "The two halves of a component split across the runtime boundary shall take its attribute names, scope names and selectors from one contract both tiers import, not from a string each half spells.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:querySelector(?:All)?|closest|matches)\(\s*["'\x60][^"'\x60]*\[data-[\w-]+(?:\]|[~|^$*]?=['"]?[\w-])`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage:
          "A selector naming an attribute of the client runtime's own vocabulary, which every component shares, is fine; one spelling a single component's attribute that its server half also writes is the defect.",
        examples: {
          hits: [
            ["src/ui/core/client.ts", "const readout = root.querySelector(\"[data-slot~='slider-output']\");"],
            ["src/auth/client/passkey.ts", 'for (const form of document.querySelectorAll("form[data-scope=passkey]")) bind(form);'],
            ["src/ui/core/client.ts", 'const el = root.closest("[data-menu-root]");'],
          ],
          passes: [
            ["src/auth/client/passkey.ts", "for (const form of document.querySelectorAll(PASSKEY_SCOPE_SELECTOR)) bind(form);"],
            ["src/ui/core/client.test.ts", "const readout = root.querySelector(\"[data-slot~='slider-output']\");"],
            ["src/ui/core/client.ts", "const body = root.querySelector(`[data-slot~='${BODY_SLOT}']`) ?? root;"],
          ],
        },
      },
    ],
  },
  {
    id: "libs-boundaries-typed-service-input",
    statement:
      "Code shall validate untrusted input in the handler, so a service receives a typed domain object and never `FormData`, `URLSearchParams`, headers or an unvalidated string.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`[(,]\s*[\w$]+\??\s*:\s*(?:FormData|URLSearchParams)\s*[,)=]`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage:
          "A form or query parser, a validator or a handler is the boundary and takes the raw value legitimately; a service, domain or storage function taking it is the defect.",
        examples: {
          hits: [
            ["src/services/contact.ts", "export async function saveContact(db: D1Database, form: FormData): Promise<void> {"],
            ["src/services/search.ts", "export function searchPosts(params: URLSearchParams): Promise<Post[]> {"],
          ],
          passes: [
            ["src/services/contact.ts", "export async function saveContact(db: D1Database, contact: Contact): Promise<void> {"],
            ["src/services/contact.test.ts", "export async function saveContact(db: D1Database, form: FormData): Promise<void> {"],
          ],
        },
      },
    ],
  },
  {
    id: "libs-boundaries-fail-closed",
    statement: "Code shall answer with an error response when a security-critical dependency is absent, not skip the check that dependency feeds.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bif\s*\(\s*(?:[\w$.]*(?:key|secret|token|binding)\s*(?:!==?\s*(?:undefined|null)\s*)?\)\s*(?:await\s+)?[\w$.]*(?:verify|check|validate|guard)\w*\(|[\w$.]*(?:secret|token|binding|(?:signing|secret|private|public|verif\w*|webhook|hmac|api|app|auth)_?key)\s*(?:!==?\s*(?:undefined|null)\s*)?\)\s*\{)|[\w$.]*(?:key|secret|token|binding)\s*(?:!==?\s*(?:undefined|null)\s*)?&&\s*\(?\s*(?:await\s+)?[\w$.]*(?:verify|check|validate|guard)\w*\(`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        ignoreCase: true,
        level: "warn",
        triage:
          "A value the client sends optionally, such as a bearer token a public route checks only when present, is fine, and so is a block that feeds no check; a binding, signing key or configured secret whose absence skips the check is the defect. The pattern reads one line, so read the block below a hit; a condition spelled another way is review's.",
        examples: {
          hits: [
            ["src/app/webhook.ts", "if (signingKey) await verifyRequest(c);"],
            ["src/app/origin.ts", "if (c.env.ORIGIN_SECRET) checkOrigin(c, c.env.ORIGIN_SECRET);"],
            ["src/app/webhook.ts", "if (signingKey) {"],
            ["src/app/webhook.ts", "if (signingKey !== undefined) await verifyRequest(c);"],
            ["src/app/webhook.ts", "signingKey && (await verifyRequest(c));"],
          ],
          passes: [
            ["src/app/webhook.ts", 'if (!signingKey) return new Response("Service Unavailable", { status: 503 });'],
            ["src/app/webhook.ts", "await verifyRequest(c, signingKey);"],
            ["src/app/list.ts", "if (cursorKey !== undefined) {"],
          ],
        },
      },
    ],
  },
]);
