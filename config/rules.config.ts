import { UI_DESIGN_RULES } from "../src/ui/design/rules";
import { defineRules } from "../warden/src/rules/define";

export const rules = defineRules([
  ...UI_DESIGN_RULES,
  {
    id: "forge-sql-tag-called-directly",
    statement:
      "Code shall not call `sql` as a function or assemble a fragment around a name the caller sent, and shall map the choice onto a fixed set of literal fragments instead.",
    detectors: [{ kind: "lint", key: "forge/sql-tag-called-directly" }],
  },
  {
    id: "forge-sql-explicit-transaction",
    statement:
      "Code shall not open or close a transaction with `BEGIN`, `COMMIT` or `ROLLBACK` in a runtime `sql` fragment, because `batch()` is the boundary.",
    detectors: [{ kind: "lint", key: "forge/sql-explicit-transaction" }],
  },
  {
    id: "forge-sql-delete-authorised",
    statement: "An application `DELETE` shall name who authorized it on the line before the `sql` fragment that runs it.",
    detectors: [{ kind: "lint", key: "forge/sql-delete-authorized" }],
  },
  {
    id: "forge-sql-in-loop",
    statement:
      "Code shall not make a D1 call per item, and shall bind the items' keys as one `json_each` parameter or load them through `createRowLoader` instead.",
    detectors: [{ kind: "lint", key: "forge/sql-in-loop" }],
  },
  {
    id: "forge-type-import-external",
    statement: "Every exported interface and type alias shall be declared in the `types.ts` of its own directory.",
    detectors: [{ kind: "lint", key: "forge/type-import-external" }],
  },
  {
    id: "forge-type-import-separation",
    statement: "A type shall be imported with `import type` as its own statement, not as an inline `type` specifier inside a value import.",
    detectors: [{ kind: "lint", key: "forge/type-import-separation" }],
  },
  {
    id: "forge-data-slot-before-spread",
    statement:
      "A component shall not write a literal `data-slot` before the forwarded `{...rest}` spread, which overrides it with the caller's token.",
    detectors: [{ kind: "lint", key: "forge/data-slot-before-spread" }],
  },
  {
    id: "forge-suppression-names-rule",
    statement: "Every `eslint-disable` or `oxlint-disable` directive shall name the rules it suppresses.",
    detectors: [
      { kind: "lint", key: "forge/suppression-names-rule" },
      // A rule-less `-line` or file-wide disable covers the lint rule's own report on it, so rg holds those forms in either spelling.
      {
        kind: "rg",
        pattern: String.raw`(?:(?://|/\*)|^\s*\*?)\s*(?:es|ox)lint-disable(?:-line|-next-line)?\s*(?:--.*?)?(?:\*/.*)?$`,
        pcre: true,
        paths: ["src/", "config/", "warden/", "tests/", "playwright.config.ts"],
        exclude: ["*.md", "rules.config.ts", "presets.test.ts", "comment-budget-parse.test.ts"],
        level: "fail",
        examples: {
          hits: [
            ["src/app/page.ts", "  debugger; // eslint-disable-line"],
            ["src/app/page.ts", "/* eslint-disable */"],
            ["src/app/page.ts", "  // eslint-disable-next-line -- generated"],
            ["src/app/page.ts", "  debugger; // eslint-disable-line -- see a*b"],
            ["src/app/page.ts", "eslint-disable"],
            ["src/app/page.ts", " * eslint-disable"],
            ["src/app/page.ts", "  debugger; // oxlint-disable-line"],
            ["src/app/page.ts", "/* oxlint-disable */"],
            ["src/app/page.ts", " * oxlint-disable"],
          ],
          passes: [
            ["src/app/page.ts", "  debugger; // eslint-disable-line no-debugger"],
            ["src/app/page.ts", "/* eslint-disable typescript/no-explicit-any */"],
            ["src/app/page.ts", "  // eslint-disable-next-line no-console -- the CLI writes to stdout"],
            ["src/app/page.ts", "  debugger; // eslint-disable-line no-debugger -- see a*b"],
            ["src/app/page.ts", " * eslint-disable no-console"],
            ["src/app/page.ts", "  debugger; // oxlint-disable-line no-debugger"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-test-engine-skip-first",
    statement: "A browser spec's `test.skip(browserName …)` shall be the first statement of the case it skips.",
    detectors: [{ kind: "step", label: "validate-cross-engine-tags" }],
  },
  {
    id: "forge-test-cross-engine-tag",
    statement:
      'A top-level block whose assertions read what the engine computes shall carry `{ tag: "@cross-engine" }`, and the tag shall be written nowhere else.',
    detectors: [{ kind: "step", label: "validate-cross-engine-tags" }],
  },
  {
    id: "forge-ui-recipe-respelled",
    statement:
      "A component in `src/ui` shall take a focus ring or disabled paint from the `@utility` recipe `forge-ui.css` publishes, not by spelling it out.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`focus-visible:ring-2|has-\[:focus-visible\]:ring|peer-focus-visible:ring|disabled:opacity-50|has-\[:disabled\]:opacity|has-\[select:disabled\]:opacity`,
        paths: ["src/ui"],
        exclude: ["*.test.*", "forge-ui.css", "src/ui/design/**"],
        level: "warn",
        triage:
          "One hit is legitimate: `Switch`'s `peer-focus-visible:ring-2` on the track, which reaches across a sibling that `&:has()` cannot; any other is a component re-spelling a recipe.",
      },
    ],
  },
  {
    id: "forge-valibot-facade",
    statement: "Code shall import `v` from the `validation` facade, not `valibot` directly, in a test as in source.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "forge-sibling-barrel-import",
    statement:
      "A module shall import a sibling namespace's concrete source file, not its `mod.ts` barrel, outside the `validation` exemption and the coverage set read off the published barrels.",
    detectors: [
      { kind: "lint", key: "eslint/no-restricted-imports" },
      {
        kind: "rg",
        pattern: String.raw`from "(?:\.\./)+(?![^"]*validation/mod")(?:[a-z-]+/)+mod"`,
        paths: ["src/", "warden/src/"],
        exclude: ["*.test.*", "*.browser.ts", "src/testing/coverage/components.ts", "warden/src/rules/canon/**"],
        pcre: true,
        level: "fail",
        examples: {
          hits: [
            ["src/session/cookie.ts", 'import { encode } from "../codec/mod";'],
            ["src/auth/tokens/codec.ts", 'import { sha256 } from "../../crypto/hash/mod";'],
            ["src/logging/kv-channel.ts", 'import { bytesToHex } from "../crypto/primitives/mod";'],
          ],
          passes: [
            ["src/logging/kv-channel.ts", 'import { bytesToHex } from "../crypto/primitives/bytes";'],
            ["src/form/parse.ts", 'import { v } from "../validation/mod";'],
            ["src/session/cookie.ts", 'import { encode } from "../codec/encode";'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-runtime-web-apis-only",
    statement: "Runtime source shall reach neither `Bun` nor a `node:` module, outside the build-time trees and the node-only `testing` modules.",
    detectors: [
      { kind: "lint", key: "import/no-nodejs-modules" },
      { kind: "lint", key: "eslint/no-restricted-imports" },
      {
        kind: "rg",
        pattern: String.raw`\bBun\.|(?:from|import)\s*\(?\s*["'](?:node:|bun["']|(?:fs|fs/promises|path|os|crypto|child_process|url|util|stream|buffer|events|module|worker_threads|zlib|net|http|https|tls|dns|assert|readline|vm|perf_hooks|async_hooks|process)["'])`,
        paths: ["src/"],
        exclude: [
          "src/tooling/**",
          "src/ui/assets/build/**",
          "src/testing/snapshot.ts",
          "src/testing/harness.ts",
          "src/testing/harness-config.ts",
          "**/*.test.ts",
          "**/*.test.tsx",
          "**/*.browser.ts",
          "**/*.md",
          "**/*.fixture.ts",
          "src/testing/d1/*.ts",
          "**/*.mjs",
          "**/*.d.ts",
        ],
        level: "fail",
        examples: {
          hits: [
            ["src/storage/kv/store.ts", 'import { file } from "bun";'],
            ["src/storage/kv/store.ts", 'import { readFileSync } from "fs";'],
            ["src/storage/kv/store.ts", 'const fs = await import("node:fs");'],
            ["src/storage/kv/store.ts", 'import "node:fs";'],
          ],
          passes: [
            ["src/storage/kv/store.ts", 'import { Headers } from "@remix-run/headers";'],
            ["src/tooling/cli/proc.ts", 'import { spawnSync } from "node:child_process";'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-client-timer-cleared",
    statement: "A browser controller shall clear every timer handle it starts in its disposer, and a poll's timer also when the poll succeeds.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`setTimeout\(|setInterval\(`,
        paths: ["src/ui/client/"],
        exclude: ["*.test.*", "*.browser.*", "*.fixture.*"],
        level: "warn",
        triage: "A hit is a defect only if the module's disposer does not clear the handle — read the disposer, not the call site.",
      },
    ],
  },
  {
    id: "forge-substring-markup",
    statement: "A test shall not assert on rendered HTML with a substring match.",
    detectors: [{ kind: "lint", key: "forge/exact-markup-assertion" }],
  },
  {
    id: "forge-icon-prop-narrow",
    statement: "Code shall type an icon prop with the glyph names the component renders, not as `ForgeIcon<string>`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:icon|\w+Icon)\??:\s*ForgeIcon(?:<string>)?\s*(?:[;,|\}]|$)`,
        paths: ["src/"],
        level: "fail",
        examples: {
          hits: [
            ["src/ui/core/types.ts", "  icon?: ForgeIcon<string> | undefined;"],
            ["src/ui/core/types.ts", "  loadingIcon?: ForgeIcon<string>;"],
            ["src/logging/viewer/components.tsx", "export const X: FC<{ data: D; icon: ForgeIcon<string> }> = () => null;"],
          ],
          passes: [["src/ui/core/types.ts", '  icon?: ForgeIcon<"check" | "close"> | undefined;']],
        },
      },
    ],
  },
  {
    id: "forge-remix-headers-facade",
    statement: "Only the `http` namespace shall import `@remix-run/headers`; every other module shall take its header classes from `http`.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "forge-auth-passkey-user-verification",
    statement: 'A passkey ceremony forge runs shall ask for `userVerification: "required"`, not `preferred` or `discouraged`.',
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`userVerification\s*[:=]\s*["'](preferred|discouraged)["']`,
        paths: ["src/auth/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/auth/passkey/options.ts", 'authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },'],
            ["src/auth/factors/passkey.ts", '  const userVerification = "discouraged";'],
          ],
          passes: [
            ["src/auth/passkey/options.ts", 'authenticatorSelection: { residentKey: "preferred", userVerification: "required" },'],
            ["src/auth/passkey/options.test.ts", 'ceremony({ userVerification: "discouraged" })'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-auth-prf-by-output",
    statement: "Code shall judge PRF support by a 32-byte result, not by `prf.enabled` or `getClientCapabilities()`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bprf\??\.enabled\b|\bprf\??\.?\[["']enabled|\benabled\b[^}]*\}\s*=\s*[^;]*\bprf\b|\bgetClientCapabilities\??\.?\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/auth/client/prf.ts", "if (results.prf?.enabled) return true;"],
            ["src/auth/client/prf.ts", "const { enabled } = results.prf;"],
            ["src/auth/client/prf.ts", "if (results.prf.enabled) return true;"],
            ["src/auth/client/prf.ts", "const capabilities = await PublicKeyCredential.getClientCapabilities();"],
          ],
          passes: [["src/auth/client/prf.test.ts", "expect(results.prf.enabled).toBe(true);"]],
        },
      },
    ],
  },
  {
    id: "forge-auth-recovery-codes-no-file",
    statement:
      "Code shall hand a recovery-code set over as a file only through `DownloadButton`, which builds it in the browser from the page: never a download endpoint, a `data:` link or a blob of its own.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`Content-Disposition|createObjectURL|data:text/|\bdownload\s*(?:=|/?>)|^\s*download\s*$|<a\b[^>]*\sdownload\b|\.download\b|["']download["']`,
        paths: ["src/auth/web/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/auth/web/views/recovery-codes.tsx", '<a download="codes.txt" href={href}>'],
            ["src/auth/web/views/recovery-codes.tsx", "<a href={href} download>"],
            ["src/auth/web/views/recovery-codes.tsx", '  download="codes.txt"'],
            ["src/auth/web/views/recovery-codes.tsx", "  download={filename}"],
            ["src/auth/web/views/recovery-codes.tsx", "  download"],
            ["src/auth/web/views/recovery-codes.tsx", "  download>"],
            ["src/auth/web/views/recovery-codes.tsx", "link.download = filename;"],
            ["src/auth/web/views/recovery-codes.tsx", 'link.setAttribute("download", filename);'],
            ["src/auth/web/actions.ts", 'headers.set("Content-Disposition", "attachment");'],
          ],
          passes: [
            [
              "src/auth/web/views/recovery-codes.tsx",
              "<DownloadButton value={file} filename={recoveryCodesFilename(host)} data-ref='recovery-download'>",
            ],
            ["src/auth/web/views/recovery-codes.tsx", "/** A new set shown once with its download, copy and print. */"],
            ["src/auth/web/views/recovery-codes.tsx", "        Download"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-auth-fixture-recovery-codes-confined",
    statement:
      "Outside tests, only `testing/totp` and the `forge auth user add` CLI shall import the fixture recovery-code derivation, whose codes are only as secret as the authenticator secret they come from.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(?:\bfrom\s+|\bimport\(\s*)["'][^"']*recovery-code-derivation(?:\.ts)?["']`,
        paths: ["src/"],
        exclude: [
          "src/testing/totp.ts",
          "src/tooling/auth/user.ts",
          "src/auth/factors/recovery-code-derivation.ts",
          "*.test.*",
          "**/*.browser.ts",
          "**/*.fixture.ts",
          "**/*.md",
          "**/*.mjs",
        ],
        level: "fail",
        examples: {
          hits: [
            ["src/auth/web/actions.ts", 'import { deriveRecoveryCodesFromSecret } from "../factors/recovery-code-derivation";'],
            ["src/auth/factors/recovery-code.ts", "import { decodeWrittenTotpSecret } from './recovery-code-derivation';"],
            ["src/auth/web/actions.ts", 'import { deriveRecoveryCodesFromSecret } from "../factors/recovery-code-derivation.ts";'],
            ["src/auth/web/actions.ts", 'const { deriveRecoveryCodesFromSecret } = await import("../factors/recovery-code-derivation");'],
          ],
          passes: [
            ["src/testing/totp.ts", 'import { deriveRecoveryCodesFromSecret } from "../auth/factors/recovery-code-derivation";'],
            ["src/auth/web/views/codes.test.tsx", 'import { deriveRecoveryCodesFromSecret } from "../../factors/recovery-code-derivation";'],
            ["src/auth/web/actions.ts", 'import { createRecoveryCodeFactor } from "../factors/recovery-code";'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-no-cookie-header-log",
    statement: "Code shall not log a request's `Cookie` header.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(log|logger|console)\.\w+\(.*[Cc]ookie`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "A message naming a cookie without carrying the header's value — a missing or refused session cookie — is legitimate; one passing the `Cookie` header, or a value read from it, is the defect.",
        examples: {
          hits: [["src/logging/request-logger.ts", 'logger.info("request", { cookie: request.headers.get("Cookie") });']],
          passes: [["src/logging/request-logger.ts", 'logger.info("request", { path });']],
        },
      },
    ],
  },
  {
    id: "forge-db-backup-tooling-only",
    statement:
      "The D1 pipeline — migrate, compose, seed, backup and restore — shall live in `tooling/db`, and no Worker-reachable module shall import it.",
    detectors: [{ kind: "step", label: "validate-import-boundary" }],
  },
  {
    id: "forge-db-migration-composed",
    statement: "Every migration file shall be one `forge db migrate compose` wrote, not one written or edited by hand.",
    detectors: [
      { kind: "step", label: "db:lint" },
      { kind: "db-lint", rule: "generated-edited" },
    ],
  },
  {
    id: "forge-db-no-autoincrement",
    statement: "No table shall key its `id` with `AUTOINCREMENT`, forge's own migration history table included.",
    detectors: [
      { kind: "step", label: "db:lint" },
      { kind: "db-lint", rule: "autoincrement" },
      {
        kind: "rg",
        pattern: String.raw`\bAUTOINCREMENT\b`,
        paths: ["src/"],
        include: ["*.sql", "companions.ts"],
        ignoreCase: true,
        level: "fail",
        examples: {
          hits: [
            ["src/auth/schema.sql", "  id INTEGER PRIMARY KEY AUTOINCREMENT,"],
            ["src/tooling/db/migrate/companions.ts", "  id INTEGER PRIMARY KEY autoincrement,"],
          ],
          passes: [["src/tooling/db/migrate/lint.ts", 'const RULE = "AUTOINCREMENT";']],
        },
      },
    ],
  },
  {
    id: "forge-db-drop-if-exists",
    statement: "A migration shall drop a table, index, view or trigger only with `IF EXISTS`, save the drop that ends a rebuild.",
    detectors: [{ kind: "db-lint", rule: "drop-no-if-exists" }],
  },
  {
    id: "forge-db-update-bounded",
    statement: "A migration or seed shall not run an `UPDATE … SET` without a `WHERE`, an upsert's `DO UPDATE SET` excepted.",
    detectors: [{ kind: "db-lint", rule: "unbounded-update" }],
  },
  {
    id: "forge-db-delete-bounded",
    statement: "A migration or seed shall not run a `DELETE FROM` without a `WHERE`.",
    detectors: [{ kind: "db-lint", rule: "unbounded-delete" }],
  },
  {
    id: "forge-db-no-virtual-table",
    statement: "A migration shall not create a virtual table.",
    detectors: [{ kind: "db-lint", rule: "virtual-table" }],
  },
  {
    id: "forge-db-migration-no-transaction",
    statement: "A migration shall not hold a `BEGIN`, `COMMIT`, `ROLLBACK` or `END` statement of its own.",
    detectors: [{ kind: "db-lint", rule: "explicit-transaction" }],
  },
  {
    id: "forge-db-no-attach",
    statement: "A migration or seed shall not `ATTACH` or `DETACH` a database.",
    detectors: [{ kind: "db-lint", rule: "attach-database" }],
  },
  {
    id: "forge-db-add-column-null-or-default",
    statement: "A column added by `ADD COLUMN` that refuses `NULL` shall carry a non-`NULL` `DEFAULT`.",
    detectors: [{ kind: "db-lint", rule: "add-column-not-null-no-default" }],
  },
  {
    id: "forge-db-add-column-constant-default",
    statement:
      "A column added by `ADD COLUMN` shall default to a constant, never to `CURRENT_TIME`, `CURRENT_DATE`, `CURRENT_TIMESTAMP` or an expression.",
    detectors: [{ kind: "db-lint", rule: "add-column-non-constant-default" }],
  },
  {
    id: "forge-db-add-column-unconstrained",
    statement: "A column added by `ADD COLUMN` shall not be `PRIMARY KEY` or `UNIQUE`.",
    detectors: [{ kind: "db-lint", rule: "add-column-constrained" }],
  },
  {
    id: "forge-db-no-alter-column",
    statement: "A migration shall not use `ALTER COLUMN`, and shall change a column by a rebuild instead.",
    detectors: [{ kind: "db-lint", rule: "alter-column-unsupported" }],
  },
  {
    id: "forge-db-pragma-supported",
    statement: "A migration shall not set `PRAGMA foreign_keys`, nor run a `PRAGMA` outside the set D1 supports.",
    detectors: [{ kind: "db-lint", rule: "pragma-unsupported" }],
  },
  {
    id: "forge-db-table-column-limit",
    statement: "A `CREATE TABLE` shall declare no more columns than `D1_LIMITS.columns`.",
    detectors: [{ kind: "db-lint", rule: "table-too-wide" }],
  },
  {
    id: "forge-db-auth-key-cascades",
    statement: "A foreign key to an `auth_` table shall be `ON DELETE CASCADE`, or `ON DELETE SET NULL` on columns that can hold `NULL`.",
    detectors: [{ kind: "db-lint", rule: "auth-key-blocks-delete" }],
  },
  {
    id: "forge-db-auth-key-central",
    statement: "An app that composes `auth/relying` shall declare no foreign key to an `auth_` table, in its schema or its migrations.",
    detectors: [{ kind: "db-lint", rule: "auth-key-without-auth-schema" }],
  },
  {
    id: "forge-db-seed-insert-idempotent",
    statement: "A seed's `INSERT` shall carry `OR IGNORE`, `OR REPLACE` or `ON CONFLICT`.",
    detectors: [{ kind: "db-lint", rule: "seed-insert-not-idempotent" }],
  },
  {
    id: "forge-sql-fragment-only",
    statement: "Code shall build every D1 query as a `sql` fragment, not by concatenating strings.",
    detectors: [
      { kind: "step", label: "typecheck" },
      { kind: "lint", key: "forge/sql-tag-called-directly" },
    ],
  },
  {
    id: "forge-validation-issue-message",
    statement:
      "Code shall not show a validation issue's `message` outside `validation` and build-time tooling, and shall render the issue through `describeValidationIssue` instead.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`issue\??\.message|issues\[\d+\][?!]?\.message|issues\??\.\w+\((?:[^;"\x60]*\.message\b|\s*\(?\s*\{[^}]*\bmessage\b)|\bmessage\b[^}]*\}\s+of\s+[^;]*issues\b`,
        paths: ["src/", "warden/src/"],
        exclude: ["src/validation/**", "src/tooling/**", "*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/app/action.ts", "return issues.map((i) => i.message);"],
            ["src/app/action.ts", "return issues.map(({ message }) => message);"],
            ["src/app/action.ts", "for (const { message } of result.issues) show(message);"],
            ["src/app/action.ts", "const text = issues[0].message;"],
            ["src/app/action.ts", 'const text = result.issues[0]?.message ?? "";'],
            ["src/app/action.ts", "const text = issue?.message;"],
          ],
          passes: [
            ["src/app/action.ts", "return issues.map(describeValidationIssue);"],
            ["src/validation/format-issues.ts", "return issue.message;"],
            ["src/tooling/cf/config/parse.ts", "return issue.message;"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-vouched-message-env-key",
    statement: "A `createVouchedCheck` message shall name the requirement, not an env key.",
    detectors: [{ kind: "lint", key: "forge/vouched-message-env-key" }],
  },
  {
    id: "forge-turnstile-secret-server-only",
    statement: "`secretKey` shall be server-side only and shall not appear in a browser module.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`secretKey|TURNSTILE_SECRET`,
        paths: ["src/"],
        include: ["src/**/client/**", "src/**/client.ts"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/ui/client/turnstile.ts", "const secretKey = root.dataset.secret;"],
            ["src/ui/chrome/client.ts", "const secretKey = root.dataset.secret;"],
          ],
          passes: [["src/form/turnstile.ts", 'body.set("secret", options.secretKey);']],
        },
      },
    ],
  },
  {
    id: "forge-router-matcher-error-import",
    statement: "Outside `router` and `app`, code shall import `MatcherResourceError` and its details from `router`, not from route-pattern.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`MatcherResourceError.*from "@remix-run/route-pattern`,
        paths: ["src/"],
        exclude: ["src/router/**", "src/app/**", "*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/security/refusal.ts", 'import { MatcherResourceError } from "@remix-run/route-pattern/match";']],
          passes: [
            ["src/app/forge-app.ts", 'import { MatcherResourceError } from "@remix-run/route-pattern/match";'],
            ["src/router/mod.ts", 'export { MatcherResourceError } from "@remix-run/route-pattern/match";'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-form-no-session-import",
    statement: '`form` shall not import `session`, so `app` resolves a CSRF policy\'s `subject: "session"`.',
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
  {
    id: "forge-csrf-context-get-optional",
    statement: "Code shall read `csrfFieldCtx` and `csrfHeaderCtx` with `.getOptional`, not `.get`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`csrf(Field|Header)Ctx\.get\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/app/action.ts", "const field = csrfFieldCtx.get(c);"]],
          passes: [
            ["src/app/action.ts", "const field = csrfFieldCtx.getOptional(c);"],
            ["src/form/csrf.ts", "const mint = csrfMinterCtx.get(c);"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-view-no-io",
    statement: "A view shall perform no I/O, and every value it renders shall come from the loader.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bfetch\(|\.prepare\(|\.env\.\w+\.(get|put|list|delete)\(`,
        paths: ["src/auth/web/views/", "src/logging/viewer/components.tsx"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/auth/web/views/admin-users.tsx", 'const rows = await c.env.DB.prepare("SELECT 1").all();'],
            ["src/logging/viewer/components.tsx", "const page = await fetch(url);"],
          ],
          passes: [["src/auth/web/loaders.ts", "const page = await fetch(url);"]],
        },
      },
    ],
  },
  {
    id: "forge-context-typed-accessor",
    statement: "Code shall read and write a context slot through its typed `createContextVar` accessor, not by a raw string key.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bc\.(get|set)\(["'\x60]`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage:
          'A `c` that is not a request context is legitimate — a key-ring resolver\'s `c.get("SECRET")` reads a binding by name; a context slot read or written by a string key is the defect.',
        examples: { hits: [["src/app/page.ts", 'const user = c.get("user");']], passes: [["src/app/page.ts", "const user = userCtx.get(c);"]] },
      },
    ],
  },
  {
    id: "forge-dev-csp-behind-relax",
    statement:
      "A dev-only CSP source, the live-reload hash among them, shall be layered only from the app's `#relax` dev module and shall not reach the production policy.",
    detectors: [{ kind: "step", label: "validate-dev-boundary" }],
  },
  {
    id: "forge-safe-url-renderer-only",
    statement: "A JSX view shall not call `sanitizeUrl` or `escapeAttribute`, because the renderer already applies both.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(sanitizeUrl|escapeAttribute)\(`,
        paths: ["src/"],
        include: ["*.tsx"],
        exclude: ["src/html/**", "src/render/**", "*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/auth/web/views/verify.tsx", "<a href={sanitizeUrl(next)}>Continue</a>"]],
          passes: [
            ["src/app/error-page.ts", 'html`<a href="${sanitizeUrl(home)}">`'],
            ["src/render/jsx/attributes.tsx", "return sanitizeUrl(value);"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-csp-first-party-fonts",
    statement: "Forge's `style-src` and `font-src` defaults shall name no third-party origin.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(styleSrc|fontSrc|style-src|font-src)\b.*(?:https?:|["'\s](?:\*\.)?[a-z0-9-]+\.[a-z0-9.-]*[a-z]["'\s;,])`,
        paths: ["src/security/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/security/headers.ts", '  fontSrc: ["\'self\'", "https://fonts.gstatic.com"],'],
            ["src/security/headers.ts", '  fontSrc: ["\'self\'", "fonts.gstatic.com"],'],
            ["src/security/headers.ts", '  styleSrc: ["\'self\'", "https:"],'],
          ],
          passes: [
            ["src/security/headers.ts", "  fontSrc: [\"'self'\"],"],
            ["src/security/headers.ts", '  fontSrc: ["\'self\'", "data:"],'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-csp-form-action-declared",
    statement:
      "A forge page's `form-action` shall list every origin its forms, or the redirects after them, may end on, taken from validated configuration.",
    detectors: [{ kind: "test", path: "src/auth/relying/form-action.browser.ts" }],
  },
  {
    id: "forge-cors-per-route",
    statement: "An application shall mount `createCors` on the routes consumed cross-origin, not on every route.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.use\(\s*(\[?\s*["'\x60]/?\*["'\x60]\s*\]?\s*,\s*)?createCors\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/app/forge-app.ts", "app.use(createCors({ origins }));"],
            ["src/app/forge-app.ts", 'app.use("*", createCors(options));'],
            ["src/app/forge-app.ts", 'app.use(["*"], createCors(options));'],
          ],
          passes: [["src/app/forge-app.ts", 'app.use("/api/*", createCors(options));']],
        },
      },
    ],
  },
  {
    id: "forge-rate-limit-window-generated",
    statement: "Code shall take a rate limit's window from the generated `RATELIMITS` constant, not from a second `{ limit, period }` declaration.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\{\s*(?:limit:\s*[\d_]+,\s*period|period:\s*[\d_]+,\s*limit):`,
        paths: ["src/"],
        exclude: ["src/testing/**", "*.fixture.ts", "*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/app/middleware-chain.ts", "rateLimits: { LOGIN: { period: 60, limit: 5 } },"],
            ["src/app/middleware-chain.ts", "rateLimits: { LOGIN: { limit: 5, period: 60 } },"],
          ],
          passes: [["src/auth/web/web.fixture.ts", "export const FAKE_RATE_LIMITS = { LIMITER: { limit: 10, period: 60 } } as const;"]],
        },
      },
    ],
  },
  {
    id: "forge-no-without-rowid",
    statement: "Code shall not declare a UUID-keyed table `WITHOUT ROWID`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`WITHOUT\s+ROWID`,
        paths: ["src/"],
        include: ["*.sql"],
        ignoreCase: true,
        level: "fail",
        examples: {
          hits: [["src/auth/schema.sql", ") STRICT, WITHOUT ROWID;"]],
          passes: [["src/tooling/db/schema/introspect.ts", "withoutRowid: /\\bWITHOUT ROWID\\b/.test(parts.options),"]],
        },
      },
    ],
  },
  {
    id: "forge-kv-codec-explicit",
    statement: "Code shall pass `codec` to every `createKVStore` call rather than leaning on its `createJsonCodec()` fallback.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`createKVStore(?:<[^>]*>)?\(\s*[\w.]+\s*\)|createKVStore(?:<[^>]*>)?\([^)]*\{(?![^}]*\bcodec\b)[^}]*\}\s*\)`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        pcre: true,
        level: "fail",
        examples: {
          hits: [
            ["src/logging/kv-channel.ts", "const store = createKVStore(env.LOGS);"],
            ["src/logging/kv-channel.ts", 'const store = createKVStore(env.LOGS, { prefix: "logs" });'],
            ["src/logging/kv-channel.ts", "const store = createKVStore<LogRecord>(env.LOGS);"],
          ],
          passes: [["src/logging/kv-channel.ts", 'const store = createKVStore(env.LOGS, { prefix: "logs", codec: createTextCodec() });']],
        },
      },
    ],
  },
  {
    id: "forge-secret-from-binding",
    statement: "Code shall source every secret from a secret binding, not from a literal in source.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(importKeyRing|importAuthKeyRing|parseWebhookSecrets)\(\s*\[?\s*["'\x60]|[Ss]ecret_?[Kk]ey["']?\s*[:=]\s*["'\x60]|[Ss][Ee][Cc][Rr][Ee][Tt]\w*["']?\s*[:=]\s*["'\x60][0-9a-fA-F]{32,}|\bwhsec_[A-Za-z0-9+/=]{16,}|\b[rs]k_(?:live|test)_[0-9A-Za-z]{8,}|\bAKIA[0-9A-Z]{16}\b|\bgh[oprsu]_[0-9A-Za-z]{20,}|\bgithub_pat_[0-9A-Za-z_]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----`,
        paths: ["."],
        exclude: ["src/testing/**", "tests/**", "*.fixture.ts", "*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/app/keys.ts", 'const ring = await importKeyRing(["3e8f0241998536b82050a9b2cdb21c47ee4215e1bd4ec7a04ec2ad348757f370"]);'],
            ["src/app/keys.ts", 'const keys = { siteKey: "1x00000000000000000000AA", secretKey: "1x0000000000000000000000000000000AA" };'],
            ["src/app/keys.ts", 'const sessionSecret = "3e8f0241998536b82050a9b2cdb21c47";'],
            ["src/app/keys.ts", 'const SESSION_SECRET = "3e8f0241998536b82050a9b2cdb21c47";'],
            ["src/app/keys.ts", 'const secrets = ["whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"];'],
            ["src/app/keys.ts", 'const turnstileSecretKey = "0x4AAAAAAAEvalPlant000000000";'],
            ["config/release.config.ts", 'const token = "github_pat_EvalPlant000000000000";'],
          ],
          passes: [
            ["src/app/keys.ts", "const ring = await importKeyRing(config.get(env).appKey);"],
            [
              "src/auth/web/web.fixture.ts",
              'export const fakeWebRing = await importKeyRing(["3e8f0241998536b82050a9b2cdb21c47ee4215e1bd4ec7a04ec2ad348757f370"]);',
            ],
          ],
        },
      },
    ],
  },
  {
    id: "forge-storage-cast-in-adapter",
    statement: "Code shall cast a binding to a platform type only inside a storage adapter, not in a resolver or a consumer.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`as unknown as (R2Bucket|KVNamespace|D1Database)\b`,
        paths: ["src/"],
        exclude: ["src/testing/**", "*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "A cast inside `createR2Backend`, `createKVStore` or `createD1Client` that a platform brand genuinely forces is legitimate; one in a resolver or a consumer is the defect.",
        examples: {
          hits: [["src/storage/db/resolve.ts", "const db = c.env.DB as unknown as D1Database;"]],
          passes: [["src/testing/fakes.ts", "return impl as unknown as KVNamespace;"]],
        },
      },
    ],
  },
  {
    id: "forge-log-viewer-access",
    statement: "Every log viewer mount shall pass `access`, and a public one shall opt out explicitly.",
    detectors: [{ kind: "step", label: "typecheck" }],
  },
  {
    id: "forge-controller-actions-match-routes",
    statement: "A controller's `actions` keys shall be exactly its routes' names, each action built for its route's params.",
    detectors: [{ kind: "step", label: "typecheck" }],
  },
  {
    id: "forge-d1-branch-on-kind",
    statement: "A code path shall branch on a `D1Failure`'s `kind`, not on its message text.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.message\.(includes|startsWith|endsWith|match)\(`,
        paths: ["src/"],
        exclude: ["src/tooling/**", "*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "`classifyD1Error` is the one place that reads D1's message text, turning it into a `kind`; a hit on a thrown error that carries no kind is read against that, and one on a kinded failure is the defect.",
        examples: {
          hits: [["src/auth/stores/users.ts", 'if (failure.message.includes("UNIQUE")) return err("taken");']],
          passes: [
            ["src/auth/stores/users.ts", 'if (failure.kind === "constraint") return err("taken");'],
            ["src/tooling/release/git.ts", 'if (error.message.startsWith("fatal")) return undefined;'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-build-time-not-worker-reachable",
    statement: "No Worker-executed module shall import a build-time module, whether under `src/tooling/` or `src/ui/assets/build/`.",
    detectors: [{ kind: "step", label: "validate-import-boundary" }],
  },
  {
    id: "forge-client-not-worker-reachable",
    statement: "No Worker-executed module shall import `ui/client`.",
    detectors: [{ kind: "step", label: "validate-ssr-boundary" }],
  },
  {
    id: "forge-changelog-covers-surface",
    statement: "Each public subpath or name a change adds or removes against `HEAD` shall be named in the changelog's `[Unreleased]` body.",
    detectors: [{ kind: "step", label: "validate-changelog-coverage" }],
  },
  {
    id: "forge-doc-symbol-resolves",
    statement:
      "A verb-prefixed identifier a document cites in an inline code span shall resolve to an export, a declaration in the same document or the source, or a recorded exemption.",
    detectors: [{ kind: "step", label: "validate-doc-symbols" }],
  },
  {
    id: "forge-gate-no-build-step",
    statement: "No step of `bun run verify` shall build the library, which is always consumed as raw TypeScript.",
    detectors: [{ kind: "step", label: "validate-no-build" }],
  },
  {
    id: "forge-peer-file-resolved",
    statement: "Code shall reach a file a peer package ships through `import.meta.resolve`, not by a `node_modules/` path.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`node_modules/[@\w]`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs", "*.fixture.ts"],
        level: "warn",
        triage:
          "A path written into a consumer's own config file, which the consumer's tool resolves from the project root — `OXLINT_BASE` and `TSCONFIG_BASE` in `config-files.ts` — is legitimate. So is `FORGE_MANIFEST` in `builders.ts`, which looks for the forge installed under the gate's root, walking up as module resolution does; `import.meta.resolve` would answer from forge's own module instead. A path forge itself reads a peer's file through is the defect.",
        examples: {
          hits: [["src/tooling/assets/font-build.ts", 'const wasm = "node_modules/harfbuzzjs/dist/hb.wasm";']],
          passes: [["src/tooling/gate/command.ts", "const bin = `${cwd}/node_modules/.bin`;"]],
        },
      },
    ],
  },
  {
    id: "forge-css-source-coverage",
    statement: "Every `src/ui/` directory whose files declare a utility class shall be scanned by `forge.css` or registered as class-free.",
    detectors: [{ kind: "step", label: "validate-css-sources" }],
  },
  {
    id: "forge-types-file-declares-only",
    statement: "A `types.ts` shall export declarations only, not a callable.",
    detectors: [{ kind: "step", label: "validate-co-location" }],
  },
  {
    id: "forge-files-array-by-class",
    statement: "The `files` array shall negate suffix classes and whole trees, not a single file.",
    detectors: [{ kind: "step", label: "validate-packaging" }],
  },
  {
    id: "forge-test-suffix-one-list",
    statement: "A check that skips a test file shall ask `isTestSource` rather than spelling the test suffixes again.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(?:endsWith|includes)\(["'\x60][^"'\x60]*\.(?:test|browser|fixture)\.tsx?["'\x60]\)|\\\.\(?(?:test|browser|fixture)\b[^/]*/\.test\(`,
        paths: ["src/tooling/gate/checks/", "warden/src/checks/"],
        exclude: ["src/tooling/gate/checks/source-scan.ts", "*.test.*", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "A check that collects the specs it runs, as `cross-engine-tags` collects `*.browser.ts`, one naming the test a source should have, as `co-location` does, and a message or comment naming a suffix are legitimate; a skip predicate spelling the suffixes is the defect.",
        examples: {
          hits: [
            ["src/tooling/gate/checks/modern-css.ts", 'const skip = (name: string) => name.endsWith(".test.ts");'],
            ["src/tooling/gate/checks/modern-css.ts", "const skip = (name: string) => /\\.test\\.tsx?$/.test(name);"],
            ["src/tooling/gate/checks/modern-css.ts", "const skip = (name: string) => /\\.(test|browser)\\.tsx?$/.test(name);"],
          ],
          passes: [
            ["src/tooling/gate/checks/source-scan.ts", 'const TEST_SUFFIXES = [".test.ts", ".test.tsx"];'],
            ["src/tooling/gate/checks/co-location.ts", "  return [`${base}.test.ts`, `${base}.test.tsx`, `${base}.browser.ts`];"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-css-directive-reason",
    statement: "A stylesheet directive shall name its rule and give a reason that reads on its own.",
    detectors: [{ kind: "step", label: "validate-comment-budget" }],
  },
  {
    id: "forge-crypto-primitives-no-subpath",
    statement: "`crypto/primitives` shall not get an export subpath, so nothing outside forge imports it.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^\s*"\./crypto/primitives(?:/[^"]*)?"\s*:`,
        paths: ["package.json"],
        level: "fail",
        examples: {
          hits: [
            ["package.json", '    "./crypto/primitives": {'],
            ["package.json", '    "./crypto/primitives/bytes": {'],
          ],
          passes: [["package.json", '    "./crypto/keyring": {']],
        },
      },
    ],
  },
  {
    id: "forge-published-no-oxlint-import",
    statement: "A published module shall not import `oxlint`, not even for its types.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bfrom\s+["']oxlint\b|\bimport\(\s*["']oxlint\b`,
        paths: ["src/", "warden/src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/tooling/lint/types.ts", 'import type { Plugin } from "oxlint";']],
          passes: [["src/tooling/lint/types.ts", 'import type { AstNode } from "./types.ts";']],
        },
      },
    ],
  },
  {
    id: "forge-lint-directive-eslint-spelling",
    statement: "A lint directive comment shall be spelled with the `eslint-` prefix, never `oxlint-`.",
    detectors: [{ kind: "lint", key: "forge/directive-eslint-spelling" }],
  },
  {
    id: "forge-auth-no-web-import",
    statement: "`auth` shall not import `auth/web`.",
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
  {
    id: "forge-relax-dev-module",
    statement:
      "A relaxation that production shall not hold shall live in a dev module a build condition selects, not behind a boolean on a production option.",
    detectors: [{ kind: "step", label: "validate-dev-boundary" }],
  },
  {
    id: "forge-relax-alias-import",
    statement: "A production module shall reach the app's strict relaxation file through the `#app/relax` alias, never by a path import.",
    detectors: [{ kind: "step", label: "validate-dev-boundary" }],
  },
  {
    id: "forge-relax-dev-export-typeof",
    statement:
      "Each export of an app's `relax.dev.ts` that its `relax.strict.ts` also declares shall be a `const` annotated `typeof` that strict export.",
    detectors: [{ kind: "step", label: "validate-dev-boundary" }],
  },
  {
    id: "forge-optional-peer-dynamic",
    statement: "A published subpath that does not exist to use an optional peer shall load that peer only through a dynamic import.",
    detectors: [{ kind: "step", label: "validate-packaging" }],
  },
  {
    id: "forge-env-optional-not-a-var",
    statement: "A name in the env config's `optional` set shall not also be a top-level `vars` key of `wrangler.jsonc`.",
    detectors: [{ kind: "test", path: "src/tooling/cf/gen/cf-env-command.test.ts" }],
  },
  {
    id: "forge-secrets-required-match",
    statement:
      "Every wrangler deployment shall carry its own `secrets` block whose `required` list names exactly the declared secrets, with both slots of each key root.",
    detectors: [{ kind: "test", path: "src/tooling/cf/secrets/config.test.ts" }],
  },
  {
    id: "forge-secrets-selector-var",
    statement: 'Every wrangler deployment shall set each key root\'s `{ROOT}_ACTIVE` var to `"A"` or `"B"`.',
    detectors: [{ kind: "test", path: "src/tooling/cf/secrets/config.test.ts" }],
  },
  {
    id: "forge-secrets-no-var-shadow",
    statement: "No wrangler deployment shall declare a declared secret's name in `vars`.",
    detectors: [{ kind: "test", path: "src/tooling/cf/secrets/config.test.ts" }],
  },
  {
    id: "forge-secrets-no-stray-file",
    statement:
      "No `.dev.vars` file, `.dev.vars.<env>` file or `.secrets.local.json` shall sit beside a wrangler config, nor a `.env` file holding a declared secret's name or a `vars` name.",
    detectors: [{ kind: "test", path: "src/tooling/cf/secrets/stray.test.ts" }],
  },
  {
    id: "forge-secrets-dev-boundary",
    statement:
      "Worker-reachable code shall not import a `secrets.fixtures` module or a module under `src/tooling/`, and shall not name `.forge/secrets`.",
    detectors: [
      { kind: "test", path: "src/tooling/gate/checks/secrets-boundary.test.ts" },
      { kind: "test", path: "src/tooling/gate/checks/dev-bundle.test.ts" },
    ],
  },
  {
    id: "forge-local-secrets-owner-only",
    statement:
      "Forge shall read and write local secret values only under `.forge/secrets/` beside the wrangler config, and shall refuse that folder or a file in it that anyone but its owner can read.",
    detectors: [{ kind: "test", path: "src/tooling/cf/secrets/local.test.ts" }],
  },
  {
    id: "forge-cf-dev-refuses-unready-secrets",
    statement:
      "`forge cf dev` shall not start wrangler while the served environment's wrangler config disagrees with the secrets declaration or a declared local secret value is missing or invalid, nor serve `--tests` while the wrangler config does not declare `env.test`.",
    detectors: [{ kind: "test", path: "src/tooling/cf/dev/command.test.ts" }],
  },
  {
    id: "forge-child-namespace-edge",
    statement: "A namespace shall reach a child namespace through a declared edge, and the two shall not import each other at value.",
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
  {
    id: "forge-http-no-renderer-import",
    statement: "`http` shall not import a renderer under `render/`.",
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
  {
    id: "forge-component-one-props",
    statement: "A component shall take one props object and shall not take a second positional argument.",
    detectors: [{ kind: "test", path: "src/component-arity.test.ts" }],
  },
  {
    id: "forge-factory-verb-first",
    statement:
      "A function a barrel other than `warden`'s publishes shall begin with a verb of the closed list or `with`/`when`, and one named for a made thing's suffix shall begin with `create` or `derive` unless it is a predicate, unless `NAMESPACES.md` §5e places it in the contract class.",
    detectors: [{ kind: "test", path: "src/factory-names.test.ts" }],
  },
  {
    id: "forge-worker-no-node-globals",
    statement: "Worker source shall name no global `Bun`, `Buffer` or `process`, and shall import neither `node:process` nor `node:buffer`.",
    detectors: [
      { kind: "lint", key: "eslint/no-restricted-globals" },
      { kind: "lint", key: "eslint/no-restricted-imports" },
    ],
  },
  {
    id: "forge-release-no-remote-url",
    statement: "Changelog promotion shall take the repository URL from `package.json`, not from `git remote get-url`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`get-url`,
        paths: ["src/tooling/release/", "src/tooling/gate/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/tooling/release/git.ts", 'const url = git(["remote", "get-url", "origin"]);']],
          passes: [["src/tooling/release/git.ts", "const url = pkg.repository.url;"]],
        },
      },
    ],
  },
  {
    id: "forge-check-ok-derived",
    statement: "A check shall take its `ok` from `createCheckResult`, not from a literal.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bok:\s*(true|false)\b`,
        paths: ["src/tooling/gate/checks/", "warden/src/checks/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/tooling/gate/checks/css-tokens.ts", "return { ok: false, findings, summary };"]],
          passes: [["src/tooling/gate/checks/css-tokens.ts", "return createCheckResult(findings, summary);"]],
        },
      },
    ],
  },
  {
    id: "forge-bundle-no-extensionless-shadow",
    statement: "No committed `.mjs`, `.js` or `.cjs` file shall sit where an extensionless relative import in `src/` resolves.",
    detectors: [{ kind: "step", label: "validate-bundle-shadows" }],
  },
  {
    id: "forge-types-artifact-same-shape",
    statement: "The types-only assets module shall have the built module's exports, group consts and union members, differing only in values.",
    detectors: [{ kind: "test", path: "src/tooling/assets/pipeline.test.ts" }],
  },
  {
    id: "forge-no-generated-assets-import",
    statement: "Forge's own UI source shall not import a consumer's generated assets module.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`from\s+["'](@assets|#assets)\b|\.forge/assets`,
        paths: ["src/ui/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/core/icon.tsx", 'import { icons } from "@assets";']],
          passes: [["src/ui/core/icon.tsx", 'import type { ForgeUiIconName } from "../assets/glyphs";']],
        },
      },
    ],
  },
  {
    id: "forge-sw-record-beside-module",
    statement: "The service-worker build record shall be written beside the generated module, not inside it.",
    detectors: [{ kind: "test", path: "src/tooling/gate/checks/service-worker.test.ts" }],
  },
  {
    id: "forge-no-bun-types",
    statement: "Neither `bun-types` nor `@types/bun` shall be installed or referenced from a `tsconfig.json` or `package.json`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`["']bun-types["']|["']@types/bun["']`,
        paths: ["."],
        include: ["package.json", "tsconfig*.json"],
        level: "fail",
        examples: {
          hits: [
            ["package.json", '"devDependencies": { "bun-types": "1.1.0" },'],
            ["tsconfig.json", '"types": ["@types/bun"],'],
          ],
          passes: [["tsconfig.json", '"types": [],']],
        },
      },
    ],
  },
  {
    id: "forge-no-dom-shim",
    statement: "`bun test` and the browser set shall not share a process, and no DOM shim shall be registered for either.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`happy-dom|jsdom|linkedom|global-registrator`,
        paths: ["."],
        include: ["package.json", "bunfig.toml"],
        level: "fail",
        examples: {
          hits: [
            ["bunfig.toml", 'preload = ["@happy-dom/global-registrator"]'],
            ["package.json", '"devDependencies": { "jsdom": "24.0.0" },'],
          ],
          passes: [["bunfig.toml", 'preload = ["./src/testing/preload.ts"]']],
        },
      },
    ],
  },
  {
    id: "forge-ua-pseudo-from-pixels",
    statement: "A test shall assert a vendor UA pseudo-element from rendered pixels, not from `getComputedStyle`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`getComputedStyle\([^)]*["']::-(webkit|moz)-`,
        paths: ["src/", "tests/"],
        include: ["*.browser.ts", "*.browser.tsx"],
        level: "fail",
        examples: {
          hits: [["src/ui/core/slider.browser.ts", 'const track = getComputedStyle(el, "::-webkit-slider-runnable-track");']],
          passes: [["src/ui/core/dialog.browser.ts", 'const backdrop = getComputedStyle(el, "::backdrop");']],
        },
      },
    ],
  },
  {
    id: "forge-workerd-binding-structural",
    statement: "A workerd spec shall type a binding with forge's structural `D1Database` or `R2Bucket`, not a Workers global.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`@cloudflare/workers-types`,
        paths: ["tests/", "src/testing/"],
        exclude: ["*.md"],
        level: "fail",
        examples: {
          hits: [["tests/workerd/d1.ts", '/// <reference types="@cloudflare/workers-types" />']],
          passes: [["tests/workerd/d1.ts", 'import type { D1Database } from "../../src/storage/db/types";']],
        },
      },
    ],
  },
  {
    id: "forge-testing-fake-not-mocked",
    statement: "A test shall not mock or spy on a `testing` fake.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(spyOn|mock)\(\s*createFake[A-Z]\w*|mock\.module\(\s*["'][^"']*testing/`,
        paths: ["src/", "tests/", "warden/src/"],
        include: ["*.test.ts", "*.test.tsx"],
        exclude: ["warden/src/rules/check.test.ts"],
        level: "fail",
        examples: {
          hits: [
            ["src/storage/kv/store.test.ts", 'spyOn(createFakeKV(), "put");'],
            ["src/storage/kv/store.test.ts", 'mock.module("../../testing/fakes", () => ({}));'],
          ],
          passes: [["src/tooling/assets/icons.test.ts", 'await mock.module("sharp", () => ({ default: stub }));']],
        },
      },
    ],
  },
  {
    id: "forge-test-spawn-injected",
    statement: "A test shall replace a child process through the code's injected `SpawnSync` seam, not with `mock.module`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`mock\.module\(\s*["'](node:)?child_process["']`,
        paths: ["src/", "tests/", "warden/src/"],
        include: ["*.test.ts", "*.test.tsx"],
        level: "fail",
        examples: {
          hits: [
            ["src/tooling/cli/proc.test.ts", 'mock.module("node:child_process", () => ({ spawnSync }));'],
            ["src/tooling/release/git.test.ts", "mock.module('child_process', () => ({ spawnSync }));"],
          ],
          passes: [["src/tooling/cli/proc.test.ts", 'const mockSpawnSync = mock<SpawnSync>(() => answered(""));']],
        },
      },
    ],
  },
  {
    id: "forge-testing-d1-shared-types",
    statement: "`d1/bun.ts` and `d1/migrations.ts` shall take their shared types from `d1/types.ts`, not from `d1/mod.ts`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`from\s+["']\./mod(\.ts)?["']`,
        paths: ["src/testing/d1/"],
        include: ["bun.ts", "migrations.ts"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/testing/d1/bun.ts", 'import type { TestD1 } from "./mod";']],
          passes: [["src/testing/d1/bun.ts", 'import type { TestD1 } from "./types";']],
        },
      },
    ],
  },
  {
    id: "forge-theme-scheme-no-shape",
    statement: "A color scheme file shall declare no shape token.",
    detectors: [{ kind: "test", path: "src/ui/assets/css/shape-tokens.test.ts" }],
  },
  {
    id: "forge-theme-contract-leaf",
    statement: "`ui/contracts/theme` shall be a leaf that publishes the theme's type contract and its color arithmetic, not a component.",
    detectors: [
      { kind: "step", label: "validate-namespace-graph" },
      {
        kind: "rg",
        pattern: String.raw`\S`,
        paths: ["src/ui/contracts/theme/"],
        include: ["*.tsx"],
        exclude: ["*.test.*", "*.browser.tsx"],
        level: "fail",
        examples: {
          hits: [["src/ui/contracts/theme/swatch.tsx", "export const Swatch = () => <div />;"]],
          passes: [["src/ui/contracts/theme/color.ts", "export const mix = (a: number) => a;"]],
        },
      },
    ],
  },
  {
    id: "forge-contrast-refuses-empty",
    statement: "The contrast step shall fail on an empty pair list rather than pass it.",
    detectors: [{ kind: "step", label: "validate-contrast" }],
  },
  {
    id: "forge-state-attr-has-producer",
    statement: "Every name `STATE_ATTRS` declares shall have a producer in `src/ui/`.",
    detectors: [{ kind: "test", path: "src/ui/contracts/state-attrs.test.ts" }],
  },
  {
    id: "forge-state-presence-empty",
    statement: "A boolean state attribute shall be emitted present and empty, not with the value `true`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bdata-[a-z-]+(=|["']?\s*:\s*|["']\s*,\s*)["']true["']|\.dataset\.\w+\s*=\s*["']true["']|\bSTATE_ATTRS\.\w+\s*,\s*["']true["']`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.browser.tsx", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/ui/core/tabs.tsx", '<button data-selected="true">'],
            ["src/ui/core/tabs.tsx", 'const attrs = { "data-busy": "true" };'],
            ["src/ui/client/tabs.ts", 'el.setAttribute("data-busy", "true");'],
            ["src/ui/client/tabs.ts", 'el.dataset.busy = "true";'],
            ["src/ui/client/tabs.ts", 'el.setAttribute(STATE_ATTRS.busy, "true");'],
          ],
          passes: [
            ["src/ui/core/tabs.tsx", '<button aria-selected="true" data-selected="">'],
            ["src/ui/client/tabs.ts", 'el.setAttribute(STATE_ATTRS.busy, "");'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-island-state-attr",
    statement: "A serialized island payload shall be written to `data-island-state`, not to `data-state`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`data-state["']?\s*[:=]\s*\{?\s*JSON\.stringify|hydrateState\([^)]*(dataset\.state\b|["']data-state["'])`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/ui/server/resumable.tsx", "<div data-state={JSON.stringify(state)}>"],
            ["src/ui/client/resume.ts", "const signals = hydrateState(root.dataset.state);"],
          ],
          passes: [["src/ui/client/resume.ts", "const signals = hydrateState(root.dataset[islandStateKey]);"]],
        },
      },
    ],
  },
  {
    id: "forge-attr-vocabulary-via-helper",
    statement: "A component shall emit a state or presentational attribute through its declaration's helper, not as a hand-written literal.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bdata-(selected|pressed|checked|disabled|invalid|busy|tone|appearance|size)(=|["']\s*:)`,
        paths: ["src/"],
        include: ["*.tsx"],
        exclude: ["*.test.*", "*.browser.ts", "*.browser.tsx", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "An option a third-party widget reads is not forge's vocabulary — `Turnstile`'s `data-size` is Cloudflare's; a forge state or presentation hook spelled by hand is the defect.",
        examples: {
          hits: [["src/ui/core/badge.tsx", '<span data-tone="primary">']],
          passes: [["src/ui/core/badge.tsx", "<span {...createPresentationAttrs({ tone })}>"]],
        },
      },
    ],
  },
  {
    id: "forge-attr-table-no-dynamic-key",
    statement: "`STATE_ATTRS` and `PRESENTATION_ATTRS` shall not be indexed by a dynamic key outside the modules declaring them.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(STATE_ATTRS|PRESENTATION_ATTRS)\[`,
        paths: ["src/"],
        exclude: ["src/ui/contracts/state-attrs.ts", "src/ui/contracts/vocabulary.ts", "*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/client/bind.ts", "const name = STATE_ATTRS[key];"]],
          passes: [
            ["src/ui/client/tooltip.ts", 'content.setAttribute(STATE_ATTRS.instant, "");'],
            ["src/ui/contracts/state-attrs.ts", "const name = STATE_ATTRS[key];"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-state-recipe-descendant",
    statement: "Every state recipe shall match a descendant carrying its state as well as its own element.",
    detectors: [{ kind: "test", path: "src/ui/assets/css/state-recipes.test.ts" }],
  },
  {
    id: "forge-state-recipe-slot-keyed",
    statement: "A state recipe shall be keyed into a conflict slot of its own, so it contends with no base-scope utility.",
    detectors: [{ kind: "step", label: "validate-class-groups" }],
  },
  {
    id: "forge-state-recipe-in-base-literal",
    statement: "A state recipe shall travel inside the base class literal, not as a `cn` argument of its own.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bcn\(.*,\s*["'\x60]state-[a-z]+["'\x60]`,
        paths: ["src/ui/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "A state recipe given its own argument is legitimate only where a reason at the site says why the base literal cannot carry it; a slot-keyed recipe contends with nothing, so the reason is rare and every hit is a defect until one is written.",
        examples: {
          hits: [["src/ui/core/input.tsx", 'class={cn("field-chrome", "state-invalid", cls)}']],
          passes: [["src/ui/core/input.tsx", 'class={cn("state-invalid field-chrome", "cursor-pointer", cls)}']],
        },
      },
    ],
  },
  {
    id: "forge-static-class-const",
    statement: "A class string that never varies shall be a module-scope `const`, not a `cn` call at render.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`class(Name)?=\{cn\(\s*("[^"]*"\s*,?\s*)+\)\}`,
        paths: ["src/"],
        include: ["*.tsx"],
        exclude: ["*.test.*", "*.browser.ts", "*.browser.tsx", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/core/card.tsx", '<div class={cn("p-4", "flex")} />']],
          passes: [["src/ui/core/card.tsx", "<div class={cn(CARD, cls)} />"]],
        },
      },
    ],
  },
  {
    id: "forge-class-const-wrapped",
    statement:
      'A module-level class constant shall hold its value in `cn("…")`, so the sorter and the class-order gate read it, unless its namespace may not import `ui/core`.',
    detectors: [{ kind: "step", label: "validate-class-order" }],
  },
  {
    id: "forge-cva-class-slot",
    statement: "A `cva` resolver shall take the caller's class in its own `class` slot, not wrapped in a second `cn`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bcn\(\s*(?:\w+Variants|resolve\w+Classes)\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/core/button.tsx", "class={cn(resolveButtonClasses({ tone }), cls)}"]],
          passes: [["src/ui/core/button.tsx", "class={resolveButtonClasses({ tone, class: cls })}"]],
        },
      },
    ],
  },
  {
    id: "forge-caller-class-last",
    statement: "The caller's class shall be the last argument of every `cn` call that takes one.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bcn\([^;]*\b(cls|className)\b\s*,`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: { hits: [["src/ui/core/card.tsx", 'class={cn(cls, "p-4")}']], passes: [["src/ui/core/card.tsx", 'class={cn("p-4", cls)}']] },
      },
    ],
  },
  {
    id: "forge-theme-dark-one-site",
    statement: "A scheme file shall declare each role step exactly once, and no forge stylesheet shall declare a custom property under `.dark`.",
    detectors: [{ kind: "step", label: "validate-contrast" }],
  },
  {
    id: "forge-css-token-reserved-root",
    statement: "A font-size token shall be named `--text-size-` and a font face `--font-face-`, not a bare `--text-` or `--font-` name.",
    detectors: [{ kind: "step", label: "validate-css-tokens" }],
  },
  {
    id: "forge-turnstile-no-ready",
    statement: "The Turnstile controller shall not call `turnstile.ready()`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(?<!\x60)\bturnstile\.ready\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        pcre: true,
        level: "fail",
        examples: {
          hits: [["src/ui/client/turnstile.ts", "window.turnstile.ready(render);"]],
          passes: [["src/ui/client/turnstile.ts", "// than through `turnstile.ready()`, which throws for a script loaded async."]],
        },
      },
    ],
  },
  {
    id: "forge-client-disposer-detached-safe",
    statement: "A controller's disposer shall run without a throw or a report after its element has left the document.",
    detectors: [{ kind: "test", path: "src/ui/client/disposer.browser.ts" }],
  },
  {
    id: "forge-ui-coords-reset-inset-margin",
    statement: "`forge-ui.css`'s `[popover][data-coords]` rule shall reset `inset` and `margin`.",
    detectors: [{ kind: "test", path: "src/ui/assets/css/coords-placement.test.ts" }],
  },
  {
    id: "forge-contextmenu-buttons-guard",
    statement: "A `contextmenu` open shall pass `afterPointerUp` as `event.buttons !== 0`, not a flat `true`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bafterPointerUp:\s*true\b`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/core/menu.tsx", "openPopoverAt(popup, x, y, { afterPointerUp: true });"]],
          passes: [["src/ui/core/menu.tsx", "openPopoverAt(popup, x, y, { afterPointerUp: event.buttons !== 0 });"]],
        },
      },
    ],
  },
  {
    id: "forge-announce-own-channel",
    statement: "Code outside `ui` shall announce on a channel of its own, not on one of forge's `ANNOUNCE_` channel constants.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bannounce\(.*\bANNOUNCE_\w+_CHANNEL\b`,
        paths: ["src/"],
        exclude: ["src/ui/**", "*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/auth/client/passkey.ts", "announce(text, { channel: ANNOUNCE_TOAST_CHANNEL });"]],
          passes: [
            ["src/auth/client/passkey.ts", "announce(text, { channel: PASSKEY_ANNOUNCE_CHANNEL });"],
            ["src/ui/core/toast.tsx", "announce(text, { channel: ANNOUNCE_TOAST_CHANNEL });"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-busy-cancel-events",
    statement:
      "The htmx entry shall cancel the busy channel on `htmx:after:request` and `htmx:error`, and on `htmx:finally:request` only where the announced spinner is gone.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`["']htmx:finally:request["'].*\b(?:clearBusy|cancel)\b`,
        paths: ["src/ui/client/"],
        include: ["htmx.ts"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/client/htmx.ts", 'document.addEventListener("htmx:finally:request", cancel);']],
          passes: [
            ["src/ui/client/htmx.ts", 'document.addEventListener("htmx:after:request", cancel);'],
            ["src/ui/client/htmx.ts", 'document.addEventListener("htmx:finally:request", () => {'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-command-listener-capture",
    statement: "The invoker-command listener shall be installed in the capture phase.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`addEventListener\(\s*["']command["'](?![^)]*capture:\s*true)`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        pcre: true,
        level: "fail",
        examples: {
          hits: [["src/ui/client/resume.ts", 'root.addEventListener("command", onCommand);']],
          passes: [["src/ui/client/resume.ts", 'root.addEventListener("command", onCommand, { capture: true });']],
        },
      },
    ],
  },
  {
    id: "forge-htmx-no-cdn",
    statement: "htmx shall not be loaded from a CDN, since the forge entry point is what pins its version.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`https?://[^"'\x60\s]*htmx`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/server/layout.tsx", '<script src="https://unpkg.com/htmx.org@2"></script>']],
          passes: [["src/ui/client/htmx.ts", 'import htmx from "htmx.org";']],
        },
      },
    ],
  },
  {
    id: "forge-htmx-listeners-on-document",
    statement: "Every listener the htmx entry installs shall be on `document`, not on `document.body`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bdocument\.body\.addEventListener\(`,
        paths: ["src/ui/client/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/client/htmx.ts", 'document.body.addEventListener("htmx:error", cancel);']],
          passes: [["src/ui/client/htmx.ts", 'document.addEventListener("htmx:error", cancel);']],
        },
      },
    ],
  },
  {
    id: "forge-design-marker-prefix",
    statement: "Every rule marker in `src/ui/design/` shall carry a `forge-ui-` id, and no id shall be marked twice.",
    detectors: [
      { kind: "step", label: "validate-rules" },
      {
        kind: "rg",
        pattern: String.raw`<!-- rule:(?!forge-ui-)`,
        paths: ["src/ui/design/"],
        include: ["*.md"],
        pcre: true,
        level: "fail",
        examples: {
          hits: [["src/ui/design/floor.md", "<!-- rule:design-wrong-prefix --> Prose."]],
          passes: [["src/ui/design/floor.md", "<!-- rule:forge-ui-focus-ring --> Prose."]],
        },
      },
    ],
  },
  {
    id: "forge-design-rule-in-corpus",
    statement: "A design rule's marker shall sit under `src/ui/design/`, not under `docs/`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^(- |\| )?<!-- rule:forge-ui-(?!(?:recipe-respelled|core-no-dom|control-one-barrel|color-scale-gray-complete|color-alpha-swap-step|color-no-dark-utility|coords-reset-inset-margin|server-not-in-browser|one-anchor-name|peer-from-sibling) -->)`,
        pcre: true,
        paths: ["docs/"],
        include: ["*.md"],
        level: "warn",
        triage:
          "A rule about forge's own component source rather than about a consumer's design, as `FORGE_REVIEW.md`'s `forge-ui-recipe-respelled` is, is legitimate under `docs/`; a design rule or anti-pattern there is the defect.",
        examples: {
          hits: [["docs/UI_SSR_COMPONENTS.md", "<!-- rule:forge-ui-misplaced --> Prose."]],
          passes: [
            ["docs/UI_DESIGN_GUIDANCE.md", "    <!-- rule:forge-ui-color-token-only --> No `#hex` …"],
            ["docs/NAMESPACES.md", "<!-- rule:forge-ui-core-no-dom --> `ui/core` renders on the Worker."],
          ],
        },
      },
    ],
  },
  {
    id: "forge-design-api-exists",
    statement: "The design corpus shall describe only API forge exports.",
    detectors: [{ kind: "step", label: "validate-design" }],
  },
  {
    id: "forge-design-floor-unhedged",
    statement: "A Floor statement in the design register shall not hedge with `should`, `prefer`, `consider` or `ideally`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^\s*(?:statement:\s*)?(?:"(?!Default:)[^"]*\b(?:should|prefer|consider|ideally)\b|'(?!Default:)[^']*\b(?:should|prefer|consider|ideally)\b)`,
        pcre: true,
        ignoreCase: true,
        paths: ["src/ui/design"],
        include: ["rules.ts"],
        level: "fail",
        examples: {
          hits: [
            ["src/ui/design/rules.ts", '      "A surface shall prefer one radius.",'],
            ["src/ui/design/rules.ts", "    statement: 'Spacing should use the default scale.',"],
          ],
          passes: [
            ["src/ui/design/rules.ts", '      "Default: a surface should keep one radius, unless a brief sets two.",'],
            ["src/ui/design/rules.ts", '    statement: "Focus shall stay visible on every interactive element.",'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-lint-no-theme-import",
    statement: "`tooling/lint` shall not import `ui/contracts/theme`.",
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
  {
    id: "forge-design-wrong-example-compiles",
    statement: "A Wrong example in the design corpus shall compile, so it shows a design mistake rather than an API forge lacks.",
    detectors: [{ kind: "step", label: "validate-design" }],
  },
  {
    id: "forge-labels-from-contracts",
    statement: "Every English name forge emits shall come from `src/ui/contracts/labels.ts`, with a prop that overrides it.",
    detectors: [{ kind: "test", path: "src/ui/conformance.test.tsx" }],
  },
  {
    id: "forge-data-slot-merged",
    statement: "A component shall merge a caller's `data-slot` into its own token list, not replace it.",
    detectors: [{ kind: "test", path: "src/ui/conformance.test.tsx" }],
  },
  {
    id: "forge-idref-merged",
    statement: "A component shall merge a caller's `aria-describedby` and `aria-labelledby` ids ahead of its own, not replace them.",
    detectors: [{ kind: "test", path: "src/ui/core/field.test.tsx" }],
  },
  {
    id: "forge-data-slot-token-select",
    statement: "A selector shall match `data-slot` with `~=`, not with `=`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\[data-slot=["'\w]`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.browser.tsx", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/ui/assets/css/forge-ui.css", '[data-slot="button"] { gap: 0; }'],
            ["src/ui/assets/css/forge-ui.css", "[data-slot=button] { gap: 0; }"],
            ["src/ui/client/filter.ts", "const RESET_SELECTOR = \"[data-slot='filter-reset']\";"],
          ],
          passes: [["src/ui/assets/css/forge-ui.css", '[data-slot~="button"] { gap: 0; }']],
        },
      },
    ],
  },
  {
    id: "forge-turnstile-sitekey-from-env",
    statement: "`Turnstile`'s `siteKey` shall come from the Worker env, not from a literal.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bsiteKey(?::\s*|=\{?\s*)["'\x60]`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.browser.tsx", "*.md", "*.mjs", "*.fixture.ts"],
        level: "fail",
        examples: {
          hits: [
            ["src/auth/web/views/signup.ts", 'Turnstile({ siteKey: "0x4AAAAAAA" });'],
            ["src/auth/web/views/signup.tsx", '<Turnstile siteKey="x" />'],
            ["src/auth/web/views/signin.tsx", '<Turnstile siteKey={"0x4AAAAAAA"} />'],
          ],
          passes: [
            ["src/auth/web/views/signup.tsx", "<Turnstile siteKey={turnstile.siteKey} />"],
            ["src/auth/web/views/signup.ts", "Turnstile({ siteKey: c.env.TURNSTILE_SITE_KEY });"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-overlay-native",
    statement: "An overlay shall build on the native Popover API, `<dialog>` or `<details>`, not on a JavaScript re-creation.",
    detectors: [{ kind: "step", label: "validate-modern-css" }],
  },
  {
    id: "forge-otp-frame-clip",
    statement: "`OtpInput`'s frame shall clip with `overflow-x: clip`, not `hidden`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`overflow-x-hidden|overflow-x:\s*hidden|\boverflow-hidden\b`,
        paths: ["src/ui/core/"],
        include: ["otp-input.tsx"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/core/otp-input.tsx", 'const FRAME = "inline-flex overflow-x-hidden";']],
          passes: [["src/ui/core/otp-input.tsx", 'const FRAME = "inline-flex overflow-x-clip";']],
        },
      },
    ],
  },
  {
    id: "forge-idref-ascii-whitespace",
    statement: "The id-token predicates shall test for HTML's ASCII whitespace, not JS `\\s`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\\s`,
        paths: ["src/ui/core/"],
        include: ["field.tsx", "id-refs.ts"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/ui/core/field.tsx", "const parts = value.split(/\\s+/);"],
            ["src/ui/core/utils/id-refs.ts", "part.split(/\\s/)"],
          ],
          passes: [["src/ui/core/field.tsx", "const parts = value.split(/[\\t\\n\\f\\r ]+/);"]],
        },
      },
    ],
  },
  {
    id: "forge-navbar-details-not-drawer",
    statement: "`Navbar` shall keep `<details>` for its collapsed nav and shall not import `Drawer`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`from\s+["'][^"']*/drawer["']`,
        paths: ["src/ui/chrome/"],
        include: ["navbar*.tsx"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/chrome/navbar.tsx", 'import { Drawer } from "../core/drawer";']],
          passes: [["src/ui/chrome/navbar.tsx", 'import { Popover } from "../core/popover";']],
        },
      },
    ],
  },
  {
    id: "forge-no-variant-prop",
    statement: "No component shall declare a prop named `variant`.",
    detectors: [{ kind: "test", path: "src/ui/conformance.test.tsx" }],
  },
  {
    id: "forge-bound-control-no-data-on",
    statement: "No bound control shall stamp a `data-on-` action.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`data-on-`,
        paths: ["src/ui/controls/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/controls/input.tsx", '<button data-on-click="toggle">']],
          passes: [["src/ui/controls/input.tsx", '<input data-bind="name">']],
        },
      },
    ],
  },
  {
    id: "forge-icon-shape-no-size",
    statement: 'An icon-only trigger shall take `shape="icon"`, not a `size-` or padding class.',
    detectors: [{ kind: "lint", key: "forge/icon-shape-no-size" }],
  },
  {
    id: "forge-popover-content-named",
    statement: "Every `Popover.Content` shall be named by `label` or `labelledby` and shall take no `role`.",
    detectors: [{ kind: "step", label: "typecheck" }],
  },
  {
    id: "forge-derived-reference-asserted",
    statement: "A derived reference shall be emitted only where the caller asserts the element it points at.",
    detectors: [{ kind: "step", label: "typecheck" }],
  },
  {
    id: "forge-design-default-form",
    statement: "A Tier 2 design rule's statement shall open with `Default:` and end with its `unless` override condition.",
    detectors: [
      { kind: "step", label: "validate-rules" },
      { kind: "step", label: "validate-design" },
    ],
  },
  {
    id: "forge-navbar-group-label-p",
    statement: "A `Navbar` group shall be labeled by a `<p>`, not by a heading element.",
    detectors: [{ kind: "test", path: "src/ui/chrome/navbar-items.test.tsx" }],
  },
  {
    id: "forge-navbar-no-menubar",
    statement: 'The `Navbar` bar shall not take `role="menubar"`.',
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`role=["']menubar|role:\s*["']menubar`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [["src/ui/chrome/navbar.tsx", '<nav role="menubar">']],
          passes: [["src/ui/chrome/navbar.tsx", '<div role="group" aria-labelledby={id}>']],
        },
      },
    ],
  },
  {
    id: "forge-auth-passkey-attrs-from-contract",
    statement:
      "A hand-rendered passkey ceremony root shall take each attribute name and default from the constants `src/auth/passkey-contract.ts` exports, not a literal.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`data-passkey-[a-z]`,
        paths: ["src/"],
        exclude: ["src/auth/passkey-contract.ts", "*.test.*", "*.browser.ts", "*.md"],
        level: "fail",
        examples: {
          hits: [["src/auth/web/views/passkey-enroll.tsx", '<form data-scope="passkey" data-passkey-mode="registration">']],
          passes: [
            ["src/auth/web/views/passkey-enroll.tsx", '<form data-scope="passkey" {...{ [PASSKEY_MODE_ATTR]: mode }}>'],
            ["src/auth/passkey-contract.ts", 'export const PASSKEY_MODE_ATTR = "data-passkey-mode";'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-auth-last-verified-stamp",
    statement: "Only `FactorStore.recordVerification` and `replaceSecret` shall write `last_verified_at`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`last_verified_at\s*=`,
        paths: ["src/auth/"],
        exclude: ["*.test.*", "*.md"],
        level: "warn",
        triage:
          "Two hits are the rule's own — the `recordVerification` and `replaceSecret` `UPDATE`s in `stores/factors.ts`; any other statement writing the column is the defect.",
        examples: {
          hits: [["src/auth/stores/factors.ts", "sql`UPDATE auth_factors SET failed_attempts = failed_attempts + 1, last_verified_at = ${at}`"]],
          passes: [["src/auth/stores/factors.ts", "sql`UPDATE auth_factors SET failed_attempts = failed_attempts + 1 WHERE id = ${id}`"]],
        },
      },
    ],
  },
  {
    id: "forge-webhook-signer-per-env",
    statement:
      "Code shall build a webhook signer through `createWebhookSigningResolver` at module scope, not by calling `createWebhookSigning` inside a handler.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`createWebhookSigning\(`,
        paths: ["src/"],
        exclude: ["src/security/webhook.ts", "*.test.*", "*.md"],
        level: "warn",
        triage:
          "A call at module scope builds one signer per isolate and is legitimate; a call inside a handler or middleware body builds one per request and is the defect.",
        examples: {
          hits: [["src/app/webhooks.ts", "const webhooks = createWebhookSigning({ secrets });"]],
          passes: [
            ["src/app/webhooks.ts", "const webhooks = await resolveWebhooks(c);"],
            ["src/security/webhook.ts", "return memoizePerEnv((env: Bindings) => createWebhookSigning(resolve(env)));"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-session-memory-dev-only",
    statement:
      "Code shall call `createMemorySessionStorage` only from a test, a fixture or a dev-only module, not from code a deployed Worker runs.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`createMemorySessionStorage\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.dev.ts", "*.fixture.ts", "*.md"],
        level: "fail",
        examples: {
          hits: [["src/app/session.ts", "const storage = createMemorySessionStorage();"]],
          passes: [
            ["src/app/session.dev.ts", "const storage = createMemorySessionStorage();"],
            ["src/session/mod.ts", 'export { createMemorySessionStorage } from "@remix-run/session/memory-storage";'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-testing-clock-not-sleep",
    statement: "A TTL test shall advance the clock it injects, not sleep out a real expiry.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`Bun\.sleep\(|setTimeout\(\w+, \d{4,}\)`,
        paths: ["src/", "warden/src/"],
        include: ["*.test.ts*"],
        level: "warn",
        triage:
          "A wait on a timer the code under test arms and no option can hand a clock is legitimate; a wait that outlasts a TTL a fake or an option could be given a clock for is the defect.",
        examples: {
          hits: [
            ["src/storage/kv/store.test.ts", "await Bun.sleep(1100);"],
            ["src/storage/kv/store.test.ts", "await new Promise((resolve) => setTimeout(resolve, 1500));"],
          ],
          passes: [
            ["src/storage/kv/store.test.ts", "const settled = () => new Promise((resolve) => setTimeout(resolve, 0));"],
            ["src/storage/kv/store.ts", "await Bun.sleep(1100);"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-assets-test-logical-name",
    statement: "A test shall assert an asset by its logical name, not by a content-hashed path or a generated `viewBox`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.[0-9a-f]{8}\.(css|js|mjs|svg|woff2)\b`,
        paths: ["src/"],
        include: ["*.test.ts*"],
        level: "warn",
        triage:
          "A hashed path the test itself hands the code under test — a `createManifest` input, a pipeline fixture — is legitimate; one read off a generated assets artifact is the defect, since `gen types` writes it unhashed.",
        examples: {
          hits: [["src/ui/server/layout.test.tsx", 'expect(html).toBe(\'<link rel="stylesheet" href="/assets/forge-ui.3f9a2b1c.css">\');']],
          passes: [
            ["src/ui/server/layout.test.tsx", 'expect(assets.path("forge-ui.css")).toBe(manifest.path("forge-ui.css"));'],
            ["src/ui/server/layout.tsx", 'const href = "/assets/forge-ui.3f9a2b1c.css";'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-db-schema-by-specifier",
    statement: "A host config shall name forge's own schema with `deriveForgeSchemaSpecifier`, not by a `node_modules/` path.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`node_modules/`,
        paths: ["config/", "tests/"],
        include: ["db.config.ts"],
        level: "fail",
        examples: {
          hits: [
            ["config/db.config.ts", 'export const dbConfig = defineDbConfig({ schemas: ["node_modules/@y-core/forge/src/auth/schema.sql"] });'],
          ],
          passes: [
            [
              "config/db.config.ts",
              'export const dbConfig = defineDbConfig({ schemas: [deriveForgeSchemaSpecifier("auth"), "config/db/schema.sql"] });',
            ],
          ],
        },
      },
    ],
  },
  {
    id: "forge-gate-playwright-no-watches",
    statement: "A Playwright row in a step table shall declare no `watches`.",
    detectors: [{ kind: "test", path: "src/tooling/gate/builders.test.ts" }],
  },
  {
    id: "forge-gate-markdown-off-formatter",
    statement: "A project running `validate-markdown` shall put every markdown file in `.oxfmtrc.json`'s `ignorePatterns`.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "forge-playwright-config-node-subpaths",
    statement: "`playwright.config.ts` shall import forge only through a subpath `forge.node` lists.",
    detectors: [{ kind: "step", label: "validate-config-files" }],
  },
  {
    id: "forge-default-export-tool-loaded",
    statement: "`.oxlintrc.json` shall turn `import/no-default-export` off only for a file whose default export an outside runtime or tool loads.",
    detectors: [{ kind: "lint", key: "import/no-default-export" }],
  },
  {
    id: "forge-no-namespace-import",
    statement:
      "A module outside tests and fixtures, other than `src/validation/validation.ts` reaching valibot as the published `v`, shall not import another module as a namespace.",
    detectors: [{ kind: "lint", key: "import/no-namespace" }],
  },
  {
    id: "forge-unused-export",
    statement: "Every export shall be imported by another module, unless an exemption covers it or the unused-exports baseline holds it.",
    detectors: [{ kind: "step", label: "validate-unused-exports" }],
  },
  {
    id: "forge-unused-exports-baseline-current",
    statement: "The unused-exports baseline shall hold only exports that are still unused.",
    detectors: [{ kind: "step", label: "validate-unused-exports" }],
  },
  {
    id: "forge-barrel-reexports-only",
    statement: "A `mod.ts` shall hold only `export { … } from` and `export type { … } from` statements.",
    detectors: [{ kind: "step", label: "validate-barrel-discipline" }],
  },
  {
    id: "forge-barrel-own-files",
    statement: "A `mod.ts` shall export only symbols that originate in a file it owns or in an outside package.",
    detectors: [{ kind: "step", label: "validate-barrel-discipline" }],
  },
  {
    id: "forge-barrel-one-name",
    statement: "A `mod.ts` shall export each symbol under one name.",
    detectors: [{ kind: "step", label: "validate-barrel-discipline" }],
  },
  {
    id: "forge-barrel-one-barrel",
    statement: "Each symbol shall be exported by at most one `mod.ts`.",
    detectors: [{ kind: "step", label: "validate-barrel-discipline" }],
  },
  {
    id: "forge-unpublished-barrel-used",
    statement:
      "An unpublished `mod.ts` shall have an importer beyond its own directory, and every such importer outside tests shall reach its files through it.",
    detectors: [{ kind: "step", label: "validate-barrel-discipline" }],
  },
  {
    id: "forge-reachable-file",
    statement:
      "Every module in the reachable-files step's `sources` shall be reached from a declared entry point or carry the `unreachable-file` marker.",
    detectors: [{ kind: "step", label: "validate-reachable-files" }],
  },
  {
    id: "forge-unreachable-marker-current",
    statement: "The `unreachable-file` marker shall sit only on a file that no declared entry point reaches.",
    detectors: [{ kind: "step", label: "validate-reachable-files" }],
  },
  {
    id: "forge-container-no-export",
    statement:
      "A container — `storage`, `ui`, `crypto`, `render`, `services`, `tooling` — shall have no export subpath of its own, only its children do.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^\s*"\./(?:storage|ui|crypto|render|services|tooling)"\s*:`,
        paths: ["package.json"],
        level: "fail",
        examples: {
          hits: [
            ["package.json", '    "./services": "./src/services/mod.ts",'],
            ["package.json", '    "./storage": "./src/storage/mod.ts",'],
          ],
          passes: [
            ["package.json", '    "./services/mail": "./src/services/mail/mod.ts",'],
            ["package.json", '    "./storage/db": {'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-node-shim-own-program",
    statement: "A suite referencing the node shim shall compile in a program of its own, not beside the Worker files.",
    detectors: [
      { kind: "step", label: "typecheck:workers-consumer" },
      { kind: "step", label: "validate-config-files" },
    ],
  },
  {
    id: "forge-ui-server-not-in-browser",
    statement: "No browser entry — a `…/client` namespace or a `client.ts` module — shall import `ui/server`.",
    detectors: [
      { kind: "step", label: "validate-namespace-graph" },
      {
        // The step sees namespaces, so a `client.ts` entry inside a namespace that may import `ui/server` needs the line pattern too.
        kind: "rg",
        pattern: String.raw`from "(?:\./|(?:\.\./)+)server/|from "@y-core/forge/ui/server"`,
        paths: ["src/ui/"],
        include: ["client.ts", "src/ui/client/**"],
        exclude: ["*.test.*", "*.browser.ts"],
        level: "fail",
        examples: {
          hits: [
            ["src/ui/chrome/client.ts", 'import { Resumable } from "../server/mod";'],
            ["src/ui/client/probe.ts", 'import { Resumable } from "../server/mod";'],
            ["src/ui/client/a/b/deep.ts", 'import { Resumable } from "../../../server/mod";'],
            ["src/ui/client.ts", 'import { Resumable } from "./server/mod";'],
          ],
          passes: [["src/ui/chrome/menu.tsx", 'import { Resumable } from "../server/mod";']],
        },
      },
    ],
  },
  {
    id: "forge-resumable-name-registered",
    statement: "A `Resumable`'s `name` shall be a scope some client module registers with `registerScope`.",
    detectors: [{ kind: "runtime" }],
  },
  {
    id: "forge-bun-imported-not-global",
    statement: "A spec or a build-time module shall import `Bun` from `bun`, not name the global.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-globals" }],
  },
  {
    id: "forge-tooling-subpath-build-time-only",
    statement: "An app's `src/` and `tests/` shall not import a `@y-core/forge/tooling` subpath.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "forge-auth-web-redirect-helper",
    statement: "Code in `src/auth/web/` shall redirect through `createAuthRedirect`, never `createRedirectResponse` directly.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "forge-spec-no-local-browser",
    statement: "A spec under `tests/` shall not call Playwright's `launch`, `launchPersistentContext` or `launchServer`.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-properties" }],
  },
  {
    id: "forge-asset-sprite-refusal",
    statement: "A sprite build shall fail on a missing local source file and on a group that yields no symbol, rather than exit 0.",
    detectors: [{ kind: "test", path: "src/tooling/assets/sprites.test.ts" }],
  },
  {
    id: "forge-auth-d1-outage-503",
    statement: "An auth guard, redirect or account page whose D1 read fails shall answer `503` rather than act on a guess.",
    detectors: [
      { kind: "test", path: "src/auth/web/guards.test.ts" },
      { kind: "test", path: "src/auth/web/loaders.test.ts" },
    ],
  },
  {
    id: "forge-auth-passkey-delete-owner-scoped",
    statement: "Removing a passkey shall scope its `DELETE` to the owner inside the statement's own `WHERE`.",
    detectors: [{ kind: "test", path: "src/auth/stores/credentials.test.ts" }],
  },
  {
    id: "forge-auth-last-admin-atomic",
    statement: "The last-admin guard shall sit in the demoting statement's own `WHERE`, not in a count read before the write.",
    detectors: [{ kind: "test", path: "src/auth/admin/service.test.ts" }],
  },
  {
    id: "forge-auth-acting-admin-atomic",
    statement: "A write naming an acting administrator shall check, in its own batch, that the account is still an active administrator.",
    detectors: [
      { kind: "test", path: "src/auth/stores/admin-users.test.ts" },
      { kind: "test", path: "src/auth/issuer/stores/events.test.ts" },
      { kind: "test", path: "src/auth/web/mount.test.ts" },
    ],
  },
  {
    id: "forge-auth-origin-session-lives",
    statement:
      "Registering a passkey, confirming, replacing or removing a factor, using a recovery code and revoking sessions shall each check, in its own batch, that the session it names still exists.",
    detectors: [
      { kind: "test", path: "src/auth/stores/credentials.test.ts" },
      { kind: "test", path: "src/testing/auth-stores.test.ts" },
    ],
  },
  {
    id: "forge-session-anonymous-on-worker",
    statement:
      "A Worker shall mount `createAnonymousSession` rather than `createSessionMiddleware`, unless the caller already holds a `SessionStorage`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`createSessionMiddleware\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs", "src/session/**"],
        level: "warn",
        triage:
          "A hit is legitimate where the caller already holds a `SessionStorage` it built itself; a Worker building one per request from a KV binding is the breach.",
        examples: {
          hits: [["src/app/forge-app.ts", "app.use(createSessionMiddleware(storage, cookie));"]],
          passes: [["src/session/middleware.ts", "export function createSessionMiddleware(storage, cookie) {"]],
        },
      },
    ],
  },
  {
    id: "forge-worker-compat-posture",
    statement:
      "A forge app's wrangler config shall set `no_nodejs_compat`, `no_nodejs_compat_v2` and `new_module_registry` at the compatibility date it already carries.",
    detectors: [{ kind: "test", path: "src/tooling/gate/checks/compatibility.test.ts" }],
  },
  {
    id: "forge-node-bundle-generated",
    statement: "A committed `.node.mjs` bundle shall be written only by `bun run gen:bundles`, never edited by hand.",
    detectors: [
      { kind: "step", label: "validate-result-bundle" },
      { kind: "step", label: "validate-storage-db-bundle" },
      { kind: "step", label: "validate-testing-auth-client-bundle" },
      { kind: "step", label: "validate-testing-d1-bundle" },
      { kind: "step", label: "validate-testing-form-bundle" },
      { kind: "step", label: "validate-testing-harness-bundle" },
      { kind: "step", label: "validate-testing-markup-bundle" },
      { kind: "step", label: "validate-testing-totp-bundle" },
      { kind: "step", label: "validate-testing-turnstile-bundle" },
      { kind: "step", label: "validate-testing-webauthn-bundle" },
      { kind: "step", label: "validate-testing-zone-bundle" },
      { kind: "step", label: "validate-tooling-cf-wrangler-bundle" },
      { kind: "step", label: "validate-tooling-db-host-bundle" },
      { kind: "step", label: "validate-tooling-playwright-bundle" },
      { kind: "step", label: "validate-ui-contracts-bundle" },
      { kind: "step", label: "validate-validation-bundle" },
    ],
  },
  {
    id: "forge-db-restore-target-empty",
    statement: "A restore shall import only into a database it creates or into a standby holding no table.",
    detectors: [{ kind: "test", path: "src/tooling/db/backup/commands.test.ts" }],
  },
  {
    id: "forge-db-promote-refuses-mismatch",
    statement: "Promotion shall refuse a restore whose report holds a mismatch or whose dump came from another database, and write nothing.",
    detectors: [{ kind: "test", path: "src/tooling/db/backup/promote.test.ts" }],
  },
  {
    id: "forge-rawhtml-escaped",
    statement: "Every dynamic string interpolated into `markSafeHtml` or raw concatenation shall pass through `escapeHtml` first.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`markSafeHtml\(\s*\x60[^\x60]*\$\{(?!escapeHtml\()`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        pcre: true,
        level: "warn",
        triage:
          "A hit is legitimate when every unescaped interpolation on the line is a module constant, an attribute name forge owns, or a value already `SafeHtml`; a string that came from a request or a caller is the breach.",
        examples: {
          hits: [["src/render/htmx/fragment.ts", "  return markSafeHtml(`<p>${message}</p>`);"]],
          passes: [["src/render/htmx/fragment.ts", "  return markSafeHtml(`<p>${escapeHtml(message)}</p>`);"]],
        },
      },
    ],
  },
  {
    id: "forge-env-error-format",
    statement: "Code shall throw an env or config failure through `formatEnvIssues`, not hand-roll the `Invalid environment:` text.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`Invalid environment:`,
        paths: ["src/", "warden/src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs", "src/validation/parse-env.ts"],
        level: "fail",
        examples: {
          hits: [["src/app/config.ts", "  throw new Error(`Invalid environment: ${field}`);"]],
          passes: [["src/validation/parse-env.ts", "  throw new Error(`Invalid environment: ${formatEnvIssues(issues)}`);"]],
        },
      },
    ],
  },
  {
    id: "forge-no-deprecation-shim",
    statement: "Forge shall mark nothing `@deprecated` before v1.0.0, because a breaking change is made outright.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`@deprecated`,
        paths: ["src/", "warden/src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: { hits: [["src/app/mod.ts", "/** @deprecated Use createApp. */"]], passes: [["src/app/mod.ts", "/** Builds the app. */"]] },
      },
    ],
  },
  {
    id: "forge-htmx-trusted-selectors",
    statement:
      "A selector-, trigger- or JSON-valued htmx attribute that `createHxAttrs` or a pattern helper produces shall come from developer-authored source, never from request input.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:target|select|include|trigger|sync|values|headers):\s*[^,}]*(?:c\.req\b|\.searchParams|\.params\b|formData)`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "A hit is legitimate when the request value only picks between literal, developer-authored selectors; a request value that reaches the attribute itself is the breach.",
        examples: {
          hits: [["src/render/htmx/htmx-patterns.ts", '  target: c.req.query("target"),']],
          passes: [["src/render/htmx/htmx-patterns.ts", '  target: "#results",']],
        },
      },
    ],
  },
  {
    id: "forge-render-url-attrs-no-hx",
    statement: "The renderer's URL-attribute set shall hold no `hx-` attribute name.",
    detectors: [{ kind: "test", path: "src/render/jsx/render-to-string.test.ts" }],
  },
  {
    id: "forge-htmx-evaluated-literal",
    statement:
      "An `hx-on` handler body in trusted markup, a `js:`-prefixed htmx value or a trigger filter shall be built from literal, developer-authored source only.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`hx-on[\w:-]*=["']?\$\{|hx-(?:vals|headers|confirm)=\{?["'\x60](?:js|javascript):`,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.ts"],
        level: "warn",
        triage:
          "A hit is legitimate when the interpolated or braced value is a literal or a module constant written by a developer; one built from props, request data or stored content is the breach, and `escapeHtml` does not make an `hx-on` body safe.",
        examples: {
          hits: [["src/render/htmx/fragment.ts", '  return markSafeHtml(`<button hx-on:click="${handler}">go</button>`);']],
          passes: [["src/render/htmx/fragment.ts", "  return markSafeHtml(`<button hx-on:click=\"htmx.trigger(this, 'go')\">go</button>`);"]],
        },
      },
    ],
  },
  {
    id: "forge-jsx-no-hx-on-type",
    statement: "`src/render/jsx/types.ts` shall not type an `hx-on:` attribute.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`hx-on`,
        paths: ["src/render/jsx/types.ts"],
        level: "fail",
        examples: {
          hits: [["src/render/jsx/types.ts", '  "hx-on:click"?: string | undefined;']],
          passes: [["src/render/jsx/types.ts", '  "hx-get"?: string | undefined;']],
        },
      },
    ],
  },
  {
    id: "forge-htmx-default-selector-safe",
    statement: "A pattern helper's default shall name no selector whose absence fails silently.",
    detectors: [
      { kind: "test", path: "src/render/htmx/htmx-patterns.test.tsx" },
      {
        kind: "rg",
        pattern: String.raw`closest `,
        paths: ["src/render/htmx/htmx-patterns.ts"],
        level: "fail",
        examples: {
          hits: [["src/render/htmx/htmx-patterns.ts", '  sync: "closest form:abort",']],
          passes: [["src/render/htmx/htmx-patterns.ts", '  sync: "this:abort",']],
        },
      },
    ],
  },
  {
    id: "forge-htmx-partial-by-request-type",
    statement: "A handler that answers a page or a fragment from one route shall choose by `isPartial`, not by `isHxRequest`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`isHxRequest\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs", "src/render/htmx/**"],
        level: "warn",
        triage:
          "A hit is legitimate where the branch picks an htmx mechanism for any htmx request — `HX-Redirect` in place of a 3xx, a retarget header — rather than choosing between a page and a fragment, which is the breach.",
        examples: {
          hits: [["src/app/page.ts", "  if (isHxRequest(c)) return fragment;"]],
          passes: [["src/render/htmx/htmx-headers.ts", "export function isHxRequest(c) {"]],
        },
      },
    ],
  },
  {
    id: "forge-csrf-cap-matches-action",
    statement: "A route that raises `defineAction`'s `maxBytes` shall raise the CSRF policy's cap to match.",
    detectors: [{ kind: "test", path: "src/form/parse-form-data.test.ts" }],
  },
  {
    id: "forge-body-schema-strict",
    statement: "A `defineAction` body schema and a `definePage` `query` schema shall be a `v.strictObject` at the top level, not a `v.object`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:schema|query):\s*v\.object\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "A hit is legitimate when the key belongs to something other than a route's body or query schema; a `v.object` nested inside a `v.strictObject` never reaches the pattern.",
        examples: {
          hits: [["src/app/action.ts", "  schema: v.object({ name: v.string() }),"]],
          passes: [["src/app/action.ts", "  schema: v.strictObject({ name: v.string() }),"]],
        },
      },
    ],
  },
  {
    id: "forge-pipeline-builders-two",
    statement:
      "A third pipeline builder beside `definePage` and `defineAction` shall move every builder into a new `handler` namespace rather than join `app`.",
    detectors: [{ kind: "test", path: "src/app/handler-factory.test.ts" }],
  },
  {
    id: "forge-subpath-bound",
    statement: "A new export subpath shall be bound to a governing rule before it ships.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "forge-security-no-identity-import",
    statement: "`security` shall not import `session` or `auth`, because a transport guard reads only the HTTP envelope.",
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
  {
    id: "forge-action-validation-order",
    statement:
      "A mutating handler shall read the body under a size limit and verify CSRF and any challenge before it parses the body against its schema.",
    detectors: [{ kind: "test", path: "src/app/action.test.ts" }],
  },
  {
    id: "forge-action-builder-steps",
    statement:
      "`defineAction` shall take the body limit, the challenge, the schema parse and the service hand-off from route configuration, and shall leave CSRF verification to the chain's middleware.",
    detectors: [{ kind: "test", path: "src/app/action.test.ts" }],
  },
  {
    id: "forge-security-headers-first",
    statement: "`createSecurityHeaders` shall be registered ahead of any middleware or handler that reads the nonce or a security header.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.use\(.*createSecurityHeaders\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs", "src/app/middleware-chain.ts"],
        level: "warn",
        triage:
          'A hit is a hand-written chain: legitimate when nothing registered before it calls `getNonce` or reads a security header, which would read `""` there; `applyMiddlewareChain` holds the order for every chain it builds.',
        examples: {
          hits: [["src/app/forge-app.ts", 'app.use("*", createSecurityHeaders(options));']],
          passes: [["src/app/middleware-chain.ts", '  app.use("*", createSecurityHeaders(options.securityHeaders));']],
        },
      },
    ],
  },
  {
    id: "forge-security-headers-app-wide",
    statement:
      "`createSecurityHeaders` shall be registered on the wildcard path, never on a narrower one, and a route that needs a wider policy shall take `createRouteSecurityHeaders`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.use\(\s*\[?\s*["'\x60]/(?:[^*"'\x60][^"'\x60]*)?["'\x60]\s*\]?\s*,\s*createSecurityHeaders\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/app/forge-app.ts", 'app.use("/admin/*", createSecurityHeaders(options));'],
            ["src/app/forge-app.ts", 'app.use(["/admin/*"], createSecurityHeaders(options));'],
            ["src/app/forge-app.ts", 'app.use("/", createSecurityHeaders(options));'],
          ],
          passes: [
            ["src/app/forge-app.ts", 'app.use("*", createSecurityHeaders(options));'],
            ["src/app/forge-app.ts", 'app.use("/*", createSecurityHeaders(options));'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-rate-limit-per-route",
    statement: "An application shall mount `createRateLimiter` on its high-risk paths, not on every route.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.use\(\s*(\[?\s*["'\x60]/?\*["'\x60]\s*\]?\s*,\s*)?createRateLimiter\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "fail",
        examples: {
          hits: [
            ["src/app/forge-app.ts", "app.use(createRateLimiter(options));"],
            ["src/app/forge-app.ts", 'app.use("*", createRateLimiter(options));'],
            ["src/app/forge-app.ts", 'app.use(["*"], createRateLimiter(options));'],
          ],
          passes: [["src/app/forge-app.ts", 'app.use("/login", createRateLimiter(options));']],
        },
      },
    ],
  },
  {
    id: "forge-form-content-type-not-api",
    statement: "`requireFormContentType` shall not guard an API route that accepts JSON.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.use\(\s*["'\x60]/api/[^"'\x60]*["'\x60]\s*,\s*requireFormContentType\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage: "A hit is legitimate only on an `/api/` path that accepts HTML form bodies alone; a JSON API answers `415` to every client.",
        examples: {
          hits: [["src/app/forge-app.ts", 'app.use("/api/*", requireFormContentType());']],
          passes: [["src/app/forge-app.ts", 'app.use("/contact", requireFormContentType());']],
        },
      },
    ],
  },
  {
    id: "forge-state-attrs-before-caller-props",
    statement: "A component shall spread its state attributes before the forwarded caller props, so the caller's duplicate key wins.",
    detectors: [{ kind: "test", path: "src/ui/conformance.test.tsx" }],
  },
  {
    id: "forge-client-repaint-pinned",
    statement:
      "Every `src/ui/client` controller that calls `applyStateToElement` shall have a co-located test that reads an `aria-` attribute and a state attribute.",
    detectors: [{ kind: "test", path: "src/ui/contracts/state-attrs.test.ts" }],
  },
  {
    id: "forge-binding-check-app-wide",
    statement: "Every `validateXBinding` and `validateBindings` shall be registered on the wildcard path, not on a path prefix.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.use\(\s*(?!["'\x60]\*["'\x60])[^,]+,\s*validate\w*Bindings?\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        pcre: true,
        level: "warn",
        triage:
          "A hit is legitimate only for an optional binding that a single path prefix uses; any other prefix leaves the remaining paths serving with a broken binding.",
        examples: {
          hits: [
            ["src/app/forge-app.ts", 'app.use("/api/*", validateD1Binding("DB"));'],
            ["src/app/forge-app.ts", 'app.use("/api/*", validateQueueBinding("Q"));'],
          ],
          passes: [["src/app/forge-app.ts", 'app.use("*", validateD1Binding("DB"));']],
        },
      },
    ],
  },
  {
    id: "forge-log-persist-stack-short",
    statement: "`persistStack` shall be set only on a `createKvLogChannel` writing to a short-retention debug namespace.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`persistStack:\s*true`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "A hit is legitimate only where the channel's namespace or `defaultTtl` is short-retention debug storage; a production log namespace is the breach.",
        examples: {
          hits: [["src/logging/kv-channel.ts", "  createKvLogChannel(env.LOGS_KV, { persistStack: true }),"]],
          passes: [["src/logging/kv-channel.ts", "  createKvLogChannel(env.LOGS_KV, { persistStack: false }),"]],
        },
      },
    ],
  },
  {
    id: "forge-logging-never-fails-work",
    statement: "A logging call, its `flush` and its `onChannelError` hook shall never throw into or reject on the work the logging describes.",
    detectors: [{ kind: "test", path: "src/logging/logger.test.ts" }],
  },
  {
    id: "forge-log-newest-first",
    statement: "A log listing shall open on the newest record.",
    detectors: [{ kind: "test", path: "src/logging/kv-channel.test.ts" }],
  },
  {
    id: "forge-request-id-before-logger",
    statement: "`createRequestIdMiddleware` shall run before `createRequestLogger`.",
    detectors: [{ kind: "test", path: "src/app/middleware-chain.test.ts" }],
  },
  {
    id: "forge-log-no-debug-in-production",
    statement: "A production channel config shall not enable the `debug` level.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`minLevel:\s*["'\x60]debug["'\x60]|withLevels\([^)]*["'\x60]debug["'\x60]|LOG_LEVEL\s*=\s*["'\x60]debug["'\x60]`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "A hit is legitimate in a development, test or preview environment's config; a production channel or deployment variable is the breach.",
        examples: { hits: [["src/logging/logger.ts", '  minLevel: "debug",']], passes: [["src/logging/logger.ts", '  minLevel: "info",']] },
      },
    ],
  },
  {
    id: "forge-logging-redact-by-default",
    statement:
      "`createLogger` shall redact each record once, before the channel fan-out, so a channel wrapper can tighten the floor and never relax it.",
    detectors: [{ kind: "test", path: "src/logging/logger.test.ts" }],
  },
  {
    id: "forge-settle-timing-spec-only",
    statement: "A spec shall change htmx's settle timing inside the spec, never in production configuration.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`defaultSettleDelay`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs"],
        level: "warn",
        triage:
          "A hit outside a browser spec is legitimate only where the value restates htmx's own default; a production change made to suit a spec is the breach.",
        examples: {
          hits: [["src/ui/client/htmx.ts", "htmx.config.defaultSettleDelay = 200;"]],
          passes: [["src/ui/client/resume.browser.ts", "htmx.config.defaultSettleDelay = 200;"]],
        },
      },
    ],
  },
  {
    id: "forge-test-leaves-no-temp",
    statement: "`test` and `test:workerd:cross-engine` shall fail when their suite leaves an entry in its `TMPDIR`.",
    detectors: [
      { kind: "step", label: "test" },
      { kind: "test", path: "src/tooling/gate/builders.test.ts" },
    ],
  },
  {
    id: "forge-gate-warning-fails-step",
    statement: "A gate lint step shall run `bun lint` with `--max-warnings=0`, so a warning fails it as an error would.",
    detectors: [{ kind: "test", path: "src/tooling/gate/builders.test.ts" }],
  },
  {
    id: "forge-contrast-exemption-reason",
    statement: "An accepted contrast exemption shall state a non-empty reason.",
    detectors: [{ kind: "step", label: "validate-contrast" }],
  },
  {
    id: "forge-scheme-no-p3",
    statement: "No forge scheme shall ship a `display-p3` or `color-gamut` branch.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`display-p3|color-gamut`,
        paths: ["src/ui/assets/css/"],
        exclude: ["*.test.*"],
        level: "fail",
        examples: {
          hits: [["src/ui/assets/css/theme-slate.css", "@media (color-gamut: p3) {"]],
          passes: [["src/ui/assets/css/theme-slate.css", "@media (prefers-color-scheme: dark) {"]],
        },
      },
    ],
  },
  {
    id: "forge-client-no-data-nonce",
    statement: "Forge's client code shall not write or read a `data-nonce` attribute of its own.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`data-nonce`,
        paths: ["src/ui/client/"],
        exclude: ["*.test.*", "*.browser.ts"],
        level: "fail",
        examples: {
          hits: [["src/ui/client/turnstile.ts", '  script.setAttribute("data-nonce", nonce);']],
          passes: [["src/ui/client/turnstile.ts", '  script.setAttribute("nonce", nonce);']],
        },
      },
    ],
  },
  {
    id: "forge-ui-one-anchor-name",
    statement: "`anchor-name` shall be declared on one slot only.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`anchor-name:\s*--`,
        paths: ["src/ui/assets/css/"],
        level: "warn",
        triage: "One hit is legitimate: `--forge-tooltip` on the tooltip trigger slot; a second declaration names a composed element twice.",
        examples: {
          hits: [["src/ui/assets/css/forge-ui.css", "    anchor-name: --forge-tooltip;"]],
          passes: [["src/ui/assets/css/forge-ui.css", "    position-anchor: --forge-tooltip;"]],
        },
      },
    ],
  },
  {
    id: "forge-no-guard-form-spread",
    statement:
      "A forge call site shall not satisfy an optional prop's type with a `!== undefined` guard-form spread, and shall widen the declaration instead.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.\.\.\([\w.]+(?:\["[\w-]+"\])? (?:!== undefined \? \{ "?[\w-]+"?: [^,{}]+ \} : \{\}\)|=== undefined \? \{\} : \{ "?[\w-]+"?: [^,{}]+ \}\))`,
        paths: ["src/ui/", "src/render/jsx/"],
        exclude: ["*.test.*", "*.browser.ts", "*.md", "*.mjs", "src/ui/contracts/vocabulary.ts"],
        level: "warn",
        triage:
          "A hit is legitimate where the spread adds attributes that exist only together, such as `Carousel`'s `role` and `aria-roledescription` beside its label, or builds a `Record<string, string>` a contract returns; a spread guarding one attribute or option is the breach, inside an object literal as much as in JSX.",
        examples: {
          hits: [
            ["src/ui/core/button.tsx", '<button {...(label !== undefined ? { "aria-label": label } : {})} />'],
            ["src/ui/core/button.tsx", '<button {...(props.label !== undefined ? { "aria-label": props.label } : {})} />'],
            ["src/ui/chrome/toolbar.tsx", "        {...(active === undefined ? {} : { pressed: active })}"],
            ["src/ui/core/field.tsx", "    ...(field.scope !== undefined ? { scope: field.scope } : {}),"],
            ["src/ui/core/field.tsx", '    ...(props["aria-describedby"] !== undefined ? { existing: props["aria-describedby"] } : {}),'],
          ],
          passes: [
            ["src/ui/core/button.tsx", "<button aria-label={label} {...(open ? { open: true } : {})} />"],
            ["src/ui/core/carousel.tsx", '      {...(label !== undefined ? { role: "region", "aria-label": label } : {})}'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-tooltip-trigger-aria-disabled",
    statement: "An inert tooltip trigger shall render `aria-disabled`, never the native `disabled`.",
    detectors: [{ kind: "test", path: "src/ui/core/tooltip.test.tsx" }],
  },
  {
    id: "forge-error-response-hardened",
    statement:
      "An error response shall carry the hardening headers a success response would, or the baseline set where the middleware chain never ran.",
    detectors: [
      { kind: "test", path: "src/app/app.test.ts" },
      { kind: "test", path: "src/app/hardened-response.test.ts" },
      { kind: "test", path: "src/app/worker-module.test.ts" },
    ],
  },
  {
    id: "forge-ui-core-no-dom",
    statement: "Source under `src/ui/core` shall not reach `document` or `window`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:document|window)\??\.[A-Za-z_$]`,
        paths: ["src/ui/core"],
        exclude: ["*.test.*", "*.browser.*", "*.md"],
        level: "fail",
        examples: {
          hits: [
            ["src/ui/core/dialog.tsx", "  const body = globalThis.document?.body;"],
            ["src/ui/core/dialog.tsx", "  const node = document.getElementById(id);"],
          ],
          passes: [
            ["src/ui/core/empty-state.tsx", "  /** Heading level, from the section's position in the document. Defaults to 3. */"],
            ["src/ui/core/dialog.browser.ts", "  const node = document.getElementById(id);"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-refusal-reason-not-sent",
    statement:
      "Code shall not write a guard's refusal reason into the response sent to the client, and shall keep it for the log and for branching.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\$\{[^}]*\brefusal\.reason\b|(?:Response|json|text|set|append)\([^)]*\brefusal\.reason\b`,
        paths: ["src"],
        exclude: ["*.test.*", "*.md"],
        level: "warn",
        triage:
          "A read that branches on the reason or feeds a log line is the sanctioned use, as `src/security/refusal.ts` and `src/auth/web/guards.ts` do; a reason interpolated into a body, a header or a `Response` is the leak.",
        examples: {
          hits: [["src/app/api.ts", "  onRefuse: (_c, refusal) => createJsonResponse({ reason: refusal.reason }, refusal.status),"]],
          passes: [
            ["src/app/api.ts", "  onRefuse: (_c, refusal) => createJsonResponse({ status: refusal.status }, refusal.status),"],
            ["src/app/refusal.test.tsx", '    expect(refusal.reason).toBe("cross-site");'],
            ["src/auth/web/guards.ts", '    refusal.reason !== "no-policy" &&'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-csrf-field-name-derived",
    statement:
      'Runtime source shall take the CSRF field name from `csrfFieldCtx` or `CSRF_FIELD_DEFAULT`, and shall not spell it as the literal `"_csrf"`.',
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`["']_csrf["']`,
        paths: ["src"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "src/form/constants.ts"],
        level: "fail",
        examples: {
          hits: [["src/form/drop.ts", 'const field = "_csrf";']],
          passes: [
            ["src/form/constants.ts", 'export const CSRF_FIELD_DEFAULT = "_csrf";'],
            ["src/form/csrf.test.ts", '    body.set("_csrf", token);'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-jsx-over-html-tag",
    statement:
      "Default: server markup should be written as JSX components rather than with the `html` tagged template, unless the result is a raw fragment spliced into an existing HTML string.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(?<![\w\x60.])html\x60`,
        pcre: true,
        paths: ["src"],
        include: ["*.ts", "*.tsx"],
        exclude: ["src/html/**", "*.test.*", "*.md", "src/app/error-page.ts"],
        level: "warn",
        triage:
          "A raw fragment spliced into an HTML string passes, and so does a whole document a fallback assembles from escaped values, as `src/app/error-page.ts` does; markup a component could render is the defect.",
        examples: {
          hits: [["src/app/not-found.ts", '    const doc = html`<html lang="en">']],
          passes: [
            ["src/render/markdown/trusted-types.ts", "/** The Trusted Types policy the viewport writes its `html` rendering through. */"],
            ["src/html/html.ts", "export const empty = html``;"],
          ],
        },
      },
    ],
  },
  {
    id: "forge-htmx-success-attr-literal",
    statement: "The `successAttr` option shall be a literal written in source, never a value derived from a request.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bsuccessAttr:\s*[^"'\s]`,
        paths: ["src"],
        exclude: ["src/render/htmx/fragment.ts", "*.test.*", "*.md"],
        level: "warn",
        triage: "An identifier bound to a string constant passes; a value from request data or a caller's parameter is the defect.",
        examples: {
          hits: [["src/auth/web/settings.tsx", '  renderSuccess(message, { successAttr: c.req.query("marker") })']],
          passes: [
            ["src/render/htmx/types.ts", "  successAttr?: string;"],
            ["src/auth/web/settings.tsx", '  renderSuccess(message, { successAttr: "data-saved" })'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-keyring-not-auth-ring",
    statement:
      "Code shall seal at rest, sign a key-ring value or derive a pseudonym only under a ring `importKeyRing` built, never under the auth key ring.",
    detectors: [
      { kind: "test", path: "src/crypto/keyring/seal.test.ts" },
      { kind: "test", path: "src/crypto/keyring/pseudonym.test.ts" },
      { kind: "test", path: "src/crypto/keyring/ring.test.ts" },
      { kind: "runtime" },
    ],
  },
  {
    id: "forge-session-regenerate-on-privilege",
    statement: "A sign-in, a sign-out or any other privilege change shall regenerate the session id.",
    detectors: [{ kind: "test", path: "src/auth/web/identity.test.ts" }],
  },
  {
    id: "forge-session-single-mount",
    statement: "A request shall pass through exactly one session middleware, and a handler shall not replace the session it set.",
    detectors: [{ kind: "test", path: "src/session/anonymous.test.ts" }, { kind: "runtime" }],
  },
  {
    id: "forge-cf-no-ambient-dev-condition",
    statement: "A shell that builds or deploys shall not export `forge-dev` in `WRANGLER_BUILD_CONDITIONS`.",
    detectors: [{ kind: "test", path: "src/tooling/cf/dev/unarmed.test.ts" }],
  },
  {
    id: "forge-cf-armed-never-deployed",
    statement:
      "No deploy shall read an armed artifact or carry a development setting: no `forge-dev` condition, no `__FORGE_DEV__` define, no development module alias and no development-only binding.",
    detectors: [
      { kind: "test", path: "src/tooling/gate/checks/deploy-unarmed.test.ts" },
      { kind: "test", path: "src/tooling/cf/dev/deploy.test.ts" },
    ],
  },
  {
    id: "forge-cf-deploy-through-forge",
    statement:
      "A deploy command a repository commits shall run `forge cf deploy`, `forge cf upload` or `forge cf preview`, never `wrangler deploy`, `wrangler versions upload`, `wrangler preview` or `cloudflare/wrangler-action`.",
    detectors: [{ kind: "test", path: "src/tooling/gate/checks/deploy-unarmed.test.ts" }],
  },
  {
    id: "forge-cf-uploads-the-judged-build",
    statement:
      "`forge cf deploy`, `forge cf upload` and `forge cf apply --commit` shall bundle the Worker once and upload the files they judged, refusing a config under which that upload would differ from wrangler's own bundled one.",
    detectors: [
      { kind: "test", path: "src/tooling/cf/dev/deploy.test.ts" },
      { kind: "test", path: "src/tooling/cf/apply/steps.test.ts" },
    ],
  },
  {
    id: "forge-cf-deploys-only-in-workers-builds",
    statement:
      "`forge cf deploy`, `forge cf upload` and `forge cf preview` shall upload only where Workers Builds runs them (`WORKERS_CI=1`), refusing elsewhere before any request or spawn; `--check` judges the bundle anywhere and uploads nothing, and no forge message shall name a deploy run from anywhere but Workers Builds or the dashboard.",
    detectors: [
      { kind: "test", path: "src/tooling/cf/dev/deploy.test.ts" },
      { kind: "test", path: "src/tooling/cf/secrets/status.test.ts" },
      { kind: "test", path: "src/tooling/cf/secrets/rotate.test.ts" },
      { kind: "test", path: "src/tooling/gate/checks/deploy-unarmed.test.ts" },
    ],
  },
  {
    id: "forge-cf-prune-needs-sole-prefix",
    statement: "`cf sync` shall delete an account resource only when no other Worker's prefix matches its name.",
    detectors: [
      { kind: "test", path: "src/tooling/cf/account/handlers/provisioned.test.ts" },
      { kind: "test", path: "src/tooling/cf/account/commands.test.ts" },
    ],
  },
  {
    id: "forge-cf-local-env-never-remote",
    statement:
      "`forge cf deploy`, `forge cf upload`, `forge cf preview`, `forge cf sync`, every remote `forge cf secret` verb, and every `forge db` and `forge auth` verb given a remote or preview target shall refuse the local environments `dev` and `test`, which only `forge cf dev` serves, before any request or spawn, naming the refused environment; a bare `forge cf sync` shall skip both, its D1 environment pass included, neither listing nor rewriting `env.dev`'s or `env.test`'s D1 ids.",
    detectors: [
      { kind: "test", path: "src/tooling/cf/dev/deploy.test.ts" },
      { kind: "test", path: "src/tooling/cf/account/commands.test.ts" },
      { kind: "test", path: "src/tooling/cf/account/handlers/d1-env.test.ts" },
      { kind: "test", path: "src/tooling/cf/secrets/remote.test.ts" },
      { kind: "test", path: "src/tooling/db/config.test.ts" },
      { kind: "test", path: "src/tooling/db/context.test.ts" },
    ],
  },
  {
    id: "forge-cf-wrangler-args-forge-owned",
    statement:
      "`forge cf deploy`, `forge cf upload` and `forge cf preview` shall pass wrangler only the arguments their own flags build, and `forge cf dev` only those its profile and `.forge/settings.json` build, each refusing every other argument before any request or spawn; a deploy verb shall never read `.forge/settings.json`, and shall refuse a `WRANGLER_CI_OVERRIDE_NAME` that names a Worker other than the one its config resolves.",
    detectors: [
      { kind: "test", path: "src/tooling/cf/dev/deploy.test.ts" },
      { kind: "test", path: "src/tooling/cf/dev/command.test.ts" },
      { kind: "test", path: "src/tooling/cf/dev/settings.test.ts" },
      { kind: "test", path: "src/tooling/gate/checks/deploy-unarmed.test.ts" },
    ],
  },
  {
    id: "forge-ratelimit-one-period",
    statement: "A rate-limit binding shall keep one `period` across every environment.",
    detectors: [{ kind: "test", path: "src/tooling/cf/gen/cf-env-command.test.ts" }],
  },
  {
    id: "forge-cf-sync-pushes-no-local-secret",
    statement: "`forge cf sync`, `--commit` included, shall push no secret value read from a local file.",
    detectors: [{ kind: "test", path: "src/tooling/cf/account/handlers/secrets.test.ts" }],
  },
  {
    id: "forge-cf-sync-secrets-create-only",
    statement: "`forge cf sync --commit` shall write a secret only to a root slot that does not exist, with a value generated in memory.",
    detectors: [
      { kind: "test", path: "src/tooling/cf/secrets/remote.test.ts" },
      { kind: "test", path: "src/tooling/cf/account/handlers/secrets.test.ts" },
    ],
  },
  {
    id: "forge-cf-rotate-writes-inactive-slot",
    statement:
      "`forge cf secret rotate` shall write one value, generated in memory, to the slot the deployed `{ROOT}_ACTIVE` does not name, in one bulk call, and shall read no secret value.",
    detectors: [{ kind: "test", path: "src/tooling/cf/secrets/rotate.test.ts" }],
  },
  {
    id: "forge-cf-rotate-one-pending",
    statement: "`forge cf secret rotate` shall refuse while the committed `{ROOT}_ACTIVE` differs from the deployed one, `--force` included.",
    detectors: [{ kind: "test", path: "src/tooling/cf/secrets/rotate.test.ts" }],
  },
  {
    id: "forge-cf-rotate-force-ttl-only",
    statement: "`forge cf secret rotate --force` shall waive an unmet `ttl` guard and no other guard.",
    detectors: [{ kind: "test", path: "src/tooling/cf/secrets/rotate.test.ts" }],
  },
  {
    id: "forge-cf-rotate-check-max-age",
    statement: "`forge cf secret rotate --check` shall exit non-zero when a root has been live longer than its `maxAgeMs`, one year by default.",
    detectors: [{ kind: "test", path: "src/tooling/cf/secrets/rotate.test.ts" }],
  },
  {
    id: "forge-cf-secret-writes-not-in-workspace",
    statement:
      "Under `IS_SANDBOX=1`, `forge cf secret set` and `forge cf secret rotate` shall refuse every deployed target, and `forge cf sync --commit` shall send no secrets write to any target and report each pending one as an error.",
    detectors: [
      { kind: "test", path: "src/tooling/cf/secrets/set.test.ts" },
      { kind: "test", path: "src/tooling/cf/secrets/rotate.test.ts" },
      { kind: "test", path: "src/tooling/cf/account/handlers/secrets.test.ts" },
    ],
  },
  {
    id: "forge-cf-sync-deletes-only-undeclared",
    statement:
      "`forge cf sync --commit` shall delete only a deployed secret name that no declaration holds and that `--prune` names, or `--prune-key` for a `{ROOT}_A`/`{ROOT}_B` slot or a name ending `_KEY_RING`, and `--prune` shall refuse such a name.",
    detectors: [
      { kind: "test", path: "src/tooling/cf/secrets/remote.test.ts" },
      { kind: "test", path: "src/tooling/cf/account/handlers/secrets.test.ts" },
      { kind: "test", path: "src/tooling/cf/account/commands.test.ts" },
    ],
  },
  {
    id: "forge-local-secrets-gitignored",
    statement:
      "Forge shall write no local secret value, and the gate shall fail, while git tracks a file under `.forge/secrets/` beside the wrangler config or does not ignore `generated.json` or `provided.json` there.",
    detectors: [
      { kind: "test", path: "src/tooling/cf/secrets/local.test.ts" },
      { kind: "test", path: "src/tooling/gate/checks/stray-secret-files.test.ts" },
    ],
  },
  {
    id: "forge-cf-adopt-absent-slot-only",
    statement:
      "`forge cf secret set` with `--adopt` shall write one key read from stdin only to a `{ROOT}_A` or `{ROOT}_B` slot the target does not hold, and shall refuse a key ring.",
    detectors: [{ kind: "test", path: "src/tooling/cf/secrets/set.test.ts" }],
  },
  {
    id: "forge-warden-not-imported-from-src",
    statement: "No module under `src/` shall import from `warden/`.",
    detectors: [{ kind: "step", label: "validate-import-boundary" }],
  },
  {
    id: "forge-fleet-settings-deny-push-options",
    statement: "The fleet settings shall deny every agent Bash `git push`, so only the user pushes, from the host.",
    detectors: [{ kind: "test", path: "warden/src/sync/sync.test.ts" }],
  },
  {
    id: "forge-ui-control-one-barrel",
    statement: "A module shall take each control name from `ui/core` or from `ui/controls`, never from both.",
    detectors: [{ kind: "lint", key: "forge/control-one-barrel" }],
  },
  {
    id: "forge-loader-no-header-mutation",
    statement: "A `definePage` loader shall not set, append or delete a header.",
    detectors: [{ kind: "lint", key: "forge/loader-no-header-mutation" }],
  },
  {
    id: "forge-ui-peer-from-sibling",
    statement: "An element shall carry a `peer-` variant only where an earlier sibling carries the `peer` class.",
    detectors: [{ kind: "lint", key: "forge/peer-from-sibling" }],
  },
  {
    id: "forge-no-own-specifier",
    statement: "Forge's own source under `src/` and `warden/src/` shall import a concrete file, never the `@y-core/forge` package specifier.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "forge-crypto-symmetric-256",
    statement: "A primitive keyed by a key forge owns shall have at least 256 bits of key and at least 256 bits of hash output.",
    detectors: [
      {
        // The HOTP primitive and the TOTP test helper are exempt: the authenticator apps set that algorithm, not forge.
        kind: "rg",
        pattern: String.raw`["'][Ss][Hh][Aa]-1["']|\blength:\s*(128|192)\b`,
        paths: ["src/"],
        exclude: [
          "src/crypto/primitives/hotp.ts",
          "src/crypto/primitives/types.ts",
          "src/testing/**",
          "*.test.*",
          "*.fixture.*",
          "*.browser.ts",
          "*.md",
          "*.mjs",
        ],
        level: "fail",
        examples: {
          hits: [
            [
              "src/crypto/primitives/hmac.ts",
              '  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-1" }, false, ["sign", "verify"]);',
            ],
            [
              "src/crypto/primitives/aead.ts",
              '  return crypto.subtle.generateKey({ name: "AES-GCM", length: 128 }, false, ["encrypt", "decrypt"]);',
            ],
            ["src/crypto/primitives/hmac.ts", '  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "sha-1" }, false, ["sign"]);'],
          ],
          passes: [
            [
              "src/crypto/primitives/hmac.ts",
              '  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);',
            ],
            ["src/crypto/primitives/hotp.ts", 'const DEFAULT_HASH: HotpHash = "SHA-1";'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-crypto-asymmetric-post-quantum",
    statement: "An asymmetric primitive that forge adds for a key it owns shall be post-quantum or hybrid, never classical alone.",
    detectors: [
      {
        // Passkey and Web Bot Auth verification are exempt: the authenticator or the bot's operator owns the key. The probe in ring.ts tests the
        // runtime for a passkey algorithm.
        kind: "rg",
        pattern: String.raw`(name:\s*|\b(sign|verify|generateKey|deriveBits|deriveKey)\(\s*|\bimportKey\(\s*["']\w+["']\s*,\s*[^,]+,\s*)["'](ECDSA|ECDH|Ed25519|X25519|Ed448|X448|RSASSA-PKCS1-v1_5|RSA-PSS|RSA-OAEP)["']`,
        ignoreCase: true,
        paths: ["src/"],
        exclude: [
          "src/auth/passkey/**",
          "src/auth/keys/ring.ts",
          "src/security/web-bot-auth/**",
          "src/testing/**",
          "*.test.*",
          "*.fixture.*",
          "*.browser.ts",
          "*.md",
          "*.mjs",
        ],
        level: "warn",
        triage: "Verifying a signature under a key a third party owns is not a key forge owns; a key forge generates or holds is the violation.",
        examples: {
          hits: [
            [
              "src/crypto/keyring/sign.ts",
              '  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);',
            ],
            ["src/security/webhook.ts", '  return crypto.subtle.sign("Ed25519", key, body);'],
            ["src/crypto/keyring/sign.ts", '  const key = await crypto.subtle.importKey("pkcs8", der, "Ed25519", false, ["sign"]);'],
            [
              "src/crypto/keyring/sign.ts",
              '  const pair = await crypto.subtle.generateKey({ name: "ecdsa", namedCurve: "P-256" }, false, ["sign"]);',
            ],
          ],
          passes: [
            ["src/auth/passkey/signature.ts", '  return crypto.subtle.importKey("raw", key.point, { name: "Ed25519" }, false, ["verify"]);'],
            [
              "src/crypto/primitives/hmac.ts",
              '  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);',
            ],
          ],
        },
      },
    ],
  },
  {
    id: "forge-crypto-no-js-post-quantum",
    statement:
      "Worker code shall reach a post-quantum primitive only through the runtime's `crypto.subtle`, never through a JavaScript implementation.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`["'](@noble/post-quantum|crystals-kyber|crystals-dilithium|mlkem|dilithium-crystals)(/[^"']*)?["']`,
        paths: ["src/", "package.json"],
        exclude: ["*.md"],
        level: "fail",
        examples: {
          hits: [
            ["src/auth/passkey/signature.ts", 'import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";'],
            ["package.json", '    "@noble/post-quantum": "^0.5.0",'],
          ],
          passes: [
            ["src/auth/passkey/signature.ts", '  return crypto.subtle.importKey("raw-public", key, { name: "ML-DSA-65" }, false, ["verify"]);'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-crypto-jws-accepts-ml-dsa",
    statement: "A JWT or JWS verifier forge adds shall accept an ML-DSA signature.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`JW[ST]|Jw[st]|\bjw[st][A-Z]`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.md", "*.node.mjs"],
        level: "warn",
        triage:
          "A hit that verifies a JWT or JWS is legitimate only where its accepted algorithms include an `ML-DSA-*` one; a hit that names the format without verifying it, such as a redaction key, passes.",
        examples: {
          hits: [
            ["src/auth/tokens/jws.ts", "export async function verifyJws(token: string, key: CryptoKey): Promise<boolean> {"],
            ["src/auth/tokens/jwt.ts", 'const ACCEPTED: readonly string[] = ["ES256"]; // JWT algorithms'],
          ],
          passes: [
            ["src/logging/redact.ts", '  "jwt",'],
            [
              "src/auth/passkey/signature.ts",
              '      { kty: "RSA", n: base64urlEncode(key.modulus), e: base64urlEncode(key.exponent), alg: "RS256", ext: false },',
            ],
          ],
        },
      },
    ],
  },
  {
    id: "forge-auth-web-no-central-import",
    statement: "`auth/web` shall import neither `auth/issuer` nor `auth/relying`.",
    detectors: [{ kind: "step", label: "validate-namespace-graph" }],
  },
  {
    id: "forge-auth-pkce-s256-only",
    statement: "The auth host's `/authorize` shall refuse any `code_challenge_method` but `S256`.",
    detectors: [{ kind: "test", path: "src/auth/issuer/front/authorize.test.ts" }],
  },
  {
    id: "forge-auth-redirect-uri-exact",
    statement: "The auth host shall redirect only to a `redirect_uri` equal, character for character, to one the client registered.",
    detectors: [{ kind: "test", path: "src/auth/issuer/front/authorize.test.ts" }],
  },
  {
    id: "forge-auth-callback-state-iss-first",
    statement: "A central-mode app's callback shall match the `state` and the `iss` before it redeems the code.",
    detectors: [{ kind: "test", path: "src/auth/relying/signin.test.ts" }],
  },
  {
    id: "forge-auth-signin-unframed",
    statement: "Every page forge's security headers cover, each sign-in page included, shall forbid framing with `frame-ancestors 'none'`.",
    detectors: [{ kind: "test", path: "src/security/headers.test.ts" }],
  },
  {
    id: "forge-auth-open-client-default-role",
    statement: "An `open` client shall hold a `default_role` that passes the checks a granted role does.",
    detectors: [
      { kind: "test", path: "src/auth/issuer/admin/schemas.test.ts" },
      { kind: "test", path: "src/auth/issuer/admin/clients.test.ts" },
    ],
  },
  {
    id: "forge-auth-back-channel-binding-only",
    statement: "The back channel's entrypoint shall declare no `fetch` handler, so it answers only over the service binding.",
    detectors: [{ kind: "test", path: "src/auth/issuer/binding/entrypoint.test.ts" }],
  },
  {
    id: "forge-auth-revoke-false-not-signout",
    statement:
      "An app whose parent-scope `revoke` answers `revoked: false` shall not count the visitor signed out everywhere, and shall send the browser on to the auth host's `/signout`.",
    detectors: [{ kind: "test", path: "src/auth/relying/signout.test.ts" }],
  },
  {
    id: "forge-auth-relying-cache-ceiling",
    statement: "A central-mode app's `cacheMs` shall not exceed 30 seconds.",
    detectors: [
      { kind: "test", path: "src/auth/relying/services.test.ts" },
      { kind: "test", path: "src/auth/relying/kit.test.ts" },
    ],
  },
  {
    id: "forge-auth-relying-outage-503",
    statement: "A central-mode app whose auth host cannot answer shall respond `503`, never resolving the visitor as signed out.",
    detectors: [
      { kind: "test", path: "src/auth/relying/services.test.ts" },
      { kind: "test", path: "src/auth/relying/kit.test.ts" },
    ],
  },
  {
    id: "forge-auth-tombstone-purge-keeps-newest",
    statement: "The tombstone purge shall never delete the newest tombstone, however old it is.",
    detectors: [{ kind: "test", path: "src/auth/stores/ephemera.test.ts" }],
  },
  {
    id: "forge-auth-deletion-gap-reported",
    statement:
      "A deletion sync whose cursor the feed no longer continues, after a purge or a restore, shall fail at `gap` without moving the cursor.",
    detectors: [{ kind: "test", path: "src/auth/relying/deletions.test.ts" }],
  },
  {
    id: "forge-auth-no-oidc-provider",
    statement: "Central mode shall issue no ID token and publish neither a JWKS nor an OpenID discovery document.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bid_token\b|\bidToken\b|\bjwks(?:_uri)?\b|openid-configuration`,
        paths: ["src/auth/"],
        exclude: ["*.test.*", "*.md"],
        level: "fail",
        examples: {
          hits: [
            ["src/auth/issuer/binding/endpoints.ts", "  return ok({ id_token: signed, access_token: token });"],
            ["src/auth/issuer/front/routes.ts", '  "/.well-known/openid-configuration": discovery,'],
            ["src/auth/issuer/front/routes.ts", "  jwks_uri: `${origin}/jwks`,"],
          ],
          passes: [
            [
              "src/auth/web/guards.ts",
              '      return createJsonResponse({ error: "invalid_token" }, 401, { "WWW-Authenticate": \'Bearer error="invalid_token"\' });',
            ],
            ["src/auth/clients/authorize.ts", "  // A nonce is dropped, since no ID token exists to carry it."],
          ],
        },
      },
    ],
  },
  {
    id: "forge-safe-url-otpauth-only",
    statement:
      "The JSX renderer shall pass a scheme `sanitizeUrl` refuses only as an `OtpauthTotpUri` that `parseOtpauthTotpUri` built, and only on an `<a href>`.",
    detectors: [{ kind: "test", path: "src/render/jsx/render-to-string.test.ts" }],
  },
  {
    id: "forge-otpauth-server-built",
    statement:
      "Code shall hand `parseOtpauthTotpUri` only a URI the server built from the factor's own enrollment secret, never one a request supplied.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bparseOtpauthTotpUri\(`,
        paths: ["src/"],
        exclude: ["*.test.*", "*.md", "src/html/otpauth.ts", "src/auth/web/views/totp-enroll.tsx"],
        level: "fail",
        examples: {
          hits: [["src/auth/web/actions.ts", '  const href = parseOtpauthTotpUri(form.get("uri") ?? "");']],
          passes: [
            ["src/auth/web/views/totp-enroll.tsx", "  const appHref = parseOtpauthTotpUri(uri);"],
            ["src/html/mod.ts", 'export { parseOtpauthTotpUri } from "./otpauth";'],
          ],
        },
      },
    ],
  },
  {
    id: "forge-db-reset-current-dump",
    statement:
      "`forge db reset` shall empty a database holding rows only when a dump of it, newer than `RESET_DUMP_MAX_AGE_MS`, holds the bytes its sidecar recorded, matches each table's live row count and records no `oversized` hazard.",
    detectors: [{ kind: "test", path: "src/tooling/db/backup/reset.test.ts" }],
  },
  {
    id: "forge-db-rehearse-dump-at-target",
    statement: "`forge db migrate --rehearse` shall refuse a dump taken at another migration than the one its target is at.",
    detectors: [{ kind: "test", path: "src/tooling/db/migrate/rehearse.test.ts" }],
  },
  {
    id: "forge-chain-hand-written-order",
    statement: "A middleware chain wired by hand with `app.use` shall register its middleware in the order `applyMiddlewareChain` encodes.",
    detectors: [{ kind: "runtime" }],
  },
]);
