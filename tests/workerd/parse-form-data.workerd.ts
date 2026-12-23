// Bun's `Request` parses bodies workerd may not, so a suite driven through `app.request` cannot see a
// divergence between the two; these run the same chain inside workerd, where a deployed app reads forms.
import { expect, harnessTest } from "./harness.fixture";

const test = harnessTest({ config: new URL("../fixtures/workers-form/wrangler.jsonc", import.meta.url).pathname });
const VALID = { name: "Jane", email: "jane@example.com", message: "Hello." };

function token(origin: string, path: string): Promise<string> {
  return fetch(`${origin}${path}`).then((res) => res.text());
}

function refusedFields(body: string): string[] {
  return [...body.matchAll(/<li>([^<]*)<\/li>/g)].map(([, field]) => field ?? "");
}

function urlencoded(fields: Record<string, string>, csrf: string): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "X-CSRF-Token": csrf },
    body: new URLSearchParams(fields).toString(),
  };
}

function multipart(fields: Record<string, string>, csrf: string): RequestInit {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return { method: "POST", headers: { "X-CSRF-Token": csrf }, body: form };
}

const ENCODINGS = [
  ["application/x-www-form-urlencoded", urlencoded],
  ["multipart/form-data", multipart],
] as const;

for (const [encoding, build] of ENCODINGS) {
  test.describe(`a form POST under workerd, ${encoding}`, () => {
    const post = async (origin: string, fields: Record<string, string>): Promise<Response> =>
      fetch(`${origin}/api/contact`, build(fields, await token(origin, "/api/contact")));

    test("accepts a valid submission and renders the success fragment", async ({ served }) => {
      const res = await post(served.origin, VALID);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("<p>Thanks, Jane.</p>");
    });

    test("escapes the submitted name in the success fragment", async ({ served }) => {
      const res = await post(served.origin, { ...VALID, name: "<b>Jane</b>" });
      expect(await res.text()).toBe("<p>Thanks, &lt;b&gt;Jane&lt;/b&gt;.</p>");
    });

    test("names the field that failed, not the first the schema declares", async ({ served }) => {
      const res = await post(served.origin, { ...VALID, email: "not-an-email" });
      expect(res.status).toBe(422);
      expect(refusedFields(await res.text())).toEqual(["email"]);
    });

    test("names the first declared field when the body carries none of them", async ({ served }) => {
      const res = await post(served.origin, { unrelated: "x" });
      expect(res.status).toBe(422);
      expect(refusedFields(await res.text())).toEqual(["name"]);
    });

    test("refuses with 413 a body whose stated length is over the cap", async ({ served }) => {
      const res = await post(served.origin, { ...VALID, message: "x".repeat(8192) });
      expect(res.status).toBe(413);
    });
  });
}

const MAX_BYTES = 4096;
const part = (name: string, value: string) => `--B\r\ncontent-disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
const CHUNKED = [
  ["application/x-www-form-urlencoded", "name=Jane&email=jane%40example.com&message=", ""],
  [
    "multipart/form-data; boundary=B",
    `${part("name", "Jane")}${part("email", "jane@example.com")}--B\r\ncontent-disposition: form-data; name="message"\r\n\r\n`,
    "\r\n--B--\r\n",
  ],
] as const;

for (const [contentType, head, tail] of CHUNKED) {
  test(`counts a chunked body, which states no length, up to the cap and refuses one byte more: ${contentType}`, async ({ served }) => {
    const csrf = await token(served.origin, "/api/contact");
    const statuses: number[] = [];
    for (const size of [MAX_BYTES, MAX_BYTES + 1]) {
      const chunks = [head, "x".repeat(size - head.length - tail.length), tail];
      const body = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) if (chunk !== "") controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        },
      });
      const init = { method: "POST", headers: { "content-type": contentType, "X-CSRF-Token": csrf }, body, duplex: "half" } as RequestInit;
      statuses.push((await fetch(`${served.origin}/api/contact`, init)).status);
    }
    expect(statuses).toEqual([200, 413]);
  });
}

test("reads the CSRF token from the body field, where the guard parses the body before the pipeline does", async ({ served }) => {
  const res = await fetch(`${served.origin}/api/contact`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...VALID, _csrf: await token(served.origin, "/api/contact") }).toString(),
  });
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("<p>Thanks, Jane.</p>");
});

// A tripped bot guard answers as a validation refusal naming the first declared field, so from the
// outside it is indistinguishable from a lost body; the log line `pipeline.test.ts` asserts tells them apart.
test.describe("a tripped bot guard under workerd", () => {
  test("refuses every submission alike, naming the first declared field", async ({ served }) => {
    for (const fields of [VALID, { ...VALID, email: "not-an-email" }, { unrelated: "x" }]) {
      const res = await fetch(`${served.origin}/api/guarded`, urlencoded(fields, await token(served.origin, "/api/guarded")));
      expect(res.status).toBe(422);
      expect(refusedFields(await res.text())).toEqual(["name"]);
    }
  });
});
