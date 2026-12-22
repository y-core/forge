import { describe, expect, it } from "bun:test";

import { v } from "../../validation/validation";
import { createMailChannelsConfigSchema } from "./config";
import { MAILCHANNELS_API_URL } from "./mailchannels";

describe("createMailChannelsConfigSchema", () => {
  const schema = createMailChannelsConfigSchema();

  it("defaults the API URL", () => {
    const parsed = v.parse(schema, { apiKey: "k", from: "s@example.com" });
    expect(parsed).toEqual({ apiKey: "k", from: "s@example.com", apiUrl: MAILCHANNELS_API_URL });
  });

  it("counts an empty value as missing", () => {
    expect(v.safeParse(schema, { apiKey: "", from: "s@example.com" }).success).toBe(false);
    expect(v.safeParse(schema, { apiKey: "k", from: "" }).success).toBe(false);
  });

  it("refuses a sender that is not an email address", () => {
    expect(v.safeParse(schema, { apiKey: "k", from: "nobody" }).success).toBe(false);
  });

  it("takes an https:// API URL and refuses an http:// one, which would send the key in clear", () => {
    const base = { apiKey: "k", from: "s@example.com" };
    expect(v.safeParse(schema, { ...base, apiUrl: "https://mail.example.test/send" }).success).toBe(true);
    expect(v.safeParse(schema, { ...base, apiUrl: "http://mail.example.test/send" }).success).toBe(false);
  });

  it("validates the key through a schema the caller passes", () => {
    const strict = createMailChannelsConfigSchema({ apiKey: v.pipe(v.string(), v.minLength(10)) });
    expect(v.safeParse(strict, { apiKey: "short", from: "s@example.com" }).success).toBe(false);
  });
});
