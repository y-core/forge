import { describe, expect, it } from "bun:test";

import { v } from "../../../validation/validation";
import { CLIENT_SLUG_MAX } from "../../clients/registration";
import {
  AUTH_ISSUER_FIELD_REFUSALS,
  createAuthIssuerClientSchema,
  createAuthIssuerGrantSchema,
  createAuthIssuerMemberSchema,
  createAuthIssuerRevokeSchema,
  createAuthIssuerStatusSchema,
  createAuthIssuerUrisSchema,
} from "./schemas";

const CLIENT = { name: "Tasks", slug: "tasks", redirect_uris: "https://tasks.example.test/cb", post_logout_uris: "" };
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
    ).toEqual({ name: "Tasks", slug: "tasks", redirect_uris: ["https://a.example.test/cb", "https://b.example.test/cb"], post_logout_uris: [] });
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

  it.each([
    ["a status outside the closed choice", createAuthIssuerStatusSchema(), { status: "deleted" }, "status"],
    ["an empty address", createAuthIssuerMemberSchema(), { email: " ", role: "member" }, "email"],
    ["an uppercase role", createAuthIssuerMemberSchema(), { email: "a@example.com", role: "Admin" }, "role"],
    ["a role past 32 characters", createAuthIssuerGrantSchema(), { client_id: CLIENT_ID, role: `r${"x".repeat(32)}` }, "role"],
    ["a client id that is no UUID", createAuthIssuerRevokeSchema(), { client_id: "notes" }, "client_id"],
  ])("refuse %s, naming the field", (_name, schema, input, field) => {
    expect(issueOf(schema, input)).toBe(field);
  });
});
