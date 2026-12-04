import type { RetrievalQuestion } from "@y-core/forge/warden";

/** The retrieval questions `warden:bench` holds this repository's search to, each answered by a canon section. */
export const QUESTIONS: readonly RetrievalQuestion[] = [
  { question: "a controller must not import another controller", expect: ["canon:APP_ARCHITECTURE.md#2b"], kind: "apps" },
  { question: "never read a raw binding for a configured value", expect: ["canon:APP_ARCHITECTURE.md#3a"], kind: "apps" },
  { question: "views are pure and never call a service", expect: ["canon:APP_ARCHITECTURE.md#2d"], kind: "apps" },
  { question: "handler calls fetch directly instead of a service", expect: ["canon:APP_ARCHITECTURE.md#2c"], kind: "apps" },
  { question: "review output format for a finding", expect: ["canon:CODE_REVIEW.md#1b"], kind: "apps" },
  { question: "isolate global state factory", expect: ["canon:CODE_RULES.md#1a"], kind: "apps" },
  { question: "comment budget", expect: ["canon:CODE_RULES.md#5a"], kind: "apps" },
  { question: "validate untrusted input at the boundary", expect: ["canon:CODE_RULES.md#3a"], kind: "apps" },
  { question: "search the governing corpus before inferring a rule", expect: ["canon:AGENT_GUIDE.md#1"], kind: "apps" },
  { question: "move a task to review with a resolution", expect: ["canon:AGENT_WORKFLOW.md#4b"], kind: "apps" },
  { question: "write for the reader plain language", expect: ["canon:PLAIN_LANGUAGE.md#2"], kind: "apps" },
  { question: "no PII in logs", expect: ["canon:BOUNDARIES.md#4a"], kind: "apps" },
  { question: "fail closed on missing critical context", expect: ["canon:BOUNDARIES.md#5a"], kind: "apps" },
  { question: "tsconfig extends the forge base", expect: ["canon:CONFIG_BASELINE.md#1"], kind: "apps" },
  { question: "oxlint base and its overrides", expect: ["canon:CONFIG_BASELINE.md#2a"], kind: "apps" },
  { question: "startup invariants config throws", expect: ["canon:ERROR_HANDLING.md#5d"], kind: "apps" },
  { question: "leverage the library first before writing code", expect: ["canon:FORGE_CONSUMPTION.md#1a"], kind: "apps" },
  { question: "security surface never worked around locally", expect: ["canon:FORGE_CONSUMPTION.md#3d"], kind: "apps" },
  { question: "exact match never substring matching on markup", expect: ["canon:TESTING.md#3a"], kind: "apps" },
  { question: "waitUntil post-response work", expect: ["canon:WORKERS_PLATFORM.md#2a"], kind: "apps" },
  { question: "rate limit binding absent fails closed", expect: ["canon:WORKERS_PLATFORM.md#3b"], kind: "apps" },
];
