import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "apps-boundaries-log-pii",
    statement: "A log record shall not contain user-identifiable or credential data, on any channel.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:log|logger)\.(?:debug|info|warn|error)\(.*(?:(?:\b|_)(?:email|password|token|secret|ip)|[a-z](?:Email|Password|Token|Secret|Ip))\s*[:,}]`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage:
          "A field carrying a hash, a boolean or a redacted form of the value is fine; one carrying the raw address, credential or IP is the defect.",
        examples: {
          hits: [
            ["src/routes/auth.ts", 'logger.info("signed in", { email: user.email });'],
            ["src/routes/auth.ts", 'logger.info("signed in", { email });'],
            ["src/routes/auth.ts", 'log.warn("refused", { id, password });'],
            ["src/routes/auth.ts", 'logger.debug("lookup", { userEmail: address });'],
            ["src/routes/auth.ts", 'logger.error("rotate", { user_token: value });'],
          ],
          passes: [
            ["src/routes/auth.ts", 'logger.info("signed in", { userId: user.id });'],
            ["src/routes/auth.ts", 'logger.info("skipped", { skip, count });'],
          ],
        },
      },
    ],
  },
  {
    id: "apps-boundaries-log-stack",
    statement: "A log record bound for a persisted channel shall not carry a stack trace.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:log|logger)\.(?:debug|info|warn|error)\(.*\.stack\b`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage:
          "A record that only a development console sink receives is fine; one that reaches a persisted channel, such as a KV or D1 log store, is the defect.",
        examples: {
          hits: [["src/app/errors.ts", 'logger.error("request failed", { requestId, stack: error.stack });']],
          passes: [["src/app/errors.ts", 'logger.error("request failed", { requestId, error: error.message });']],
        },
      },
    ],
  },
  {
    id: "apps-boundaries-log-redaction",
    statement: "Code shall not relax the platform's default log redaction without a reviewed exception recorded where the configuration lives.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`allow-unredacted-logs|defineLogRedaction\(\s*\{[^}]*\ballow\s*:`,
        paths: ["src/"],
        exclude: ["*.test.*"],
        level: "warn",
        triage: "A hit with a reviewed exception recorded beside the configuration is fine; any other hit is the defect.",
        examples: {
          hits: [
            ["src/app/logging.ts", 'const log = createLogger("app", { redact: "allow-unredacted-logs" });'],
            ["src/app/logging.ts", 'const redact = defineLogRedaction({ allow: ["sessionCount"] });'],
          ],
          passes: [["src/app/logging.ts", 'const redact = defineLogRedaction({ also: ["handle"] });']],
        },
      },
    ],
  },
  {
    id: "apps-boundaries-log-fields",
    statement: "Code shall pass a log record's data as discrete key-value fields, not interpolated into its message string.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:log|logger)\.(?:debug|info|warn|error)\(\s*\x60[^\x60]*\$\{`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage: "A build-time script printing progress to a terminal writes no log record; a runtime logger call is the defect.",
      },
    ],
  },
  {
    id: "apps-boundaries-required-false",
    statement: "CSRF verification, authentication middleware, origin and Referer checks and signature validation shall not take `required: false`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`required:\s*false\s*[,}]`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage:
          "A resolver for a non-security feature, such as a log store, takes it legitimately; one feeding CSRF, authentication, origin or signature verification is the defect.",
      },
    ],
  },
  {
    id: "apps-boundaries-private-cache",
    statement: "A response whose body depends on who asked shall be `private` or `no-store`, not `public`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bpublic\s*,\s*(?:s-)?max-age|max-age=\d+\s*,\s*public|["']public["']`,
        paths: ["src/"],
        ignoreCase: true,
        level: "warn",
        triage:
          "A response identical for every reader, such as an asset or a page that reads no session, is correctly `public`; one that reads the session, names the visitor or sets a cookie is the defect.",
      },
    ],
  },
]);
