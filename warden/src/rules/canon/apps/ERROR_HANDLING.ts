import { defineRules } from "../../define";

const RESPONSE_BUILDER = String.raw`\bnew Response\(|\bResponse\.(?:json|redirect|error)\(|\b(?:create(?:Html|Fragment|Json|Pdf|Redirect)|problem|rebuild)Response\(`;

export const rules = defineRules([
  {
    id: "apps-error-handling-result-literal",
    statement: "Code shall build a Result with `ok()` or `err()`, not as an object literal.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\{\s*ok:\s*(?:true|false)\b`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage:
          "A type annotation spelling the shape, or an expected value a spec compares against, is fine; a Result built by hand in source is the defect.",
      },
    ],
  },
  {
    id: "apps-error-handling-one-failure-field",
    statement: "A `Result`'s failure branch shall carry exactly one failure field, `error`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bok:\s*false\b[^{}]*(?:\b(?:errors|reason|message)\??\s*:|[,;]\s*(?:errors|reason|message)\s*[,}])`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage:
          "A shape that is no Result, such as a third-party API's reply that happens to carry `ok: false`, is fine; a Result with a second failure field beside `error` is the defect.",
        examples: {
          hits: [
            ["src/services/mail.ts", "return { ok: false, reason };"],
            ["src/services/mail.ts", 'return { ok: false, reason: "timeout" };'],
            ["src/model/send.ts", "type SendFailure = { ok: false; errors: readonly string[] };"],
          ],
          passes: [
            ["src/services/mail.ts", "return { ok: false, error: message };"],
            ["src/model/send.ts", "type SendFailure = { ok: false; error: Error };"],
            ["src/services/mail.ts", 'return { ok: false, error: { message: "timeout" } };'],
          ],
        },
      },
    ],
  },
  {
    id: "apps-error-handling-no-cast-after-check",
    statement: "Code shall not cast a `Result`'s `data` or `error` after its `ok` check.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.(?:data|error)\s+as\s+(?!const\b)\w`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        pcre: true,
        level: "warn",
        triage:
          "A `data` or `error` that belongs to no Result, such as a `MessageEvent`'s, is fine; a cast on a Result's branch after its guard is the defect.",
        examples: {
          hits: [["src/controllers/contact.ts", "const contact = parsed.data as Contact;"]],
          passes: [
            ["src/controllers/contact.ts", "const contact = parsed.data;"],
            ["src/model/flags.ts", "const flags = parsed.data as const;"],
          ],
        },
      },
    ],
  },
  {
    id: "apps-error-handling-no-stack-to-client",
    statement: "A response shall not carry a stack trace, in production or behind a header.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\.stack\b`,
        paths: ["src/"],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*"],
        level: "warn",
        triage: "A stack handed to a logger is fine; one that reaches a response body, a rendered view or a header is the defect.",
        examples: {
          hits: [["src/app/handlers.ts", "return createHtmlResponse(renderError(error.stack), 500);"]],
          passes: [["src/app/handlers.ts", 'return createHtmlResponse(renderError("Something went wrong."), 500);']],
        },
      },
    ],
  },
  {
    id: "apps-error-handling-service-returns-result",
    statement: "A service shall return a `Result`, not a `Response`, a rendered fragment or a status code.",
    detectors: [
      {
        kind: "rg",
        pattern: RESPONSE_BUILDER,
        paths: ["src/services/"],
        level: "warn",
        triage:
          "A service whose contract is to hand back an upstream body, such as a cache wrapper returning the stored `Response`, is fine; one that builds the response the user sees is the defect.",
        examples: {
          hits: [["src/services/mail.ts", 'if (!sent.ok) return createFragmentResponse(renderError("Try again later."), 503);']],
          passes: [["src/services/mail.ts", "if (!sent.ok) return err(sent.error);"]],
        },
      },
    ],
  },
  {
    id: "apps-error-handling-status-on-builder",
    statement: "A failed request's status shall be set on the response builder, not inside the renderer.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`${RESPONSE_BUILDER}|\bstatus:\s*[1-5]\d\d\b`,
        paths: ["src/views/"],
        level: "warn",
        triage:
          "A status a view prints as text, such as an error page's heading, is fine; a view that builds the `Response` or sets its status is the defect.",
        examples: {
          hits: [
            ["src/views/error.tsx", "return createHtmlResponse(<ErrorPage message={message} />, 404);"],
            ["src/views/error.tsx", "return { body: markup, status: 422 };"],
          ],
          passes: [["src/views/error.tsx", "return <ErrorPage message={message} />;"]],
        },
      },
    ],
  },
  {
    id: "apps-error-handling-infrastructure-503",
    statement: "A controller shall answer a caught infrastructure failure with `503`, not `500`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`(?:status:\s*|,\s*)500\b`,
        paths: ["src/controllers/"],
        level: "warn",
        triage:
          "A `500` that is no status, such as a length limit or a price, is fine; a caught service failure answered with `500` is the defect.",
        examples: {
          hits: [["src/controllers/contact.ts", 'return createFragmentResponse(renderError("Please try again later."), 500);']],
          passes: [["src/controllers/contact.ts", 'return createFragmentResponse(renderError("Please try again later."), 503);']],
        },
      },
    ],
  },
]);
