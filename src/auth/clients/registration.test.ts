import { describe, expect, it } from "bun:test";

import { err, ok } from "../../result/result";
import { v } from "../../validation/validation";
import {
  CLIENT_NAME_MAX,
  CLIENT_URI_MAX,
  CLIENT_URIS_MAX,
  checkClientName,
  checkClientUris,
  createClientNameSchema,
  createClientSlugSchema,
  createClientUrisSchema,
  isClientAccessPolicy,
  isClientRole,
  isClientSlug,
} from "./registration";

const BASE = "https://notes.example.test/";

function uriOfLength(length: number): string {
  return BASE + "x".repeat(length - BASE.length);
}

function uris(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${BASE}${index}`);
}

describe("isClientSlug()", () => {
  it.each(["a", "9", "notes", "9lives", "task-forge", "a".repeat(64)])("admits %s", (slug) => {
    expect(isClientSlug(slug)).toBe(true);
  });

  it.each(["", "Notes", "-notes", "notes-", "my notes", "notes_app", "a".repeat(65)])("refuses %j", (slug) => {
    expect(isClientSlug(slug)).toBe(false);
  });
});

describe("isClientRole()", () => {
  it.each(["member", "a", "a".repeat(32), "read_only-2"])("admits %s", (role) => {
    expect(isClientRole(role)).toBe(true);
  });

  it.each(["", "Admin", "1st", "-x", "_x", "a".repeat(33), "a b", "member\n"])("refuses %j", (role) => {
    expect(isClientRole(role)).toBe(false);
  });
});

describe("isClientAccessPolicy()", () => {
  it.each(["open", "invite"])("admits %s", (policy) => {
    expect(isClientAccessPolicy(policy)).toBe(true);
  });

  it.each(["", "Open", "INVITE", "public", " open", "closed"])("refuses %j", (policy) => {
    expect(isClientAccessPolicy(policy)).toBe(false);
  });
});

describe("checkClientName()", () => {
  it("admits one character and exactly the limit", () => {
    expect([checkClientName("N"), checkClientName("n".repeat(CLIENT_NAME_MAX))]).toEqual([ok(), ok()]);
  });

  it("refuses a blank name as empty and one past the limit as too long", () => {
    expect([checkClientName(""), checkClientName("  "), checkClientName("n".repeat(CLIENT_NAME_MAX + 1))]).toEqual([
      err("empty"),
      err("empty"),
      err("too-long"),
    ]);
  });
});

describe("checkClientUris()", () => {
  it("admits the most URIs and the longest URI the limits allow, and an empty list that is not required", () => {
    expect([
      checkClientUris(uris(CLIENT_URIS_MAX), true),
      checkClientUris([uriOfLength(CLIENT_URI_MAX)], true),
      checkClientUris([], false),
    ]).toEqual([ok(), ok(), ok()]);
  });

  it.each([
    ["an empty required list", [], { reason: "missing", uri: null }],
    ["one URI past the count", uris(CLIENT_URIS_MAX + 1), { reason: "too-many", uri: null }],
    ["a URI past the length", [uriOfLength(CLIENT_URI_MAX + 1)], { reason: "too-long", uri: uriOfLength(CLIENT_URI_MAX + 1) }],
    ["plain http", ["http://notes.example.test/cb"], { reason: "not-https", uri: "http://notes.example.test/cb" }],
    ["a fragment", [`${BASE}cb#x`], { reason: "malformed", uri: `${BASE}cb#x` }],
    ["a repeat", [BASE, BASE], { reason: "repeated", uri: BASE }],
  ])("refuses %s, naming the reason and the URI", (_name, list, refusal) => {
    expect(checkClientUris(list, true)).toEqual(err(refusal));
  });
});

describe("the registration schemas", () => {
  it("give the check functions' verdicts", () => {
    const verdicts = [
      v.is(createClientSlugSchema(), "9lives"),
      v.is(createClientSlugSchema(), "notes-"),
      v.is(createClientNameSchema(), "Notes"),
      v.is(createClientNameSchema(), "n".repeat(CLIENT_NAME_MAX + 1)),
      v.is(createClientUrisSchema(true), uris(CLIENT_URIS_MAX)),
      v.is(createClientUrisSchema(true), uris(CLIENT_URIS_MAX + 1)),
      v.is(createClientUrisSchema(true), []),
      v.is(createClientUrisSchema(false), []),
    ];
    expect(verdicts).toEqual([true, false, true, false, true, false, false, true]);
  });
});
