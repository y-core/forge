import { describe, expect, it } from "bun:test";
import process from "node:process";
import { createInterface } from "node:readline/promises";

import { cutSqlStatements } from "./backup/split";
import { cfEnvelope, cfRefusal, createFakeDbIo, minimalWranglerConfig, onStdin, REMOTE_AUTH, REMOTE_ENV } from "./db.fixture";
import type { DbIo, Home } from "./types";

describe("createFakeDbIo()", () => {
  it("reads back what it wrote and reports a missing path as absent", () => {
    const io = createFakeDbIo({ "/m/0001_init.sql": "CREATE TABLE t (a);" });
    expect(io.readText("/m/0001_init.sql")).toBe("CREATE TABLE t (a);");
    expect([io.exists("/m/0001_init.sql"), io.exists("/m"), io.exists("/absent")]).toEqual([true, true, false]);
    expect(() => io.readText("/absent")).toThrow("ENOENT: /absent");
  });

  it("lists one level of names, from files and from created directories alike", () => {
    const io = createFakeDbIo({ "/m/0002_b.sql": "B", "/m/0001_a.sql": "A", "/m/nested/0003_c.sql": "C" });
    io.mkdir("/m/empty");
    expect(io.readDir("/m")).toEqual(["0001_a.sql", "0002_b.sql", "empty", "nested"]);
    expect(io.readDir("/m/empty")).toEqual([]);
    expect(() => io.readDir("/absent")).toThrow("ENOENT: /absent");
  });

  it("removes a path and everything under it", () => {
    const io = createFakeDbIo({ "/a/b/one.sql": "1", "/a/keep.sql": "2" });
    io.mkdir("/a/b/c");
    io.remove("/a/b");
    expect([io.exists("/a/b"), io.exists("/a/b/c"), io.exists("/a/keep.sql")]).toEqual([false, false, true]);
  });

  it("dates a file it holds and nothing else", () => {
    const io = createFakeDbIo({ "/a.sql": "x" }, { now: new Date("2026-09-11T10:00:00Z") });
    expect(io.mtime("/a.sql")).toBe(1_789_120_800_000);
    expect(io.mtime("/absent")).toBeNull();
  });

  it("splits through splitD1 exactly as the real port cuts, recording no in-process call", async () => {
    const io = createFakeDbIo();
    const sql = "INSERT INTO t (a) VALUES ('x;y');\n\nDROP VIEW v;";
    const home: Home = {
      label: "local",
      database: "app-db",
      binding: "DB",
      dir: "/app",
      configPath: "/app/wrangler.jsonc",
      persistTo: "/app/.wrangler/state",
      place: "local",
      env: null,
      databaseId: null,
      auth: null,
      synthesized: false,
    };
    const split = await io.splitD1(home, sql);
    expect(split).toEqual(cutSqlStatements(sql));
    expect(split).toEqual(["INSERT INTO t (a) VALUES ('x;y')", "DROP VIEW v"]);
    expect(io.d1Calls).toEqual([]);
  });

  it("streams a file out in small chunks and back whole, refusing a file it does not hold", async () => {
    const io = createFakeDbIo({ "/a.sql": "x".repeat(10_000) });
    const sizes: number[] = [];
    for await (const chunk of io.readStream("/a.sql")) sizes.push((chunk as Uint8Array).byteLength);
    expect(sizes).toEqual([4096, 4096, 1808]);
    await io.writeStream("/b.sql", io.readStream("/a.sql"));
    expect(io.files.get("/b.sql")).toBe("x".repeat(10_000));
    expect(() => io.readStream("/absent.sql")).toThrow("ENOENT: /absent.sql");
  });

  it("collects log lines and defaults the clock and the environment", () => {
    const io = createFakeDbIo();
    io.log("copying 0001_init.sql");
    expect(io.logs).toEqual(["copying 0001_init.sql"]);
    expect(io.now().toISOString()).toBe("2026-09-11T10:00:00.000Z");
    expect(io.env).toEqual(REMOTE_ENV);
  });

  it("records each sleep and advances its clock by as much, without waiting", async () => {
    const io = createFakeDbIo({}, { now: new Date("2026-09-11T10:00:00Z") });
    await io.sleep(1_000);
    await io.sleep(500);
    expect([io.slept, io.now().toISOString()]).toEqual([[1_000, 500], "2026-09-11T10:00:01.500Z"]);
  });
});

describe("createFakeDbIo() — the Cloudflare REST API", () => {
  const DB_ID = "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";
  const QUERY = `https://api.cloudflare.com/client/v4/accounts/acct/d1/database/${DB_ID}/query`;
  const REMOTE: Home = {
    label: "remote",
    database: "app-db",
    binding: "DB",
    dir: "/app",
    configPath: "/app/wrangler.jsonc",
    persistTo: null,
    place: "remote",
    env: null,
    databaseId: DB_ID,
    auth: REMOTE_AUTH,
    synthesized: false,
  };
  const post = (body: unknown): RequestInit => ({ method: "POST", headers: { Authorization: "Bearer tok" }, body: JSON.stringify(body) });

  it("answers from the first matching rest rule and records the request", async () => {
    const io = createFakeDbIo();
    io.restRules.push({ match: (url) => url.endsWith("/a"), reply: () => cfEnvelope({ n: 1 }) });
    const response = await io.fetch("https://api.cloudflare.com/a", post({ x: 1 }));
    expect(await response.json()).toEqual({ success: true, errors: [], messages: [], result: { n: 1 } });
    expect(io.restCalls).toEqual([
      { url: "https://api.cloudflare.com/a", method: "POST", headers: { authorization: "Bearer tok" }, body: '{"x":1}' },
    ]);
  });

  it("records a bare GET with no headers and no body", async () => {
    const io = createFakeDbIo();
    await io.fetch("https://d1-exports.example.com/dump.sql");
    expect(io.restCalls).toEqual([{ url: "https://d1-exports.example.com/dump.sql", method: "GET", headers: {}, body: null }]);
  });

  it("fails an unmatched request with a 7003 naming its method and path", async () => {
    const response = await createFakeDbIo().fetch("https://api.cloudflare.com/client/v4/x?y=1");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      success: false,
      errors: [{ code: 7003, message: "fake cloudflare: no rule matches GET /client/v4/x" }],
      messages: [],
      result: null,
    });
  });

  it("answers each statement of a /query batch through the d1 rules, by the home its database id names", async () => {
    const io = createFakeDbIo({}, { homes: [REMOTE] });
    io.d1Rules.push({ match: (statement, home) => home.database === "app-db" && statement === "SELECT 1", reply: [{ n: 1 }] });
    const response = await io.fetch(QUERY, post({ batch: [{ sql: "SELECT 1" }, { sql: "SELECT 2;" }] }));
    expect((await response.json()).result).toEqual([
      { results: [{ n: 1 }], success: true, meta: {} },
      { results: [], success: true, meta: {} },
    ]);
    expect(io.d1Calls).toEqual([]);
  });

  it("answers a single /query body statement by statement", async () => {
    const io = createFakeDbIo({}, { homes: [REMOTE] });
    io.d1Rules.push({ match: () => true, reply: (statement) => [{ statement }] });
    const response = await io.fetch(QUERY, post({ sql: "SELECT 1;\nSELECT 'a;b';" }));
    expect((await response.json()).result.map((r: { results: unknown[] }) => r.results)).toEqual([
      [{ statement: "SELECT 1" }],
      [{ statement: "SELECT 'a;b'" }],
    ]);
  });

  it("refuses a /query for a database id no home has", async () => {
    const response = await createFakeDbIo().fetch(QUERY, post({ sql: "SELECT 1" }));
    expect((await response.json()).errors).toEqual([{ code: 7003, message: `fake cloudflare: no home has the D1 id ${DB_ID}` }]);
  });

  it("turns a d1 rule that throws into a 7500 carrying its message", async () => {
    const io = createFakeDbIo({}, { homes: [REMOTE] });
    io.d1Rules.push({
      match: () => true,
      reply: () => {
        throw new Error("no such table: t: SQLITE_ERROR");
      },
    });
    const response = await io.fetch(QUERY, post({ batch: [{ sql: "SELECT * FROM t" }] }));
    expect(response.status).toBe(400);
    expect((await response.json()).errors).toEqual([{ code: 7500, message: "no such table: t: SQLITE_ERROR" }]);
  });

  it("builds a failure envelope at the status asked for", async () => {
    const response = cfRefusal(10000, "Authentication error", 403);
    expect([response.status, await response.json()]).toEqual([
      403,
      { success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null },
    ]);
  });

  it("names the installed wrangler 4.151.2, and carries the test credentials alone", () => {
    expect(createFakeDbIo().wranglerVersion()).toBe("4.151.2");
    expect(createFakeDbIo().env).toEqual(REMOTE_ENV);
  });
});

describe("minimalWranglerConfig()", () => {
  it("writes one database under the root, with the id a remote target accepts", () => {
    expect(minimalWranglerConfig("/tmp/root")).toEqual({
      path: "/tmp/root/wrangler.jsonc",
      text: `{
  "name": "app",
  "compatibility_date": "2026-01-01",
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "app-db",
      "database_id": "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
      "migrations_dir": "config/db/migrations"
    }
  ]
}
`,
    });
  });

  it("replaces a key an override names and appends one it does not", () => {
    const { text } = minimalWranglerConfig("/tmp/root", { name: "other", env: { staging: {} } });
    expect(JSON.parse(text)).toEqual({
      name: "other",
      compatibility_date: "2026-01-01",
      d1_databases: [
        { binding: "DB", database_name: "app-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a", migrations_dir: "config/db/migrations" },
      ],
      env: { staging: {} },
    });
  });
});

describe("onStdin()", () => {
  const readLine = async (terminal: NonNullable<DbIo["terminal"]>) => {
    const rl = createInterface(terminal);
    try {
      return await rl.question("");
    } finally {
      rl.close();
    }
  };

  for (const tty of [true, false]) {
    it(`hands the body a terminal ${tty ? "that is" : "that is not"} a TTY, holding the answer, and returns what was written to it`, async () => {
      const io = createFakeDbIo();
      const { prompted, value } = await onStdin(io, tty, "y", async () => {
        const terminal = io.terminal;
        if (terminal === undefined) throw new Error("no terminal injected");
        terminal.output.write("Continue? [y/N] ");
        return [terminal.input.isTTY, await readLine(terminal)];
      });

      expect([value, prompted]).toEqual([[tty, "y"], "Continue? [y/N] "]);
    });
  }

  it("leaves process.stdin and process.stdout alone and removes the terminal after the body, a body that throws included", async () => {
    const io = createFakeDbIo();
    const [stdin, stdout] = [process.stdin, process.stdout];

    await expect(onStdin(io, true, "", () => Promise.reject(new Error("body failed")))).rejects.toThrow("body failed");

    expect([process.stdin === stdin, process.stdout === stdout, io.terminal]).toEqual([true, true, undefined]);
  });
});
