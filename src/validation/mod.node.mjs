// Generated from src/validation/mod.ts by `bun run gen:bundles` — do not edit.

// src/validation/validation.ts
import * as v from "valibot";

// src/validation/form-digits.ts
var NON_DIGITS = /\D/g;
function createFormDigits() {
  return v.pipe(
    v.string(),
    v.transform((value) => value.replace(NON_DIGITS, ""))
  );
}

// src/validation/form-text.ts
var CRLF = /\r\n/g;
function createFormText() {
  return v.pipe(v.string(), v.trim());
}
function createFormMultilineText() {
  return v.pipe(
    v.string(),
    v.transform((value) => value.replace(CRLF, "\n")),
    v.trim()
  );
}

// src/validation/safe-check.ts
var vouchedMessages = /* @__PURE__ */ new WeakMap();
function createVouchedCheck(requirement, message) {
  const messages = vouchedMessages.get(requirement) ?? /* @__PURE__ */ new Set();
  messages.add(message);
  vouchedMessages.set(requirement, messages);
  return v.check(requirement, message);
}

// src/validation/format-issues.ts
var UNNAMED_FIELD = "the submitted form";
var PATH_DEPTH_MAX = 3;
var PATH_SEGMENT_MAX = 40;
function describeValidationField(path) {
  const bounded = path.slice(0, PATH_DEPTH_MAX).map((segment) => segment.slice(0, PATH_SEGMENT_MAX));
  return bounded.length === 0 ? UNNAMED_FIELD : bounded.join(".");
}
function issuePathSegments(issue) {
  return (issue.path ?? []).map((item) => item.key).filter((key) => typeof key === "string" || typeof key === "number").map(String);
}
function describeValidationIssue(issue) {
  return describeValidationField(issuePathSegments(issue));
}
export {
  createFormDigits,
  createFormMultilineText,
  createFormText,
  createVouchedCheck,
  describeValidationIssue,
  v
};
