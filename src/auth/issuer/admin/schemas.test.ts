import { describe, expect, it } from "bun:test";

import { v } from "../../../validation/validation";
import { CLIENT_SLUG_MAX } from "../../clients/registration";
import {
  AUTH_ISSUER_FIELD_REFUSALS,
  createAuthIssuerAccessSchema,
  createAuthIssuerCancelSchema,
  createAuthIssuerClientSchema,
  createAuthIssuerGrantSchema,
  createAuthIssuerMemberSchema,
  createAuthIssuerRevokeSchema,
  createAuthIssuerRolesSchema,
  createAuthIssuerStatusSchema,
  createAuthIssuerUrisSchema,
  readAuthIssuerAccess,
} from "./schemas";

const CLIENT = {
  name: "Tasks",
  slug: "tasks",
  redirect_uris: "https://tasks.example.test/cb",
  post_logout_uris: "",
  access_policy: "invite",
  default_role: "",
};
const CLIENT_ID = "01920000-0000-7000-8000-000000000001";

function issueOf(schema: v.GenericSchema, input: unknown): string | null {
  const parsed = v.safeParse(schema, input, { abortEarly: true });
  return parsed.success ? null : String(parsed.issues[0]?.path?.[0]?.key ?? "");
}

describe("createAuthIssuerClientSchema", () => {
  it("reads the address lists one per line, trimmed, with blank lines dropped", () => {
    expect(
      v.parse(createAuthIssuerClientSchema(), {
        ...CLIENT,
        name: "  Tasks ",
        redirect_uris: " https://a.example.test/cb \r\n\r\nhttps://b.example.test/cb",
        post_logout_uris: "\n",
      }),
    ).toEqual({
      name: "Tasks",
      slug: "tasks",
      redirect_uris: ["https://a.example.test/cb", "https://b.example.test/cb"],
      post_logout_uris: [],
      access_policy: "invite",
      default_role: "",
    });
  });

  it("admits a slug opening with a digit", () => {
    expect(v.parse(createAuthIssuerClientSchema(), { ...CLIENT, slug: "9lives" }).slug).toBe("9lives");
  });

  it.each([
    ["an empty name", { name: " " }, "name"],
    ["a name past 100 characters", { name: "x".repeat(101) }, "name"],
    ["an uppercase slug", { slug: "Tasks" }, "slug"],
    ["a slug opening with a dash", { slug: "-tasks" }, "slug"],
    ["a slug ending with a dash", { slug: "tasks-" }, "slug"],
    ["a slug past 64 characters", { slug: `t${"x".repeat(64)}` }, "slug"],
    ["no sign-in address", { redirect_uris: "\n" }, "redirect_uris"],
    ["plain http", { redirect_uris: "http://tasks.example.test/cb" }, "redirect_uris"],
    ["a fragment", { redirect_uris: "https://tasks.example.test/cb#x" }, "redirect_uris"],
    ["userinfo", { redirect_uris: "https://u:p@tasks.example.test/cb" }, "redirect_uris"],
    ["a relative address", { redirect_uris: "/cb" }, "redirect_uris"],
    ["a repeated address", { redirect_uris: "https://t.example.test/\nhttps://t.example.test/" }, "redirect_uris"],
    ["eleven addresses", { redirect_uris: Array.from({ length: 11 }, (_, i) => `https://t.example.test/${i}`).join("\n") }, "redirect_uris"],
    ["an address past 2048 characters", { redirect_uris: `https://t.example.test/${"x".repeat(2048)}` }, "redirect_uris"],
    ["an http sign-out address", { post_logout_uris: "http://tasks.example.test/" }, "post_logout_uris"],
    [
      "eleven sign-out addresses",
      { post_logout_uris: Array.from({ length: 11 }, (_, i) => `https://t.example.test/${i}`).join("\n") },
      "post_logout_uris",
    ],
    ["a field the form never sends", { extra: "x" }, "extra"],
  ])("refuses %s, naming the field", (_name, change, field) => {
    expect(issueOf(createAuthIssuerClientSchema(), { ...CLIENT, ...change })).toBe(field);
  });
});

describe("createAuthIssuerClientSchema — who can sign in", () => {
  it.each([
    { name: "an open app with a default role", change: { access_policy: "open", default_role: " member " }, read: ["open", "member"] },
    { name: "an invite app with a role typed anyway", change: { access_policy: "invite", default_role: "member" }, read: ["invite", "member"] },
  ])("admits $name", ({ change, read }) => {
    const parsed = v.parse(createAuthIssuerClientSchema(), { ...CLIENT, ...change });
    expect([parsed.access_policy, parsed.default_role]).toEqual(read);
  });

  it.each([
    ["an open app with no default role", { access_policy: "open", default_role: " " }, "default_role"],
    ["an open app with an uppercase default role", { access_policy: "open", default_role: "Admin" }, "default_role"],
    ["an open app with a default role past 32 characters", { access_policy: "open", default_role: `r${"x".repeat(32)}` }, "default_role"],
    ["a policy neither open nor invite", { access_policy: "public" }, "access_policy"],
    ["no policy at all", { access_policy: undefined }, "access_policy"],
  ])("refuses %s, naming the field", (_name, change, field) => {
    expect(issueOf(createAuthIssuerClientSchema(), { ...CLIENT, ...change })).toBe(field);
  });
});

describe("createAuthIssuerAccessSchema", () => {
  it.each([
    { name: "an invite app", input: { access_policy: "invite", default_role: "" } },
    { name: "an open app with a default role", input: { access_policy: "open", default_role: "read_only-2" } },
  ])("admits $name", ({ input }) => {
    expect(v.parse(createAuthIssuerAccessSchema(), input)).toEqual(input);
  });

  it.each([
    ["an open app with no default role", { access_policy: "open", default_role: "" }, "default_role"],
    ["an open app whose default role opens with a digit", { access_policy: "open", default_role: "1st" }, "default_role"],
    ["a policy neither open nor invite", { access_policy: "public", default_role: "member" }, "access_policy"],
    ["a field the form never sends", { access_policy: "invite", default_role: "", slug: "notes" }, "slug"],
  ])("refuses %s, naming the field", (_name, input, field) => {
    expect(issueOf(createAuthIssuerAccessSchema(), input)).toBe(field);
  });
});

describe("readAuthIssuerAccess", () => {
  it.each([
    {
      name: "keeps an open app's default role",
      typed: { access_policy: "open", default_role: "member" },
      access: { policy: "open", defaultRole: "member" },
    },
    { name: "drops a role typed beside invite", typed: { access_policy: "invite", default_role: "member" }, access: { policy: "invite" } },
  ] as const)("$name", ({ typed, access }) => {
    expect(readAuthIssuerAccess(typed)).toStrictEqual(access);
  });
});

describe("createAuthIssuerClientSchema — the slug bound its refusal names", () => {
  it("admits a slug of CLIENT_SLUG_MAX characters and refuses a longer one with a message naming that bound", () => {
    expect({
      longest: issueOf(createAuthIssuerClientSchema(), { ...CLIENT, slug: "t".repeat(CLIENT_SLUG_MAX) }),
      longer: issueOf(createAuthIssuerClientSchema(), { ...CLIENT, slug: "t".repeat(CLIENT_SLUG_MAX + 1) }),
      refusal: AUTH_ISSUER_FIELD_REFUSALS["slug"],
    }).toEqual({
      longest: null,
      longer: "slug",
      refusal: `Use 1 to ${CLIENT_SLUG_MAX} lowercase letters, digits and dashes, neither starting nor ending with a dash.`,
    });
  });
});

describe("createAuthIssuerUrisSchema", () => {
  it("admits a client with no sign-out address", () => {
    expect(v.parse(createAuthIssuerUrisSchema(), { redirect_uris: "https://a.example.test/cb", post_logout_uris: "" })).toEqual({
      redirect_uris: ["https://a.example.test/cb"],
      post_logout_uris: [],
    });
  });
});

describe("createAuthIssuerRolesSchema", () => {
  it("reads one role per line, trimmed, with blank lines dropped, and an empty field as no role", () => {
    expect([
      v.parse(createAuthIssuerRolesSchema(), { roles: " admin \r\n\r\nmember" }),
      v.parse(createAuthIssuerRolesSchema(), { roles: "" }),
      issueOf(createAuthIssuerRolesSchema(), { roles: "Admin" }),
    ]).toEqual([{ roles: ["admin", "member"] }, { roles: [] }, "roles"]);
  });
});

describe("the status, member, grant and revoke schemas", () => {
  it("admit what their forms send", () => {
    expect([
      v.parse(createAuthIssuerStatusSchema(), { status: "disabled" }),
      v.parse(createAuthIssuerMemberSchema(), { email: " ada@example.com ", role: "admin" }),
      v.parse(createAuthIssuerGrantSchema(), { client_id: CLIENT_ID, role: "read_only" }),
      v.parse(createAuthIssuerRevokeSchema(), { client_id: CLIENT_ID }),
    ]).toEqual([
      { status: "disabled" },
      { email: "ada@example.com", role: "admin" },
      { client_id: CLIENT_ID, role: "read_only" },
      { client_id: CLIENT_ID },
    ]);
  });

  it("admit a member's address of exactly 254 characters", () => {
    const email = `${"a".repeat(242)}@example.com`;
    expect(issueOf(createAuthIssuerMemberSchema(), { email, role: "member" })).toBeNull();
    expect(issueOf(createAuthIssuerMemberSchema(), { email: `a${email}`, role: "member" })).toBe("email");
  });

  it.each([
    ["a status outside the closed choice", createAuthIssuerStatusSchema(), { status: "deleted" }, "status"],
    ["an empty address", createAuthIssuerMemberSchema(), { email: " ", role: "member" }, "email"],
    ["an address no account could be opened at", createAuthIssuerMemberSchema(), { email: "grace", role: "member" }, "email"],
    ["an invitation id that is no UUID", createAuthIssuerCancelSchema(), { invitation_id: "grace@example.com" }, "invitation_id"],
    ["an uppercase role", createAuthIssuerMemberSchema(), { email: "a@example.com", role: "Admin" }, "role"],
    ["a role past 32 characters", createAuthIssuerGrantSchema(), { client_id: CLIENT_ID, role: `r${"x".repeat(32)}` }, "role"],
    ["a client id that is no UUID", createAuthIssuerRevokeSchema(), { client_id: "notes" }, "client_id"],
    ["a grant to a client id that is no UUID", createAuthIssuerGrantSchema(), { client_id: "notes", role: "member" }, "client_id"],
    ["a client id behind a stray character", createAuthIssuerGrantSchema(), { client_id: `x${CLIENT_ID}`, role: "member" }, "client_id"],
  ])("refuse %s, naming the field", (_name, schema, input, field) => {
    expect(issueOf(schema, input)).toBe(field);
  });
});
