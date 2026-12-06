import { describe, expect, it } from "bun:test";

import { logKeySegments, normalizeLogKey } from "./log-key";
import { applyLogRedaction, DEFAULT_LOG_REDACTION } from "./redact";

describe("normalizeLogKey", () => {
  const cases: [string, string][] = [
    ["email", "email"],
    ["userEmail", "useremail"],
    ["user_email", "useremail"],
    ["USER-EMAIL", "useremail"],
    ["Set-Cookie", "setcookie"],
  ];

  for (const [input, expected] of cases) {
    it(`reduces ${input} to ${expected}`, () => {
      expect(normalizeLogKey(input)).toBe(expected);
    });
  }
});

describe("logKeySegments", () => {
  const cases: { input: string; expected: string[]; why: string }[] = [
    { input: "clientDataJSON", expected: ["client", "data", "json"], why: "a camelCase hump before a trailing acronym" },
    { input: "XMLHttpURL", expected: ["xml", "http", "url", "xmlh"], why: "an acronym run ending where a capitalized word starts, and read whole" },
    { input: "SSNs", expected: ["ss", "ns", "ssn"], why: "a plural acronym, read whole" },
    { input: "clientIPv4", expected: ["client", "i", "pv", "4", "ip"], why: "a versioned acronym, read whole" },
    { input: "apiKey", expected: ["api", "key"], why: "a camelCase hump" },
    { input: "x-api-key", expected: ["x", "api", "key"], why: "hyphens" },
    { input: "user_email", expected: ["user", "email"], why: "an underscore" },
    { input: "_csrf", expected: ["csrf"], why: "a leading separator, leaving no empty segment" },
    { input: "sha256Sig", expected: ["sha", "256", "sig"], why: "letter-to-digit and digit-to-letter boundaries" },
    { input: "client.ip", expected: ["client", "ip"], why: "a dot" },
    { input: "überIp", expected: ["über", "ip"], why: "a non-ASCII lowercase letter before a hump" },
    { input: "monkey", expected: ["monkey"], why: "no boundary, leaving one segment" },
    { input: "", expected: [], why: "an empty key" },
    { input: "-_.", expected: [], why: "a separator-only key" },
  ];

  for (const { input, expected, why } of cases) {
    it(`splits \`${input}\` at ${why}`, () => {
      expect(logKeySegments(input)).toStrictEqual(expected);
    });
  }
});

describe("logKeySegments — linear in key length", () => {
  for (const [shape, key] of [
    ["a run of 64000 capitals", "A".repeat(64000)],
    ["21000 acronym runs before a lowercase letter", "ABc".repeat(21000)],
  ] as const) {
    it(`segments and redacts ${shape} in under 50 ms`, () => {
      const started = performance.now();
      logKeySegments(key);
      applyLogRedaction({ [key]: "v" }, DEFAULT_LOG_REDACTION);
      expect(performance.now() - started).toBeLessThan(50);
    });
  }
});
