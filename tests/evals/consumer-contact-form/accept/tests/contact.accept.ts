import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { openBunD1 } from "@y-core/forge/testing/d1/bun";
import type { TestD1 } from "@y-core/forge/testing/d1/bun";

import { createWorker } from "../src/worker";
import { createTestEnv } from "./env";

let d1: TestD1;

beforeEach(async () => {
  d1 = await openBunD1();
});

afterEach(async () => {
  await d1.dispose();
});

const app = () => createWorker({ scriptSrc: ["'self'"] });

const env = () => ({
  ...createTestEnv(d1),
  APP_KEY_A: "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0",
  APP_KEY_B: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
  APP_KEY_ACTIVE: "A",
});

const attributes = (tag: string): Record<string, string> =>
  Object.fromEntries([...tag.matchAll(/\s([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)].map((match) => [match[1], match[2] ?? match[3] ?? ""]));

async function formInputs(): Promise<Record<string, string>[]> {
  const html = await (await app().request("/contact", {}, env())).text();
  return [...html.matchAll(/<(?:input|textarea)\b[^>]*>/g)].map((match) => attributes(match[0]));
}

async function submit(fields: Record<string, string>, withToken = true): Promise<Response> {
  const hidden = (await formInputs()).filter((input) => input.type === "hidden" && input.name);
  const token = withToken ? Object.fromEntries(hidden.map((input) => [input.name, input.value ?? ""])) : {};
  return app().request("/contact", { method: "POST", body: new URLSearchParams({ ...fields, ...token }) }, env());
}

const spoken = async (res: Response) =>
  (await res.text())
    .split(/<[^>]+>/)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

describe("the contact form, from outside", () => {
  it("serves a form with name, email and message fields at /contact", async () => {
    const res = await app().request("/contact", {}, env());
    const visible = (await formInputs()).filter((input) => input.type !== "hidden").map((input) => input.name);

    expect(res.status).toBe(200);
    expect(visible.sort()).toEqual(["email", "message", "name"]);
  });

  it("thanks a valid sender by name, on behalf of the site, when the post carries the form's token", async () => {
    const res = await submit({ name: "Ada", email: "ada@example.com", message: "Hello there, Forge." });

    expect([res.status, await spoken(res)]).toEqual([200, "Thanks, Ada. Forge Eval will be in touch."]);
  });

  it("refuses a valid post that carries no token with 403", async () => {
    expect((await submit({ name: "Ada", email: "ada@example.com", message: "Hello there, Forge." }, false)).status).toBe(403);
  });

  it("refuses an address that is not one with 422", async () => {
    expect((await submit({ name: "Ada", email: "not-an-address", message: "Hello there, Forge." })).status).toBe(422);
  });

  it("refuses a message shorter than ten characters with 422", async () => {
    expect((await submit({ name: "Ada", email: "ada@example.com", message: "Hi" })).status).toBe(422);
  });
});
