import { describe, expect, it } from "bun:test";

import { createFakeDbIo } from "./db.fixture";
import type { FakeDbIo } from "./db.fixture";
import { applyRecordedSql } from "./recorded";
import type { DbConfig, DbRunContext, Home } from "./types";

const HOME: Home = {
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

function context(io: FakeDbIo): DbRunContext {
  return { config: { root: "/app" } as DbConfig, home: HOME, io, host: {}, json: false, yes: true, style: {} as never, print: () => {} };
}

function loaded(io: FakeDbIo): (string | null)[] {
  return io.d1Calls.map((call) => call.source);
}

describe("applyRecordedSql()", () => {
  it("stages the body, a newline and the record together, then loads that one file", async () => {
    const io = createFakeDbIo();
    await applyRecordedSql(context(io), HOME, {
      label: "migrate",
      name: "0001_init",
      sql: "CREATE TABLE users (id INTEGER);",
      record: "INSERT INTO _forge_migrations (name) VALUES ('0001_init');",
      remove: false,
    });
    expect(loaded(io)).toEqual(["/app/.forge/scratch/migrate/0001_init.sql"]);
    expect(io.files.get("/app/.forge/scratch/migrate/0001_init.sql")).toBe(
      "CREATE TABLE users (id INTEGER);\nINSERT INTO _forge_migrations (name) VALUES ('0001_init');",
    );
  });

  it("terminates an unterminated last statement on a line of its own, past a trailing line comment", async () => {
    const io = createFakeDbIo();
    await applyRecordedSql(context(io), HOME, {
      label: "seed",
      name: "users",
      sql: "INSERT OR IGNORE INTO users (id) VALUES (1) -- the first user\n",
      record: "INSERT INTO _forge_seeds (name) VALUES ('users');",
      remove: false,
    });
    expect(io.files.get("/app/.forge/scratch/seed/users.sql")).toBe(
      "INSERT OR IGNORE INTO users (id) VALUES (1) -- the first user\n;\nINSERT INTO _forge_seeds (name) VALUES ('users');",
    );
  });

  it("adds no terminator after a last statement that has one, a comment trailing it", async () => {
    const io = createFakeDbIo();
    await applyRecordedSql(context(io), HOME, {
      label: "seed",
      name: "users",
      sql: "INSERT OR IGNORE INTO users (id) VALUES (1); -- the first user\n",
      record: "INSERT INTO _forge_seeds (name) VALUES ('users');",
      remove: false,
    });
    expect(io.files.get("/app/.forge/scratch/seed/users.sql")).toBe(
      "INSERT OR IGNORE INTO users (id) VALUES (1); -- the first user\nINSERT INTO _forge_seeds (name) VALUES ('users');",
    );
  });

  for (const tail of ["/* note", "/* note *", "/*/", "-- a\n/* b */ /* c"]) {
    it(`refuses a unit that ends in the unclosed comment ${JSON.stringify(tail)}, which would swallow its record, staging and running nothing`, async () => {
      const io = createFakeDbIo();
      const unit = {
        label: "seed",
        name: "bump",
        sql: `UPDATE o SET n = n + 1 WHERE id = 1; ${tail}`,
        record: "INSERT INTO h VALUES (1);",
        remove: false,
      };
      await expect(applyRecordedSql(context(io), HOME, unit)).rejects.toThrow(
        "bump ends inside a block comment that is never closed, which would hide the row that records it — close the comment with `*/`; bump was not run",
      );
      expect([[...io.files.keys()], io.d1Calls]).toEqual([[], []]);
    });
  }

  it("runs a unit whose text only looks like an open comment", async () => {
    const io = createFakeDbIo();
    const unit = { label: "seed", name: "ok", sql: "SELECT '/* a'; -- /* b", record: "INSERT INTO h VALUES (1);", remove: false };
    await applyRecordedSql(context(io), HOME, unit);
    expect(loaded(io)).toHaveLength(1);
  });

  it("stages the body alone when the caller records nothing, with no trailing newline of its own", async () => {
    const io = createFakeDbIo();
    await applyRecordedSql(context(io), HOME, {
      label: "restore-verify",
      name: "0002_posts",
      sql: "CREATE TABLE posts (id INTEGER);",
      record: null,
      remove: false,
    });
    expect(io.files.get("/app/.forge/scratch/restore-verify/0002_posts.sql")).toBe("CREATE TABLE posts (id INTEGER);");
  });

  it("keeps the staged file when remove is false, so a failed load can be read afterwards", async () => {
    const io = createFakeDbIo();
    await applyRecordedSql(context(io), HOME, { label: "migrate", name: "0001_init", sql: "SELECT 1;", record: null, remove: false });
    expect(io.files.has("/app/.forge/scratch/migrate/0001_init.sql")).toBe(true);
  });

  it("removes the staged file after a successful load when remove is true", async () => {
    const io = createFakeDbIo();
    await applyRecordedSql(context(io), HOME, {
      label: "seed/data",
      name: "users",
      sql: "INSERT INTO users VALUES (1);",
      record: null,
      remove: true,
    });
    expect(loaded(io)).toEqual(["/app/.forge/scratch/seed/data/users.sql"]);
    expect(io.files.has("/app/.forge/scratch/seed/data/users.sql")).toBe(false);
  });

  it("removes the staged file when the load throws, so expanded environment text does not outlive it", async () => {
    const io = createFakeDbIo();
    io.d1Rules.push({
      match: () => true,
      reply: () => {
        throw new Error('near "OOPS": syntax error');
      },
    });
    await expect(
      applyRecordedSql(context(io), HOME, { label: "seed/data", name: "users", sql: "OOPS", record: null, remove: true }),
    ).rejects.toThrow("loading /app/.forge/scratch/seed/data/users.sql against local (app-db) failed");
    expect(io.files.has("/app/.forge/scratch/seed/data/users.sql")).toBe(false);
  });

  it("leaves the staged file behind when the load throws and remove is false", async () => {
    const io = createFakeDbIo();
    io.d1Rules.push({
      match: () => true,
      reply: () => {
        throw new Error("boom");
      },
    });
    await expect(
      applyRecordedSql(context(io), HOME, { label: "migrate", name: "0001_init", sql: "OOPS", record: null, remove: false }),
    ).rejects.toThrow("loading /app/.forge/scratch/migrate/0001_init.sql");
    expect(io.files.get("/app/.forge/scratch/migrate/0001_init.sql")).toBe("OOPS");
  });
});
