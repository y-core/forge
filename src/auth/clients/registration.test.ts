import { describe, expect, it } from "bun:test";

import { err, ok } from "../../result/result";
import { v } from "../../validation/validation";
import {
  CLIENT_NAME_MAX,
  CLIENT_ROLES_MAX,
  CLIENT_URI_MAX,
  CLIENT_URIS_MAX,
  checkClientAccess,
  checkClientName,
  checkClientRegistration,
  checkClientRoles,
  checkClientUris,
  createClientNameSchema,
  createClientRolesSchema,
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

describe("checkClientAccess()", () => {
  it.each([
    ["invite", undefined],
    ["open", "member"],
  ])("admits policy %s with default role %j", (policy, defaultRole) => {
    expect(checkClientAccess({ policy, defaultRole })).toEqual(ok());
  });

  it.each([
    ["an unknown policy", "public", undefined, "unknown-policy"],
    ["a default role beside invite", "invite", "member", "role-without-open"],
    ["open without a default role", "open", undefined, "open-without-role"],
    ["a malformed default role", "open", "Admin", "malformed-role"],
  ])("refuses %s", (_name, policy, defaultRole, reason) => {
    expect(checkClientAccess({ policy, defaultRole })).toEqual(err(reason));
  });

  it("holds the default role to the roles a client lists, and to none while it lists none", () => {
    const open = { policy: "open", defaultRole: "member" };
    expect([checkClientAccess(open, ["member"]), checkClientAccess(open, ["admin"]), checkClientAccess(open, [])]).toEqual([
      ok(),
      err("unlisted-role"),
      ok(),
    ]);
  });
});

describe("checkClientRoles()", () => {
  const roles = (count: number) => Array.from({ length: count }, (_, index) => `role-${index}`);

  it("admits an empty list and exactly the most roles", () => {
    expect([checkClientRoles([]), checkClientRoles(roles(CLIENT_ROLES_MAX))]).toEqual([ok(), ok()]);
  });

  it.each([
    ["one role past the limit", roles(CLIENT_ROLES_MAX + 1), { reason: "too-many", role: null }],
    ["a malformed role", ["member", "Admin"], { reason: "malformed", role: "Admin" }],
    ["a role named twice", ["member", "admin", "member"], { reason: "repeated", role: "member" }],
  ])("refuses %s", (_name, listed, refusal) => {
    expect(checkClientRoles(listed)).toEqual(err(refusal));
  });
});

describe("checkClientRegistration()", () => {
  const registration = {
    slug: "notes",
    name: "Notes",
    redirectUris: [`${BASE}auth/callback`],
    postLogoutUris: [BASE],
    policy: "invite",
    defaultRole: undefined,
    id: "0190a5c2-7b1e-7c3d-8e4f-5a6b7c8d9e0f",
    secret: "Ym9va3MtZml4dHVyZS1jbGllbnQtc2VjcmV0LTMyYnk",
  };

  it("admits a valid registration, and one that fixes no id or secret", () => {
    expect([checkClientRegistration(registration), checkClientRegistration({ ...registration, id: undefined, secret: undefined })]).toEqual([
      ok(),
      ok(),
    ]);
  });

  it.each([
    ["a malformed slug", { slug: "Notes" }, { field: "slug" }],
    ["an empty name", { name: " " }, { field: "name", reason: "empty" }],
    ["a name past the limit", { name: "n".repeat(CLIENT_NAME_MAX + 1) }, { field: "name", reason: "too-long" }],
    ["no redirect URI", { redirectUris: [] }, { field: "redirectUris", reason: "missing", uri: null }],
    [
      "an http post-logout URI",
      { postLogoutUris: ["http://notes.example.test/"] },
      { field: "postLogoutUris", reason: "not-https", uri: "http://notes.example.test/" },
    ],
    ["a malformed role", { roles: ["Admin"] }, { field: "roles", reason: "malformed", role: "Admin" }],
    [
      "a default role its list leaves out",
      { roles: ["admin"], policy: "open", defaultRole: "member" },
      { field: "access", reason: "unlisted-role" },
    ],
    ["an unknown policy", { policy: "public" }, { field: "access", reason: "unknown-policy" }],
    ["open without a default role", { policy: "open" }, { field: "access", reason: "open-without-role" }],
    ["an id that is not a UUID", { id: "notes" }, { field: "id" }],
    ["a secret of 31 bytes", { secret: "A".repeat(42) }, { field: "secret" }],
    ["a padded secret", { secret: "Ym9va3MtZml4dHVyZS1jbGllbnQtc2VjcmV0LTMyYnk=" }, { field: "secret" }],
  ])("refuses %s, naming the field and why", (_name, override, refusal) => {
    expect(checkClientRegistration({ ...registration, ...override })).toEqual(err(refusal));
  });

  it("answers the first field refused, in registration order", () => {
    expect(checkClientRegistration({ ...registration, slug: "", name: "", id: "notes", secret: "" })).toEqual(err({ field: "slug" }));
  });

  it("allows an empty post-logout list but not an empty redirect list", () => {
    expect([
      checkClientRegistration({ ...registration, postLogoutUris: [] }),
      checkClientRegistration({ ...registration, redirectUris: [], postLogoutUris: [] }),
    ]).toEqual([ok(), err({ field: "redirectUris", reason: "missing", uri: null })]);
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
      v.is(createClientRolesSchema(), ["member"]),
      v.is(createClientRolesSchema(), ["Admin"]),
    ];
    expect(verdicts).toEqual([true, false, true, false, true, false, false, true, true, false]);
  });
});
