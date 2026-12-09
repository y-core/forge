import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { INVENTORY_SELECT } from "../../../storage/db/schema";
import { execute } from "../../cli/execute";
import { createDbCommands } from "../commands";
import {
  bufferedIO,
  cfEnvelope,
  cfRefusal,
  createFakeDbIo,
  minimalWranglerConfig,
  onStdin,
  schemaModelRows,
  REMOTE_AUTH,
  REMOTE_ENV,
} from "../db.fixture";
import type { FakeDbIo, FakeRestCall } from "../db.fixture";
import { sha256 } from "../digest";
import { RECORDED_CHECKSUM_SELECT } from "../migrate/checksum";
import { schemaFingerprint } from "../migrate/fingerprint";
import { schemaModelSelects } from "../schema/introspect";
import type { Home, SeedRecord } from "../types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const USERS = "INSERT OR IGNORE INTO users (email) VALUES ('${ADMIN:-admin@example.com}');";
const POSTS = "INSERT OR IGNORE INTO posts (title) VALUES ('hello');";

function appRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-seed-"));
  roots.push(root);
  const config = minimalWranglerConfig(root);
  writeFileSync(config.path, config.text, "utf-8");
  return root;
}

const REMOTE_HOME: Home = {
  label: "remote",
  database: "app-db",
  binding: "DB",
  dir: "",
  configPath: "",
  persistTo: null,
  place: "remote",
  env: null,
  databaseId: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
  auth: REMOTE_AUTH,
  synthesized: false,
};

const remoteLoads = new WeakMap<FakeDbIo, Map<FakeRestCall, string>>();

const sentSql = (call: FakeRestCall) => JSON.parse(call.body ?? "{}") as { sql?: string; batch?: { sql: string }[] };

function seedIo(root: string, history: SeedRecord[], files: Record<string, string> = { "001_users.sql": USERS, "002_posts.sql": POSTS }): FakeDbIo {
  const seeded: Record<string, string> = {};
  for (const [name, sql] of Object.entries(files)) seeded[join(root, "seeds", name)] = sql;
  const io = createFakeDbIo(seeded, { now: new Date("2026-09-11T10:00:00Z"), homes: [REMOTE_HOME] });
  const rows = history.map((row) => ({ source: row.source, name: row.name, sha256: row.sha256, applied_at: row.appliedAt }));
  io.d1Rules.push({ match: (statement) => statement.includes("pragma_table_info"), reply: [{ name: "source" }, { name: "name" }] });
  io.d1Rules.push({ match: () => true, reply: rows });
  const loads = new Map<FakeRestCall, string>();
  remoteLoads.set(io, loads);
  const answer = io.fetch;
  io.fetch = async (input, init) => {
    const response = answer(input, init);
    const call = io.restCalls.at(-1);
    const sql = call === undefined ? undefined : sentSql(call).sql;
    const file = [...io.files].find(([path, text]) => path.includes("/.forge/scratch/") && text === sql)?.[0];
    if (call !== undefined && file !== undefined) loads.set(call, file);
    return response;
  };
  return io;
}

function record(name: string, hash: string): SeedRecord {
  return { source: "seeds", name, sha256: hash, appliedAt: 1 };
}

const SECRET_SEED = "INSERT OR IGNORE INTO users (email) VALUES ('${SECRET}');";

function recordLoads(io: FakeDbIo): (string | undefined)[] {
  const loaded: (string | undefined)[] = [];
  io.d1Rules.unshift({
    match: (_statement, home) => home.persistTo !== null,
    reply: () => {
      const source = io.d1Calls.at(-1)?.source;
      if (source !== null && source !== undefined && loaded.at(-1) !== io.files.get(source)) loaded.push(io.files.get(source));
      return [];
    },
  });
  return loaded;
}

function sent(io: FakeDbIo, flag: "--command" | "--file"): string[] {
  const loads = remoteLoads.get(io) ?? new Map<FakeRestCall, string>();
  const queries = io.restCalls.filter((call) => call.url.endsWith("/query"));
  const remote =
    flag === "--file"
      ? queries.flatMap((call) => loads.get(call) ?? [])
      : queries
          .filter((call) => !loads.has(call))
          .flatMap((call) => sentSql(call).batch?.map((statement) => statement.sql) ?? [sentSql(call).sql ?? ""]);
  const target = io.d1Calls.filter((call) => !call.home.startsWith("scratch:"));
  const local =
    flag === "--file"
      ? target.flatMap((call) => (call.source === null ? [] : [call.source]))
      : target.filter((call) => call.source === null).flatMap((call) => call.statements);
  return [...remote, ...local];
}

const timeTravelCalls = (io: FakeDbIo) => io.restCalls.filter((call) => call.url.includes("/time_travel/bookmark"));

async function run(io: FakeDbIo, argv: string[]): Promise<ReturnType<typeof bufferedIO>> {
  const cli = bufferedIO();
  try {
    await execute(createDbCommands({ io, host: { seeds: ["seeds"] } }), argv, cli);
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("exit ")) throw err;
  }
  return cli;
}

describe("db seed apply", () => {
  it("loads each pending seed from a scratch file, records it with its raw hash, and leaves no expanded text behind", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    const loaded = recordLoads(io);
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(null);
    expect(sent(io, "--file")).toEqual([
      join(root, ".forge", "scratch", "seed", "seeds", "001_users.sql"),
      join(root, ".forge", "scratch", "seed", "seeds", "002_posts.sql"),
    ]);
    expect(loaded).toEqual([
      `INSERT OR IGNORE INTO users (email) VALUES ('admin@example.com');\nINSERT OR REPLACE INTO _forge_seed_history (source, name, sha256, applied_at) VALUES ('seeds', '001_users', '${sha256(USERS)}', 1789120800000);`,
      `${POSTS}\nINSERT OR REPLACE INTO _forge_seed_history (source, name, sha256, applied_at) VALUES ('seeds', '002_posts', '${sha256(POSTS)}', 1789120800000);`,
    ]);
    expect([...io.files.keys()].filter((path) => path.includes("/.forge/scratch/seed/"))).toEqual([]);
    expect(sent(io, "--command").filter((command) => command.startsWith("INSERT"))).toEqual([]);
    expect(cli.out).toEqual(["applied seeds:001_users", "applied seeds:002_posts", "2 applied, 0 already in"]);
  });

  it("skips a seed already recorded with the same hash", async () => {
    const root = appRoot();
    const io = seedIo(root, [record("001_users", sha256(USERS)), record("002_posts", sha256(POSTS))]);
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(sent(io, "--file")).toEqual([]);
    expect(cli.out).toEqual(["0 applied, 2 already in"]);
  });

  it("refuses a seed whose file changed since it ran, after applying the others, and exits 1", async () => {
    const root = appRoot();
    const io = seedIo(root, [record("001_users", "stale")]);
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(sent(io, "--file")).toEqual([join(root, ".forge", "scratch", "seed", "seeds", "002_posts.sql")]);
    expect(cli.out).toEqual(["changed seeds:001_users — applied before and edited since; re-run it with --rerun --only seeds:001_users"]);
    expect(cli.err.join("\n")).toContain(
      "1 seed(s) changed since they were applied and were not run. Re-run each with --rerun --only <dir>:<name>.",
    );
    expect(cli.code).toBe(1);
  });

  it("re-applies just the changed seed under --rerun --only, leaving the other alone", async () => {
    const root = appRoot();
    const io = seedIo(root, [record("001_users", "stale"), record("002_posts", sha256(POSTS))]);
    const cli = await run(io, ["seed", "apply", "--root", root, "--rerun", "--only", "001_users"]);

    expect(cli.code).toBe(null);
    expect(sent(io, "--file")).toEqual([join(root, ".forge", "scratch", "seed", "seeds", "001_users.sql")]);
    expect(cli.out).toEqual(["applied seeds:001_users", "1 applied, 0 already in"]);
  });

  it("re-applies every selected seed under --rerun without --only", async () => {
    const root = appRoot();
    const io = seedIo(root, [record("001_users", "stale"), record("002_posts", sha256(POSTS))]);
    const cli = await run(io, ["seed", "apply", "--root", root, "--rerun"]);

    expect(cli.code).toBe(null);
    expect(sent(io, "--file")).toEqual([
      join(root, ".forge", "scratch", "seed", "seeds", "001_users.sql"),
      join(root, ".forge", "scratch", "seed", "seeds", "002_posts.sql"),
    ]);
    expect(cli.out).toEqual(["applied seeds:001_users", "applied seeds:002_posts", "2 applied, 0 already in"]);
  });

  it("runs just the named seed, expands the environment into the file it loads, and removes that file after", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    (io as { env: Record<string, string | undefined> }).env = { ADMIN: "ada@example.com" };
    const file = join(root, ".forge", "scratch", "seed", "seeds", "001_users.sql");
    const loaded = recordLoads(io);
    const cli = await run(io, ["seed", "apply", "--root", root, "--only", "001_users"]);

    expect(cli.code).toBe(null);
    expect(sent(io, "--file")).toEqual([file]);
    expect(loaded).toEqual([
      `INSERT OR IGNORE INTO users (email) VALUES ('ada@example.com');\nINSERT OR REPLACE INTO _forge_seed_history (source, name, sha256, applied_at) VALUES ('seeds', '001_users', '${sha256(USERS)}', 1789120800000);`,
    ]);
    expect(io.files.has(file)).toBe(false);
  });

  it("refuses an unset variable with no default before any seed is loaded, naming it", async () => {
    const root = appRoot();
    const io = seedIo(root, [], { "001_posts.sql": POSTS, "002_admin.sql": SECRET_SEED });
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(1);
    expect(cli.err).toEqual(["Error: SECRET is not set and the seed gives it no default — export it, or write ${SECRET:-default} in the file"]);
    expect(sent(io, "--file")).toEqual([]);
  });

  it("refuses an unknown --only, naming the seeds there are", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    const cli = await run(io, ["seed", "apply", "--root", root, "--only", "003_nope"]);

    expect(cli.err.join("\n")).toContain('No seed named "003_nope" — available: seeds:001_users, seeds:002_posts');
    expect(cli.code).toBe(1);
    expect(sent(io, "--file")).toEqual([]);
  });

  it("prints one JSON document and nothing else under --json", async () => {
    const root = appRoot();
    const io = seedIo(root, [record("001_users", sha256(USERS))]);
    const cli = await run(io, ["seed", "apply", "--root", root, "--json"]);

    expect(cli.out.length).toBe(1);
    expect(JSON.parse(cli.out[0] ?? "")).toEqual({
      target: "local",
      database: "app-db",
      applied: ["seeds:002_posts"],
      skipped: ["seeds:001_users"],
      changed: [],
      excluded: [],
    });
  });
});

describe("db seed apply --target remote", () => {
  const REMOTE_USERS = "-- forge:places remote\nINSERT OR IGNORE INTO users (email) VALUES ('ops@example.com');";
  const REMOTE_BARE = "-- forge:places remote\nINSERT INTO users (email) VALUES ('ops@example.com');";
  const withTimeTravel = (io: FakeDbIo): FakeDbIo => {
    io.restRules.unshift({
      match: (url) => url.includes("/time_travel/bookmark"),
      reply: () => cfEnvelope({ bookmark: "00000085-0000024c-00004c6d-8e61117bf38d7ab1" }),
    });
    return io;
  };

  it("refuses without --yes and no terminal, before touching the database", async () => {
    const root = appRoot();
    const io = withTimeTravel(seedIo(root, [], { "001_ops.sql": REMOTE_USERS }));
    const { value: cli } = await onStdin(false, "", () => run(io, ["seed", "apply", "--root", root, "--target", "remote"]));

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(
      "Refusing to seed app-db (remote) without a terminal to confirm at: seeds:001_ops.\nSeeds are ordinary SQL against a deployed database; the undo is `forge db bookmark restore`. Pass --yes to say so deliberately.",
    );
    expect(sent(io, "--file")).toEqual([]);
    expect(timeTravelCalls(io)).toEqual([]);
  });

  it("captures a Time Travel bookmark before the first seed under --yes, and prints the undo", async () => {
    const root = appRoot();
    const io = withTimeTravel(seedIo(root, [], { "001_ops.sql": REMOTE_USERS }));
    const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote", "--yes"]);

    expect(cli.code).toBe(null);
    expect(timeTravelCalls(io).length).toBe(1);
    const loads = remoteLoads.get(io);
    const order = io.restCalls.map((call) => (call.url.includes("/time_travel/") ? "bookmark" : loads?.has(call) === true ? "seed" : "other"));
    expect(order.indexOf("bookmark")).toBeLessThan(order.indexOf("seed"));
    expect(cli.out).toEqual([
      `undo: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`,
      "applied seeds:001_ops",
      "1 applied, 0 already in",
    ]);
  });

  it("lists a seed with no places line as excluded, with the line that includes it", async () => {
    const root = appRoot();
    const io = withTimeTravel(seedIo(root, [], { "001_ops.sql": REMOTE_USERS, "002_dev.sql": POSTS }));
    const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote", "--yes", "--json"]);

    expect(io.logs).toEqual([
      "excluded from remote: seeds:002_dev — add `-- forge:places remote` on line 1 to include it",
      `undo: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`,
    ]);
    expect(sent(io, "--file")).toEqual([join(root, ".forge", "scratch", "seed", "seeds", "001_ops.sql")]);
    expect(JSON.parse(cli.out[0] ?? "")).toEqual({
      target: "remote",
      database: "app-db",
      applied: ["seeds:001_ops"],
      skipped: [],
      changed: [],
      excluded: ["seeds:002_dev"],
      bookmark: {
        bookmark: "00000085-0000024c-00004c6d-8e61117bf38d7ab1",
        restoreCommand: `forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`,
      },
    });
  });

  it("prints the excluded seed in the human report", async () => {
    const root = appRoot();
    const io = withTimeTravel(seedIo(root, [], { "001_ops.sql": REMOTE_USERS, "002_dev.sql": POSTS }));
    const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote", "--yes"]);

    expect(cli.out).toEqual([
      `undo: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`,
      "excluded seeds:002_dev",
      "applied seeds:001_ops",
      "1 applied, 0 already in",
    ]);
  });

  const BARE_FINDING = (root: string) =>
    `1 lint finding(s) in the seeds, so nothing was seeded:\n${join(root, "seeds", "001_bare.sql")}:2 seed-insert-not-idempotent [forge-db-seed-insert-idempotent] — INSERT without OR IGNORE, OR REPLACE or ON CONFLICT is not safe to run twice — a re-run duplicates the row or fails on its key`;

  it("refuses a non-idempotent INSERT on a deployed database, before the bookmark", async () => {
    const root = appRoot();
    const io = withTimeTravel(seedIo(root, [], { "001_bare.sql": REMOTE_BARE }));
    const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote", "--yes"]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(BARE_FINDING(root));
    expect(sent(io, "--file")).toEqual([]);
    expect(timeTravelCalls(io)).toEqual([]);
  });

  for (const flag of ["--force", "--allow-warnings", "--allow-pending", "--allow-drift"]) {
    it(`rejects ${flag} as an unknown flag, seeding nothing`, async () => {
      const root = appRoot();
      const io = withTimeTravel(seedIo(root, [], { "001_bare.sql": REMOTE_BARE }));
      const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote", "--yes", flag]);

      expect(cli.code).toBe(1);
      expect(cli.err[0]?.startsWith(`Error: Unknown flag: ${flag}.`)).toBe(true);
      expect(sent(io, "--file")).toEqual([]);
    });
  }

  it("refuses an unbounded DELETE on a deployed database", async () => {
    const root = appRoot();
    const io = withTimeTravel(seedIo(root, [], { "001_wipe.sql": "-- forge:places remote\nDELETE FROM users;" }));
    const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote", "--yes"]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(
      `1 lint finding(s) in the seeds, so nothing was seeded:\n${join(root, "seeds", "001_wipe.sql")}:2 unbounded-delete [forge-db-delete-bounded] — DELETE with no WHERE empties the table`,
    );
    expect(sent(io, "--file")).toEqual([]);
  });

  it("refuses an unbounded UPDATE the environment expands into, which the seed as written does not show", async () => {
    const root = appRoot();
    const scoped = "-- forge:places remote\nUPDATE users SET active = 1 ${SCOPE:-WHERE id = 1};";
    const io = withTimeTravel(seedIo(root, [], { "001_scope.sql": scoped }));
    (io as { env: Record<string, string | undefined> }).env = { ...REMOTE_ENV, SCOPE: "" };
    const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote", "--yes"]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(
      `1 lint finding(s) in the seeds, so nothing was seeded:\n${join(root, "seeds", "001_scope.sql")}:2 unbounded-update [forge-db-update-bounded] — UPDATE with no WHERE rewrites every row in the table`,
    );
    expect(sent(io, "--file")).toEqual([]);
    expect(timeTravelCalls(io)).toEqual([]);
  });

  it("skips the bookmark under --no-bookmark", async () => {
    const root = appRoot();
    const io = withTimeTravel(seedIo(root, [], { "001_ops.sql": REMOTE_USERS }));
    const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote", "--yes", "--no-bookmark"]);

    expect(cli.code).toBe(null);
    expect(timeTravelCalls(io)).toEqual([]);
    expect(cli.out).toEqual(["applied seeds:001_ops", "1 applied, 0 already in"]);
  });

  it("asks nothing and captures nothing when every seed is already in", async () => {
    const root = appRoot();
    const io = withTimeTravel(seedIo(root, [record("001_ops", sha256(REMOTE_USERS))], { "001_ops.sql": REMOTE_USERS }));
    const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote"]);

    expect(cli.code).toBe(null);
    expect(timeTravelCalls(io)).toEqual([]);
    expect(cli.out).toEqual(["0 applied, 1 already in"]);
  });

  it("names the undo when a seed fails part-way", async () => {
    const root = appRoot();
    const io = withTimeTravel(seedIo(root, [], { "001_ops.sql": REMOTE_USERS }));
    io.restRules.unshift({ match: (_url, init) => String(init?.body ?? "").includes("ops@example.com"), reply: () => cfRefusal(7500, "boom") });
    const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote", "--yes"]);

    expect(cli.code).toBe(1);
    expect(cli.out).toEqual([
      `undo: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`,
      `the database may be part-seeded — undo with: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`,
    ]);
  });

  it("still asks nothing and bookmarks nothing on local", async () => {
    const root = appRoot();
    const io = withTimeTravel(seedIo(root, []));
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(null);
    expect(timeTravelCalls(io)).toEqual([]);
    expect(cli.out).toEqual(["applied seeds:001_users", "applied seeds:002_posts", "2 applied, 0 already in"]);
  });
});

describe("db seed apply with a migration pending", () => {
  const INIT = "CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT;";

  it("refuses to seed an older schema, naming the pending migration and sending the developer to migrate", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    io.files.set(join(root, "config", "db", "migrations", "0001_init.sql"), INIT);
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("pending migration(s)");
    expect(cli.err.join("\n")).toContain("app-db (local) has 1 pending migration(s): 0001_init. Run `forge db migrate` first.");
    expect(sent(io, "--file")).toEqual([]);
  });

  it("refuses an older schema even when every seed is already in", async () => {
    const root = appRoot();
    const io = seedIo(root, [record("001_users", sha256(USERS)), record("002_posts", sha256(POSTS))]);
    io.files.set(join(root, "config", "db", "migrations", "0001_init.sql"), INIT);
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("app-db (local) has 1 pending migration(s): 0001_init. Run `forge db migrate` first.");
  });
});

describe("db seed apply — a seed that changes the schema", () => {
  const INDEX_SEED = "-- forge:places local,remote\nCREATE INDEX users_email ON users (email);";
  const selects: string[] = Object.values(schemaModelSelects());

  function indexOnCopy(io: FakeDbIo): void {
    const inventory: Record<string, unknown>[] = [];
    io.d1Rules.unshift({
      match: (_statement, home) => home.label === "scratch:compose-seed",
      reply: (statement) => {
        if (selects.includes(statement)) return schemaModelRows(statement, { inventory });
        if (statement.includes("CREATE INDEX users_email"))
          inventory.push({ type: "index", name: "users_email", tbl_name: "users", sql: statement });
        return [];
      },
    });
  }

  const onTarget = (io: FakeDbIo) => io.d1Calls.filter((call) => !call.home.startsWith("scratch:"));

  it("refuses a CREATE INDEX seed before any target write, naming it and staging no seed file", async () => {
    const root = appRoot();
    const io = seedIo(root, [], { "001_index.sql": INDEX_SEED, "002_posts.sql": POSTS });
    indexOnCopy(io);
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(
      "seeds:001_index changes the schema of app-db (local), and only a composed migration may — no seed was applied:\n  index users_email: in the schema after it, not in the schema before it",
    );
    expect(sent(io, "--file")).toEqual([]);
    const written = onTarget(io)
      .flatMap((call) => call.statements)
      .filter((statement) => !statement.startsWith("SELECT"));
    expect(written).toEqual([]);
    expect([...io.files.keys()].filter((path) => path.includes("/.forge/scratch/seed/"))).toEqual([]);
  });

  it("refuses a deployed target's schema-changing seed before the confirmation and before any bookmark", async () => {
    const root = appRoot();
    const io = seedIo(root, [], { "001_index.sql": INDEX_SEED });
    io.restRules.unshift({
      match: (url) => url.includes("/time_travel/bookmark"),
      reply: () => cfEnvelope({ bookmark: "00000085-0000024c-00004c6d-8e61117bf38d7ab1" }),
    });
    indexOnCopy(io);
    const { value: cli } = await onStdin(false, "", () => run(io, ["seed", "apply", "--root", root, "--target", "remote"]));

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("seeds:001_index changes the schema of app-db (remote)");
    expect(cli.err.join("\n")).not.toContain("without a terminal to confirm at");
    expect([timeTravelCalls(io), sent(io, "--file")]).toEqual([[], []]);
  });

  it("reads the target's history and inventory once a run", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(null);
    const statements = onTarget(io).flatMap((call) => call.statements);
    expect([INVENTORY_SELECT, RECORDED_CHECKSUM_SELECT].map((select) => statements.filter((statement) => statement === select).length)).toEqual([
      1, 1,
    ]);
  });
});

describe("db seed apply against a schema nothing certified", () => {
  const USERS_SQL = "CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT";
  const CERTIFIED = "f".repeat(64);

  function drifted(io: FakeDbIo): void {
    io.d1Rules.unshift(
      {
        match: (statement) => statement === RECORDED_CHECKSUM_SELECT,
        reply: [{ name: "0001_init", sha256: "a".repeat(64), applied_at: 1, fingerprint: CERTIFIED }],
      },
      { match: (statement) => statement === INVENTORY_SELECT, reply: [{ type: "table", name: "users", tbl_name: "users", sql: USERS_SQL }] },
    );
  }

  it("refuses with nothing written, naming both fingerprints and the restore that resolves it", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    drifted(io);
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(
      `app-db (local) schema fingerprint ${schemaFingerprint([{ type: "table", name: "users", tblName: "users", sql: USERS_SQL }])} is not the ${CERTIFIED} the last apply certified`,
    );
    expect(cli.err.join("\n")).toContain("and run again; nothing passes this check.");
    expect(sent(io, "--file")).toEqual([]);
  });
});

describe("db seed apply linting", () => {
  const BARE = "INSERT INTO tags (name) VALUES ('x');";
  const SAFE = "INSERT OR IGNORE INTO tags (name) VALUES ('y');";

  it("refuses a non-idempotent INSERT on local too, seeding none of the set", async () => {
    const root = appRoot();
    const io = seedIo(root, [], { "001_bare.sql": BARE, "002_safe.sql": SAFE });
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(
      `1 lint finding(s) in the seeds, so nothing was seeded:\n${join(root, "seeds", "001_bare.sql")}:1 seed-insert-not-idempotent [forge-db-seed-insert-idempotent] — INSERT without OR IGNORE, OR REPLACE or ON CONFLICT is not safe to run twice — a re-run duplicates the row or fails on its key`,
    );
    expect(sent(io, "--file")).toEqual([]);
    expect(cli.out).toEqual([]);
  });

  it("says nothing about a seed that is already recorded, since only a pending seed is linted", async () => {
    const root = appRoot();
    const io = seedIo(root, [record("001_bare", sha256(BARE))], { "001_bare.sql": BARE });
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(null);
    expect(io.logs).toEqual([]);
  });
});

describe("db seed apply locking", () => {
  const NOW = new Date("2026-09-11T10:00:00Z");
  const lockPath = (root: string) => join(root, ".forge", "db-apply.lock");
  const heldLock = JSON.stringify({ pid: 4242, startedAt: NOW.getTime() - 60_000 });
  const heldMessage = (root: string) =>
    `Another seed holds ${lockPath(root)} (pid 4242, since 2026-09-11T09:59:00.000Z). Wait for it to finish, or delete that file if the process is gone.`;

  it("holds the lock across every seed it loads, and removes it once they are in", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    const heldWhileLoading: boolean[] = [];
    io.d1Rules.unshift({
      match: (statement, home) =>
        !home.label.startsWith("scratch:") &&
        (statement.startsWith("INSERT OR IGNORE INTO users") || statement.startsWith("INSERT OR IGNORE INTO posts")),
      reply: () => {
        heldWhileLoading.push(io.files.has(lockPath(root)));
        return [];
      },
    });
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(null);
    expect(heldWhileLoading).toEqual([true, true]);
    expect(io.files.has(lockPath(root))).toBe(false);
  });

  it("refuses a local apply while another verb holds the lock, loading nothing", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    io.files.set(lockPath(root), heldLock);
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(heldMessage(root));
    expect(sent(io, "--file")).toEqual([]);
    expect(io.files.get(lockPath(root))).toBe(heldLock);
  });

  it("refuses a deployed apply while another verb holds the lock, loading nothing", async () => {
    const root = appRoot();
    const io = seedIo(root, [], { "001_ops.sql": "-- forge:places remote\nINSERT OR IGNORE INTO users (email) VALUES ('ops@example.com');" });
    io.files.set(lockPath(root), heldLock);
    const cli = await run(io, ["seed", "apply", "--root", root, "--target", "remote", "--yes"]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(heldMessage(root));
    expect(sent(io, "--file")).toEqual([]);
    expect(io.files.get(lockPath(root))).toBe(heldLock);
  });

  it("holds the lock from the first read of the target, so no migrate can move the schema between its checks and its loads", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    const lockedAtEachRead: boolean[] = [];
    io.d1Rules.unshift({
      match: (_statement, home) => {
        if (!home.label.startsWith("scratch")) lockedAtEachRead.push(io.files.has(lockPath(root)));
        return false;
      },
      reply: [],
    });
    const cli = await run(io, ["seed", "apply", "--root", root]);

    expect([cli.code, lockedAtEachRead.length > 0, lockedAtEachRead.filter((locked) => !locked), io.files.has(lockPath(root))]).toEqual([
      null,
      true,
      [],
      false,
    ]);
  });

  it("refuses a reset while another verb holds the lock, clearing no history", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    io.files.set(lockPath(root), heldLock);
    const cli = await run(io, ["seed", "reset", "--root", root, "--yes"]);

    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain(heldMessage(root));
    expect(sent(io, "--command").filter((command) => command.startsWith("DELETE"))).toEqual([]);
  });
});

describe("db seed status", () => {
  it("classifies every seed without touching the database", async () => {
    const root = appRoot();
    const io = seedIo(root, [record("001_users", "stale")]);
    const cli = await run(io, ["seed", "status", "--root", root, "--json"]);

    expect(cli.out.length).toBe(1);
    expect(JSON.parse(cli.out[0] ?? "")).toEqual({
      target: "local",
      database: "app-db",
      apply: ["seeds:002_posts"],
      skip: [],
      changed: ["seeds:001_users"],
      excluded: [],
    });
    expect(sent(io, "--file")).toEqual([]);
  });

  it("needs no variable set, since nothing is expanded before apply", async () => {
    const root = appRoot();
    const io = seedIo(root, [], { "001_admin.sql": SECRET_SEED });
    const cli = await run(io, ["seed", "status", "--root", root, "--check"]);

    expect(cli.out).toEqual(["pending  seeds:001_admin"]);
    expect(cli.err).toEqual(["Error: 1 seed(s) pending or changed on app-db (local) — apply them with `forge db seed apply`."]);
    expect(cli.code).toBe(1);
  });

  it("reads an empty history from a database with no history table", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    io.d1Rules.unshift({
      match: (statement) => statement.includes("FROM _forge_seed_history"),
      reply: () => {
        throw new Error("no such table: _forge_seed_history");
      },
    });
    const cli = await run(io, ["seed", "status", "--root", root, "--json"]);

    expect(JSON.parse(cli.out[0] ?? "").apply).toEqual(["seeds:001_users", "seeds:002_posts"]);
  });
});

describe("db seed reset", () => {
  it("clears the history table and says the seeds' own rows are untouched", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    const cli = await run(io, ["seed", "reset", "--root", root, "--yes"]);

    expect(sent(io, "--command").filter((command) => command.startsWith("DELETE"))).toEqual(["DELETE FROM _forge_seed_history"]);
    expect(cli.out).toEqual(["seed history cleared — the rows the seeds wrote are untouched"]);
  });

  it("forgets the declared directory's records when --dir spells it `seeds/`, rather than deleting none", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    await run(io, ["seed", "reset", "--root", root, "--yes", "--dir", "seeds/"]);

    expect(sent(io, "--command").filter((command) => command.startsWith("DELETE"))).toEqual([
      "DELETE FROM _forge_seed_history WHERE source = 'seeds'",
    ]);
  });

  it("refuses a --dir naming no declared directory, clearing nothing", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    const cli = await run(io, ["seed", "reset", "--root", root, "--yes", "--dir", "fixtures"]);

    expect([cli.code, cli.err, sent(io, "--command").filter((command) => command.startsWith("DELETE"))]).toEqual([
      1,
      ["Error: --dir fixtures names no seeds directory config/db.config.ts declares — name one of seeds"],
      [],
    ]);
  });
});

describe("db seed --dir", () => {
  it("reads the history of the declared directory when --dir spells it `./seeds`, so nothing applied runs again", async () => {
    const root = appRoot();
    const io = seedIo(root, [record("001_users", sha256(USERS)), record("002_posts", sha256(POSTS))]);
    const cli = await run(io, ["seed", "apply", "--root", root, "--dir", "./seeds"]);

    expect([sent(io, "--file"), cli.out]).toEqual([[], ["0 applied, 2 already in"]]);
  });

  it("refuses a --dir naming no declared directory before reading any seed", async () => {
    const root = appRoot();
    const io = seedIo(root, []);
    const cli = await run(io, ["seed", "status", "--root", root, "--dir", "other"]);

    expect([cli.code, cli.err]).toEqual([1, ["Error: --dir other names no seeds directory config/db.config.ts declares — name one of seeds"]]);
  });
});
