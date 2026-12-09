import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { PassThrough } from "node:stream";

import { execute } from "../cli/execute";
import type { CommandBase } from "../cli/types";
import { createDbCommands } from "./commands";
import { bufferedIO, cfEnvelope, cfRefusal, createFakeDbIo, minimalWranglerConfig, onStdin } from "./db.fixture";
import type { FakeDbIo } from "./db.fixture";

const roots: string[] = [];

function appRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-db-commands-"));
  roots.push(root);
  const { path, text } = minimalWranglerConfig(root);
  writeFileSync(path, text, "utf-8");
  return root;
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const BOOKMARK = "00000085-0000027c-00004f1e-90dbd1f2b0a54cfd";
const PREVIOUS = "00000084-0000027b-00004f1d-80dbd1f2b0a54cfd";
const AFTER_GAP = "that bookmark was read just before the restore, so an undo to it loses any write that landed in between";
const DB_PATH = "https://api.cloudflare.com/client/v4/accounts/acct/d1/database/0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";

function timeTravelIo(env?: Record<string, string>): FakeDbIo {
  const io = createFakeDbIo({}, env === undefined ? {} : { env });
  io.restRules.push({ match: (url) => new URL(url).pathname.endsWith("/time_travel/bookmark"), reply: () => cfEnvelope({ bookmark: BOOKMARK }) });
  io.restRules.push({
    match: (url) => new URL(url).pathname.endsWith("/time_travel/restore"),
    reply: () => cfEnvelope({ bookmark: BOOKMARK, previous_bookmark: PREVIOUS, message: "Restored" }),
  });
  return io;
}

async function runDb(io: FakeDbIo, argv: string[]): Promise<ReturnType<typeof bufferedIO>> {
  const cli = bufferedIO();
  try {
    await execute(createDbCommands({ io }), argv, cli);
  } catch (thrown) {
    if ((thrown as Error).message !== "exit 1") throw thrown;
  }
  return cli;
}

function subcommand(tree: CommandBase, name: string): CommandBase | undefined {
  return tree.commands.find((c) => c.name === name);
}

describe("createDbCommands()", () => {
  it("mounts bookmark with the two Time Travel verbs under it", () => {
    const bookmark = subcommand(createDbCommands(), "bookmark");
    expect(bookmark?.commands.map((c) => c.name)).toEqual(["info", "restore"]);
  });
});

describe("a wrangler entry whose migrations_dir is not forge's directory", () => {
  for (const [what, entry] of [
    ["unset", {}],
    ["naming another directory", { migrations_dir: "migrations" }],
  ] as const) {
    it(`refuses every verb when migrations_dir is ${what}, naming the key, before wrangler is run`, async () => {
      const root = mkdtempSync(join(tmpdir(), "forge-db-commands-"));
      roots.push(root);
      const { path, text } = minimalWranglerConfig(root, {
        d1_databases: [{ binding: "DB", database_name: "app-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a", ...entry }],
      });
      writeFileSync(path, text, "utf-8");
      const io = createFakeDbIo();

      const cli = await runDb(io, ["migrate", "status", "--root", root]);

      expect(cli.code).toBe(1);
      expect(cli.err.join("\n")).toContain('set "migrations_dir": "config/db/migrations" on that entry');
    });
  }
});

describe("forge db standby reset", () => {
  it("defaults --target to standby, so the bare verb builds the second database", () => {
    const reset = subcommand(subcommand(createDbCommands(), "standby") as CommandBase, "reset");
    const target = reset?.flags?.target;
    expect(target?.type === "string" ? target.default : null).toBe("standby");
  });

  it("prints one JSON document naming the standby database it rebuilt", async () => {
    const root = appRoot();
    const io = createFakeDbIo();

    const cli = await runDb(io, ["standby", "reset", "--root", root, "--no-seed", "--yes", "--json"]);

    expect(cli.out).toEqual([`{"target":"standby","database":"app-db-standby","applied":[],"seeded":[],"excluded":[]}`]);
  });
});

describe("forge db standby reset --empty", () => {
  const stateOf = (root: string) =>
    join(root, ".forge", "standby", "app-db-standby", ".wrangler", "state", "v3", "d1", "miniflare-D1DatabaseObject", "db.sqlite");

  for (const argv of [["--empty"], ["--empty", "--no-seed"]]) {
    it(`removes the standby state and stops there, running nothing against it, under ${argv.join(" ")}`, async () => {
      const root = appRoot();
      const io = createFakeDbIo();
      io.writeText(stateOf(root), "");

      const cli = await runDb(io, ["standby", "reset", "--root", root, ...argv, "--yes", "--json"]);

      expect([cli.err, cli.code, cli.out, io.exists(stateOf(root)), io.d1Calls]).toEqual([
        [],
        null,
        [`{"target":"standby","database":"app-db-standby","applied":[],"seeded":[],"excluded":[]}`],
        false,
        [],
      ]);
    });
  }

  it("names what is lost in its confirmation, which differs from a rebuild's, and removes nothing when refused", async () => {
    const root = appRoot();
    const io = createFakeDbIo();
    io.writeText(stateOf(root), "");
    const refused = async (argv: string[]) => (await onStdin(false, "", () => runDb(io, ["standby", "reset", "--root", root, ...argv]))).value;

    const empty = await refused(["--empty"]);
    const rebuild = await refused(["--no-seed"]);

    const refusal = (consequence: string) => [
      `Error: Refusing to rebuild app-db-standby (standby) without a terminal to confirm at.\n${consequence} Pass --yes to say so deliberately.`,
    ];
    expect([empty.err, rebuild.err]).toEqual([
      refusal("Every row and table in it is discarded, and it is left holding nothing."),
      refusal("Every row in it is discarded; what it holds afterwards comes from the migrations and the seeds alone."),
    ]);
    expect([empty.code, rebuild.code, io.exists(stateOf(root)), io.d1Calls]).toEqual([1, 1, true, []]);
  });
});

describe("a destructive verb refused by its point or its place", () => {
  it("refuses before it asks, on a run with no terminal to ask at", async () => {
    const root = appRoot();
    const io = timeTravelIo();
    const refused = async (argv: string[]) => (await onStdin(false, "", () => runDb(io, [...argv, "--root", root]))).value;

    const local = await refused(["bookmark", "restore", "--target", "local", "--bookmark", BOOKMARK]);
    const malformed = await refused(["bookmark", "restore", "--target", "remote", "--bookmark", "nope"]);
    const app = await refused(["standby", "reset", "--target", "local", "--no-seed"]);

    expect([local.err, malformed.err, app.err]).toEqual([
      [
        "Error: Time Travel is a property of a deployed database — --target local has none. Undo a local change with `forge db reset` and `forge db restore`.",
      ],
      ['Error: --bookmark "nope" is not a bookmark — four hyphen-joined groups of hex digits, the last 16 to 64 long'],
      ["Error: standby reset only builds a standby database, and --target names local — pass --target standby[:<database>]"],
    ]);
    expect([io.restCalls, io.d1Calls]).toEqual([[], []]);
  });
});

describe("forge db standby reset --no-lint", () => {
  it("rejects the flag, before anything is removed or run", async () => {
    const io = createFakeDbIo();
    const cli = await runDb(io, ["standby", "reset", "--root", appRoot(), "--yes", "--no-lint"]);
    expect(cli.code).toBe(1);
    expect(cli.err.join("\n")).toContain("Unknown flag: --no-lint.");
    expect(io.d1Calls).toEqual([]);
  });
});

describe("forge db bookmark info", () => {
  it("prints the bookmark and the restore command as one JSON line on stdout", async () => {
    const io = timeTravelIo();
    const root = appRoot();
    const cli = await runDb(io, ["bookmark", "info", "--target", "remote", "--root", root, "--json"]);
    expect(cli.out).toEqual([
      `{"target":"remote","database":"app-db","bookmark":"${BOOKMARK}","restoreCommand":"forge db bookmark restore --target remote --bookmark ${BOOKMARK} --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'"}`,
    ]);
    expect(cli.err).toEqual([]);
  });

  it("prints a two-line report when --json was not asked for", async () => {
    const root = appRoot();
    const cli = await runDb(timeTravelIo(), ["bookmark", "info", "--target", "remote", "--root", root]);
    expect(cli.out).toEqual([
      `bookmark ${BOOKMARK}\nrestore with: forge db bookmark restore --target remote --bookmark ${BOOKMARK} --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`,
    ]);
  });

  it("sends --timestamp to D1 as an ISO 8601 instant", async () => {
    const io = timeTravelIo();
    await runDb(io, ["bookmark", "info", "--target", "remote", "--root", appRoot(), "--timestamp", "2026-09-01T00:00:00Z"]);
    expect(io.restCalls[0]?.url).toBe(`${DB_PATH}/time_travel/bookmark?timestamp=2026-09-01T00%3A00%3A00.000Z`);
  });

  it.each([
    { case: "the top level's", argv: [], account: "acct-top" },
    { case: "an --env block's own", argv: ["--env", "staging"], account: "acct-staging" },
  ])("addresses $case account_id with only the token set, looking nothing up", async ({ argv, account }) => {
    const root = mkdtempSync(join(tmpdir(), "forge-db-commands-"));
    roots.push(root);
    const d1 = [
      { binding: "DB", database_name: "app-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a", migrations_dir: "config/db/migrations" },
    ];
    const { path, text } = minimalWranglerConfig(root, {
      account_id: "acct-top",
      env: { staging: { account_id: "acct-staging", d1_databases: d1 } },
    });
    writeFileSync(path, text, "utf-8");
    const io = timeTravelIo({ CLOUDFLARE_API_TOKEN: "tok" });
    const cli = await runDb(io, ["bookmark", "info", "--target", "remote", "--root", root, ...argv]);
    expect([cli.err, io.restCalls.map((call) => call.url)]).toEqual([
      [],
      [`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a/time_travel/bookmark`],
    ]);
  });

  it("refuses before any request when CLOUDFLARE_API_TOKEN is unset", async () => {
    const io = createFakeDbIo({}, { env: { CLOUDFLARE_ACCOUNT_ID: "acct" } });
    const cli = await runDb(io, ["bookmark", "info", "--target", "remote", "--root", appRoot()]);
    expect(cli.err).toEqual([
      "Error: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Account → D1 → Edit. Make it at https://dash.cloudflare.com/profile/api-tokens",
    ]);
    expect(io.restCalls).toEqual([]);
  });

  it("refuses a local target, because a local database has no Time Travel", async () => {
    const cli = await runDb(timeTravelIo(), ["bookmark", "info", "--root", appRoot()]);
    expect(cli.err).toEqual([
      "Error: Time Travel is a property of a deployed database — --target local has none. Undo a local change with `forge db reset` and `forge db restore`.",
    ]);
    expect([cli.out, cli.code]).toEqual([[], 1]);
  });
});

describe("forge db — no credential flag", () => {
  const cases = [
    { flag: "--account-id", value: "flag-acct" },
    { flag: "--api-token", value: "flag-token-value" },
  ];
  for (const { flag, value } of cases) {
    it(`refuses ${flag} as an unknown flag before any request, quoting no value`, async () => {
      const io = timeTravelIo();
      const cli = await runDb(io, ["bookmark", "info", "--target", "remote", "--root", appRoot(), flag, value]);
      expect([cli.code, cli.err, cli.out, io.restCalls]).toEqual([1, [`Error: Unknown flag: ${flag}.`], [], []]);
    });
  }
});

describe("forge db bookmark restore", () => {
  it("refuses when neither --bookmark nor --timestamp names the point", async () => {
    const io = timeTravelIo();
    const cli = await runDb(io, ["bookmark", "restore", "--target", "remote", "--root", appRoot(), "--yes"]);
    expect(cli.err).toEqual(["Error: Name the point to return to with exactly one of --bookmark or --timestamp."]);
    expect([cli.code, io.restCalls]).toEqual([1, []]);
  });

  it("refuses when both name it, rather than silently preferring one", async () => {
    const io = timeTravelIo();
    const cli = await runDb(io, [
      "bookmark",
      "restore",
      "--target",
      "remote",

      "--root",
      appRoot(),
      "--yes",
      "--bookmark",
      BOOKMARK,
      "--timestamp",
      "2026-09-01T00:00:00Z",
    ]);
    expect(cli.err).toEqual(["Error: Name the point to return to with exactly one of --bookmark or --timestamp."]);
    expect([cli.code, io.restCalls]).toEqual([1, []]);
  });

  it("restores to a bookmark once --yes stands in for the confirmation", async () => {
    const io = timeTravelIo();
    const root = appRoot();
    const cli = await runDb(io, [
      "bookmark",
      "restore",
      "--target",
      "remote",

      "--root",
      root,
      "--bookmark",
      BOOKMARK,
      "--yes",
      "--json",
    ]);
    const undo = `forge db bookmark restore --target remote --bookmark ${PREVIOUS} --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`;
    expect(cli.out).toEqual([
      JSON.stringify({
        target: "remote",
        database: "app-db",
        restored: { bookmark: BOOKMARK },
        undo: { bookmark: PREVIOUS, restoreCommand: undo, from: "restore", replyReadable: true },
      }),
    ]);
    expect(io.restCalls.map((call) => [call.method, call.url])).toEqual([
      ["GET", `${DB_PATH}/time_travel/bookmark`],
      ["POST", `${DB_PATH}/time_travel/restore?bookmark=${BOOKMARK}`],
    ]);
  });

  it("restores to a timestamp when that is the point named", async () => {
    const io = timeTravelIo();
    const cli = await runDb(io, [
      "bookmark",
      "restore",
      "--target",
      "remote",

      "--root",
      appRoot(),
      "--timestamp",
      "2026-09-01T00:00:00Z",
      "--yes",
      "--json",
    ]);
    expect(JSON.parse(cli.out[0] ?? "{}")).toMatchObject({ restored: { timestamp: "2026-09-01T00:00:00Z" }, undo: { bookmark: PREVIOUS } });
    expect(io.restCalls[1]?.url).toBe(`${DB_PATH}/time_travel/restore?timestamp=2026-09-01T00%3A00%3A00.000Z`);
  });

  it("prints the command that undoes the restore when --json was not asked for", async () => {
    const root = appRoot();
    const cli = await runDb(timeTravelIo(), [
      "bookmark",
      "restore",
      "--target",
      "remote",

      "--root",
      root,
      "--bookmark",
      BOOKMARK,
      "--yes",
    ]);
    expect(cli.out).toEqual([
      `restored\nundo with: forge db bookmark restore --target remote --bookmark ${PREVIOUS} --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`,
    ]);
  });

  it("exits 0 on an accepted restore whose reply is unreadable, printing the undo to the bookmark read first", async () => {
    const io = timeTravelIo();
    io.restRules.unshift({ match: (url) => url.includes("/time_travel/restore"), reply: () => new Response("<html>ok</html>") });
    const root = appRoot();
    const argv = ["bookmark", "restore", "--target", "remote", "--root", root, "--bookmark", PREVIOUS, "--yes"];
    const undo = `forge db bookmark restore --target remote --bookmark ${BOOKMARK} --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`;
    const cli = await runDb(io, argv);
    expect([cli.code, cli.err, cli.out]).toEqual([
      null,
      [],
      [
        `restored, but the reply was unreadable\nundo with: ${undo}\nthat bookmark was read just before the restore, so an undo to it loses any write that landed in between`,
      ],
    ]);
    expect(JSON.parse((await runDb(io, [...argv, "--json"])).out[0] ?? "{}")).toMatchObject({
      undo: { bookmark: BOOKMARK, from: "pre-read", replyReadable: false },
    });
  });

  it("exits 1 on a restore whose transport failed after sending, naming the undo to the bookmark read first", async () => {
    const io = timeTravelIo();
    io.restRules.unshift({
      match: (url) => url.includes("/time_travel/restore"),
      reply: () => {
        throw new Error("connection reset");
      },
    });
    const cli = await runDb(io, [
      "bookmark",
      "restore",
      "--target",
      "remote",

      "--root",
      appRoot(),
      "--bookmark",
      PREVIOUS,
      "--yes",
    ]);
    expect(cli.code).toBe(1);
    expect(cli.err[0]).toStartWith("Error: time-travel restore against remote (app-db) may have restored: Network error: connection reset.");
    expect(cli.err[0]).toContain(`Undo with: forge db bookmark restore --target remote --bookmark ${BOOKMARK} `);
  });

  it("exits 0 on a restore whose reply names no previous bookmark, printing the undo to the bookmark read first", async () => {
    const io = timeTravelIo();
    io.restRules.unshift({ match: (url) => url.includes("/time_travel/restore"), reply: () => cfEnvelope({}) });
    const root = appRoot();
    const argv = ["bookmark", "restore", "--target", "remote", "--root", root, "--bookmark", PREVIOUS, "--yes"];
    const undo = `forge db bookmark restore --target remote --bookmark ${BOOKMARK} --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`;
    const cli = await runDb(io, argv);
    expect([cli.code, cli.err, cli.out]).toEqual([
      null,
      [],
      [`restored, but D1's reply named no bookmark it restored from\nundo with: ${undo}\n${AFTER_GAP}`],
    ]);
    const json = await runDb(io, [...argv, "--json"]);
    expect([json.code, JSON.parse(json.out[0] ?? "{}").undo]).toEqual([
      null,
      { bookmark: BOOKMARK, restoreCommand: undo, from: "pre-read", replyReadable: true },
    ]);
  });

  for (const { outcome, before, reply, err, sent } of [
    {
      outcome: "a 5xx, as one that may have restored",
      reply: () => cfRefusal(10001, "Service unavailable", 503),
      err: (undo: string) =>
        `Error: time-travel restore against remote (app-db) may have restored: D1 answered HTTP 503. Undo with: ${undo} — ${AFTER_GAP}`,
      sent: 1,
    },
    {
      outcome: "a failure envelope on a 2xx, as one that may have restored",
      reply: () => Response.json({ success: false, errors: [], result: null }, { status: 200 }),
      err: (undo: string) =>
        `Error: time-travel restore against remote (app-db) may have restored: D1 answered HTTP 200 with a failure envelope. Undo with: ${undo} — ${AFTER_GAP}`,
      sent: 1,
    },
    {
      outcome: "a 429 with a Retry-After date, as not restored until that time",
      reply: () =>
        Response.json({ success: false, errors: [], result: null }, { status: 429, headers: { "Retry-After": "Fri, 11 Sep 2026 10:05:00 GMT" } }),
      err: () =>
        "Error: time-travel restore against remote (app-db) failed: not restored — D1 rate-limited the restore; the next is allowed after 2026-09-11T10:05:00.000Z",
      sent: 1,
    },
    {
      outcome: "another 4xx, as failed with no undo",
      reply: () => cfRefusal(7400, "Invalid bookmark", 400),
      err: () => "Error: time-travel restore against remote (app-db) failed: HTTP 400, Cloudflare error 7400",
      sent: 1,
    },
    {
      outcome: "a refused pre-read, sending no restore",
      before: () => cfRefusal(10000, "Authentication error"),
      err: () =>
        "Error: time-travel restore not sent — the bookmark to undo it with could not be read first: time-travel info against remote (app-db) failed: Cloudflare refused CLOUDFLARE_API_TOKEN — it is invalid, or lacks Account → D1 → Edit · code 10000",
      sent: 0,
    },
    {
      outcome: "a pre-read bookmark outside the grammar, sending no restore",
      before: () => cfEnvelope({ bookmark: "$(x)" }),
      err: () =>
        'Error: time-travel restore not sent — the bookmark to undo it with could not be read first: --bookmark "$(x)" is not a bookmark — four hyphen-joined groups of hex digits, the last 16 to 64 long',
      sent: 0,
    },
  ]) {
    it(`exits 1 on ${outcome}`, async () => {
      const io = timeTravelIo();
      if (reply !== undefined) io.restRules.unshift({ match: (url) => url.includes("/time_travel/restore"), reply });
      if (before !== undefined) io.restRules.unshift({ match: (url) => url.includes("/time_travel/bookmark"), reply: before });
      const root = appRoot();
      const undo = `forge db bookmark restore --target remote --bookmark ${BOOKMARK} --root '${root}' --config '${join(root, "wrangler.jsonc")}' --db 'DB'`;
      const cli = await runDb(io, ["bookmark", "restore", "--target", "remote", "--root", root, "--bookmark", PREVIOUS, "--yes"]);
      expect([cli.code, cli.out, cli.err]).toEqual([1, [], [err(undo)]]);
      expect(io.restCalls.filter((call) => call.url.includes("/time_travel/restore"))).toHaveLength(sent);
    });
  }

  it("sends neither the pre-read nor the restore when the confirmation is declined", async () => {
    const io = timeTravelIo();
    const input = Object.assign(new PassThrough(), { isTTY: true });
    input.end("n\n");
    const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
    Object.defineProperty(process, "stdin", { value: input, configurable: true });
    try {
      const cli = await runDb(io, ["bookmark", "restore", "--target", "remote", "--root", appRoot(), "--bookmark", BOOKMARK]);
      expect([cli.code, cli.err.at(-1), io.restCalls]).toEqual([1, "Error: Restore canceled; the database is unchanged.", []]);
    } finally {
      if (stdin !== undefined) Object.defineProperty(process, "stdin", stdin);
    }
  });

  it("refuses a calendar-impossible --timestamp before it asks or sends anything", async () => {
    const io = timeTravelIo();
    const cli = await runDb(io, ["bookmark", "restore", "--target", "remote", "--root", appRoot(), "--timestamp", "2026-02-30"]);
    expect([cli.code, cli.err, io.restCalls]).toEqual([1, ['Error: --timestamp "2026-02-30" is not a date-time'], []]);
  });

  it("refuses to restore without --yes when there is no terminal to confirm at", async () => {
    const io = timeTravelIo();
    const cli = await runDb(io, ["bookmark", "restore", "--target", "remote", "--root", appRoot(), "--bookmark", BOOKMARK]);
    expect(cli.err).toEqual([
      `Error: Refusing to restore app-db (remote) to ${BOOKMARK} without a terminal to confirm at.\n` +
        "Every write since that point is discarded. Capture the current point first with `forge db bookmark info` if you may want it back. Pass --yes to say so deliberately.",
    ]);
    expect([cli.code, io.restCalls]).toEqual([1, []]);
  });
});

describe("the README's script table", () => {
  const table = readFileSync(join(import.meta.dir, "README.md"), "utf-8")
    .split("\n")
    .filter((line) => /^\| `(dev|deploy|db:[^`]+)` \|/.test(line));
  const deployRow = table.find((line) => line.startsWith("| `deploy` |"));
  const dbCommands = table
    .filter((line) => line !== deployRow)
    .map(
      (line) =>
        (/^\| `[^`]+` \| `([^`]+)`/.exec(line)?.[1] ?? "")
          .split("&&")
          .map((part) => part.trim())
          .find((part) => part.startsWith("forge db ")) ?? "",
    );

  it("lists the lifecycle every app runs: the dev hook, status, lint, both migrates, deploy, backup, restore and reset", () => {
    const scripts = table.map((line) => /^\| `([^`]+)`/.exec(line)?.[1]);
    for (const script of ["dev", "db:status", "db:lint", "db:migrate", "db:migrate:remote", "deploy", "db:backup", "db:restore", "db:reset"]) {
      expect(scripts).toContain(script);
    }
  });

  it("names `forge cf apply --commit` as the deploy command, which runs the deployed migrate as one of its steps", () => {
    expect(/^\| `deploy` \| `([^`]+)`/.exec(deployRow ?? "")?.[1]).toBe("forge cf apply --commit");
  });

  function resolveRow(command: string): { verb: CommandBase | undefined; words: string[]; flags: string[] } {
    const rest = command.split(" ").slice(2);
    const first = rest.findIndex((word) => word.startsWith("-"));
    const words = first === -1 ? rest : rest.slice(0, first);
    let verb: CommandBase | undefined = createDbCommands();
    for (const word of words) verb = verb?.commands.find((c) => c.name === word);
    return { verb, words, flags: rest.filter((word) => word.startsWith("-")) };
  }

  for (const command of dbCommands) {
    it(`names \`${command}\`, a verb in the forge db tree with every flag it passes`, () => {
      const { verb, words, flags } = resolveRow(command);
      expect(command.startsWith("forge db ")).toBe(true);
      expect(verb?.name).toBe(words.at(-1) ?? "db");
      const declared = new Set(
        Object.entries(verb?.flags ?? {}).flatMap(([name, def]) => [`--${name}`, ...(def.short === undefined ? [] : [`-${def.short}`])]),
      );
      expect(flags.filter((flag) => !declared.has(flag))).toEqual([]);
    });
  }
});
