import { join } from "node:path";
import { PassThrough } from "node:stream";

import type { FakeBackupBucket } from "../../storage/backup/backup.fixture";
import type { CfAuth } from "../cf/types";
import { CliError } from "../cli/errors";
import { execute } from "../cli/execute";
import type { CliIO } from "../cli/types";
import { cutSqlStatements } from "./backup/split";
import type { WritableBackupBucket } from "./backup/types";
import type { BackupDatabase } from "./backup/types";
import { createDbCommands } from "./commands";
import { persistRoot } from "./home";
import { formatComposeHeader } from "./schema/header";
import { schemaModelSelects } from "./schema/introspect";
import type { DbHostConfig, DbIo, Home, Place } from "./types";

interface FakeD1Call {
  readonly home: string;
  readonly place: Place;
  /** `persistRoot(home)`, carrying its `v3` segment. */
  readonly persistTo: string;
  readonly statements: readonly string[];
  /** The file, when the statements came from one. */
  readonly source: string | null;
}

interface FakeBindingCall {
  readonly kind: "bucket" | "database";
  readonly binding: string;
  readonly home: string;
  readonly configPath: string;
}

interface FakeD1Rule {
  match: (statement: string, home: Home) => boolean;
  reply: Record<string, unknown>[] | ((statement: string, home: Home) => Record<string, unknown>[]);
}

interface FakeRestRule {
  match: (url: string, init: RequestInit | undefined) => boolean;
  reply: Response | ((url: string, init: RequestInit | undefined) => Response | Promise<Response>);
}

/** One request the run sent through `DbIo.fetch`. @internal */
export interface FakeRestCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  /** The request body as sent, or null when there was none. */
  readonly body: string | null;
}

/** An in-memory `DbIo`: a map for the filesystem, a rule table for each effect, and every call recorded. @internal */
export interface FakeDbIo extends DbIo {
  files: Map<string, string>;
  logs: string[];
  /** The verb each apply lock was claimed under, in order. */
  lockVerbs: string[];
  d1Calls: FakeD1Call[];
  d1Rules: FakeD1Rule[];
  restRules: FakeRestRule[];
  /** The local R2 buckets `bucket` answers, by binding. */
  readonly buckets: Map<string, WritableBackupBucket>;
  /** The local D1 bindings `database` answers, by binding. */
  readonly databases: Map<string, BackupDatabase>;
  bindingCalls: FakeBindingCall[];
  restCalls: FakeRestCall[];
  /** Persist paths in close order. */
  closed: string[];
  /** Every wait `sleep` was asked for, in order; each one advances `now` by as much. */
  slept: number[];
}

/** The rows one statement of `readSchemaModel`'s batch answers with, by which read it is. */
export function schemaModelRows(
  statement: string,
  rows: {
    inventory?: Record<string, unknown>[];
    columns?: Record<string, unknown>[];
    indexList?: Record<string, unknown>[];
    indexColumns?: Record<string, unknown>[];
    foreignKeys?: Record<string, unknown>[];
  },
): Record<string, unknown>[] {
  const selects = schemaModelSelects();
  if (statement === selects.inventory) return rows.inventory ?? [];
  if (statement === selects.columns) return rows.columns ?? [];
  if (statement === selects.indexList) return rows.indexList ?? [];
  if (statement === selects.indexColumns) return rows.indexColumns ?? [];
  if (statement === selects.foreignKeys) return rows.foreignKeys ?? [];
  return [];
}

/** The table one `pragma_table_info` statement reads, or null when the statement is not one. */
export function tableInfoAsked(statement: string): string | null {
  return /pragma_table_info\('((?:[^']|'')*)'\)/.exec(statement)?.[1]?.replaceAll("''", "'") ?? null;
}

function chunkedStream(bytes: Uint8Array, size = 4096): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) return controller.close();
      controller.enqueue(bytes.slice(offset, offset + size));
      offset += size;
    },
  });
}

function answerStatement(io: FakeDbIo, statement: string, home: Home): Record<string, unknown>[] {
  for (const rule of io.d1Rules) {
    if (rule.match(statement, home)) return typeof rule.reply === "function" ? rule.reply(statement, home) : rule.reply;
  }
  return [];
}

/** The credentials a deployed home carries, set to values a test can look for. */
export const REMOTE_AUTH: CfAuth = { accountId: "acct", apiToken: "tok" };

/** The environment that supplies `REMOTE_AUTH` to a verb aimed at a deployed place. */
export const REMOTE_ENV = { CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "tok" };

/** A Cloudflare success envelope carrying `result`. */
export function cfEnvelope(result: unknown, status = 200): Response {
  return Response.json({ success: true, errors: [], messages: [], result }, { status });
}

/** A Cloudflare failure envelope carrying one error. */
export function cfRefusal(code: number, message: string, status = 400): Response {
  return Response.json({ success: false, errors: [{ code, message }], messages: [], result: null }, { status });
}

function requestBody(init: RequestInit | undefined): string | null {
  return typeof init?.body === "string" ? init.body : null;
}

function answerQuery(io: FakeDbIo, homes: readonly Home[], path: string, body: string | null): Response {
  const databaseId = decodeURIComponent(/\/d1\/database\/([^/]+)\/query$/.exec(path)?.[1] ?? "");
  const home = homes.find((candidate) => candidate.databaseId === databaseId);
  if (home === undefined) return cfRefusal(7003, `fake cloudflare: no home has the D1 id ${databaseId}`, 404);
  const parsed = JSON.parse(body ?? "{}") as { sql?: string; batch?: { sql: string }[] };
  const statements =
    parsed.batch === undefined ? cutSqlStatements(parsed.sql ?? "") : parsed.batch.map(({ sql }) => cutSqlStatements(sql)[0] ?? sql);
  try {
    return cfEnvelope(statements.map((statement) => ({ results: answerStatement(io, statement, home), success: true, meta: {} })));
  } catch (error) {
    return cfRefusal(7500, error instanceof Error ? error.message : String(error));
  }
}

const R2_OBJECTS = /\/r2\/buckets\/[^/]+\/objects(?:\/(.+))?$/;

/** Cloudflare's REST R2 object endpoints over `bucket`: a listing paged as the bucket pages, and each body served in small chunks. */
export function r2RestRules(bucket: FakeBackupBucket): FakeRestRule[] {
  return [
    {
      match: (url) => R2_OBJECTS.test(new URL(url).pathname),
      reply: async (url, init) => {
        const parsed = new URL(url);
        const encoded = R2_OBJECTS.exec(parsed.pathname)?.[1];
        if (encoded === undefined) {
          const cursor = parsed.searchParams.get("cursor");
          const page = await bucket.list({ prefix: parsed.searchParams.get("prefix") ?? "", ...(cursor === null ? {} : { cursor }) });
          return Response.json({
            success: true,
            errors: [],
            messages: [],
            result: page.objects.map((object) => ({ ...object, etag: "etag" })),
            result_info: { per_page: Number(parsed.searchParams.get("per_page")), is_truncated: page.truncated, cursor: page.cursor ?? "" },
          });
        }
        const key = encoded.split("/").map(decodeURIComponent).join("/");
        if (init?.method === "PUT") {
          await bucket.put(key, init.body as string | Uint8Array | ReadableStream<Uint8Array>);
          return cfEnvelope({ key });
        }
        if (init?.method === "DELETE") {
          await bucket.delete(key);
          return cfEnvelope({});
        }
        const stored = bucket.objects.get(key);
        if (stored === undefined) return cfRefusal(10007, "The specified key does not exist.", 404);
        return new Response(chunkedStream(stored.bytes, 7), { headers: { "content-length": String(stored.bytes.byteLength) } });
      },
    },
  ];
}

/** Builds a fake `DbIo` with an optional seed filesystem, its environment holding `REMOTE_ENV` unless `env` replaces it. Unmatched Cloudflare requests fail loudly. */
export function createFakeDbIo(
  seed: Record<string, string> = {},
  options: { now?: Date; env?: Record<string, string>; homes?: readonly Home[] } = {},
): FakeDbIo {
  const files = new Map(Object.entries(seed));
  const dirs = new Set<string>();
  const startedAt = options.now ?? new Date("2026-09-11T10:00:00Z");
  let elapsedMs = 0;
  const io: FakeDbIo = {
    files,
    logs: [],
    lockVerbs: [],
    d1Calls: [],
    d1Rules: [],
    restRules: [],
    restCalls: [],
    closed: [],
    slept: [],
    d1(home, sql) {
      const statements = sql.flatMap((text) => cutSqlStatements(text));
      const source = sql.length === 1 ? ([...files].find(([, text]) => text === sql[0])?.[0] ?? null) : null;
      io.d1Calls.push({ home: home.label, place: home.place, persistTo: persistRoot(home), statements, source });
      return Promise.resolve(statements.map((statement) => answerStatement(io, statement, home)));
    },
    splitD1: (_home, sql) => Promise.resolve(cutSqlStatements(sql)),
    buckets: new Map(),
    bindingCalls: [],
    bucket(home, binding) {
      io.bindingCalls.push({ kind: "bucket", binding, home: home.label, configPath: home.configPath });
      const bucket = io.buckets.get(binding);
      if (bucket === undefined)
        return Promise.reject(new CliError("invalid-args", `${home.configPath} declares no r2_buckets binding named ${binding}`));
      return Promise.resolve(bucket);
    },
    databases: new Map(),
    database(home, binding) {
      io.bindingCalls.push({ kind: "database", binding, home: home.label, configPath: home.configPath });
      const database = io.databases.get(binding);
      if (database === undefined)
        return Promise.reject(new CliError("invalid-args", `${home.configPath} declares no d1_databases binding named ${binding}`));
      return Promise.resolve(database);
    },
    closeD1(home) {
      io.closed.push(home === null ? "*" : persistRoot(home));
      return Promise.resolve();
    },
    exists: (p) => files.has(p) || dirs.has(p) || [...files.keys()].some((k) => k.startsWith(`${p}/`)),
    readText: (p) => {
      const text = files.get(p);
      if (text === undefined) throw new Error(`ENOENT: ${p}`);
      return text;
    },
    writeText: (p, text) => {
      files.set(p, text);
    },
    writeTextKeepingMode: (p, text) => {
      files.set(p, text);
    },
    readStream: (p) => {
      const text = files.get(p);
      if (text === undefined) throw new Error(`ENOENT: ${p}`);
      return chunkedStream(new TextEncoder().encode(text));
    },
    writeStream: async (p, body) => {
      files.set(p, await new Response(body).text());
    },
    createExclusive: (p, text) => {
      if (files.has(p)) return false;
      files.set(p, text);
      if (p.endsWith("/.forge/db-apply.lock")) io.lockVerbs.push((JSON.parse(text) as { verb: string }).verb);
      return true;
    },
    readDir: (p) => {
      const prefix = `${p}/`;
      const names = new Set<string>();
      for (const key of files.keys()) if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split("/")[0] ?? "");
      for (const dir of dirs) if (dir.startsWith(prefix)) names.add(dir.slice(prefix.length).split("/")[0] ?? "");
      if (names.size === 0 && !dirs.has(p)) throw new Error(`ENOENT: ${p}`);
      return [...names].filter((n) => n !== "").sort();
    },
    mkdir: (p) => {
      dirs.add(p);
    },
    remove: (p) => {
      for (const key of [...files.keys()]) if (key === p || key.startsWith(`${p}/`)) files.delete(key);
      for (const dir of [...dirs]) if (dir === p || dir.startsWith(`${p}/`)) dirs.delete(dir);
    },
    rename: (from, to) => {
      const text = files.get(from);
      if (text === undefined) return false;
      files.delete(from);
      files.set(to, text);
      return true;
    },
    mtime: (p) => (files.has(p) ? (options.now ?? new Date()).getTime() : null),
    now: () => new Date(startedAt.getTime() + elapsedMs),
    sleep: (ms) => {
      io.slept.push(ms);
      elapsedMs += ms;
      return Promise.resolve();
    },
    env: options.env ?? REMOTE_ENV,
    fetch: async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? "GET";
      const body = requestBody(init);
      io.restCalls.push({ url, method, headers: Object.fromEntries(new Headers(init?.headers).entries()), body });
      for (const rule of io.restRules) {
        if (rule.match(url, init)) return typeof rule.reply === "function" ? rule.reply(url, init) : rule.reply.clone();
      }
      const path = new URL(url).pathname;
      if (method === "POST" && path.endsWith("/query")) return answerQuery(io, options.homes ?? [], path, body);
      return cfRefusal(7003, `fake cloudflare: no rule matches ${method} ${path}`, 404);
    },
    wranglerVersion: () => "4.151.2",
    log: (line) => {
      io.logs.push(line);
    },
  };
  return io;
}

/** A `CliIO` that buffers both streams and throws on `exit`. */
export function bufferedIO(): CliIO & { out: string[]; err: string[]; code: number | null } {
  const buffer = {
    out: [] as string[],
    err: [] as string[],
    code: null as number | null,
    stdout: (msg: string) => {
      buffer.out.push(msg);
    },
    stderr: (msg: string) => {
      buffer.err.push(msg);
    },
    exit: (code: number): never => {
      buffer.code = code;
      throw new Error(`exit ${code}`);
    },
  };
  return buffer;
}

/** Runs `argv` through the `forge db` tree in process, answering what it printed and the code it exited with; any other throw is the test's. */
export async function runDbCli(io: FakeDbIo, argv: string[], host?: DbHostConfig): Promise<{ out: string[]; err: string[]; code: number | null }> {
  const cli = bufferedIO();
  try {
    await execute(createDbCommands({ io, ...(host === undefined ? {} : { host }) }), argv, cli);
  } catch (error) {
    if (!(error instanceof Error) || !/^exit \d+$/.test(error.message)) throw error;
  }
  return { out: cli.out, err: cli.err, code: cli.code };
}

/** A minimal `wrangler.jsonc` naming one database, for a temp root. */
export function minimalWranglerConfig(root: string, over: Record<string, unknown> = {}): { path: string; text: string } {
  const config = {
    name: "app",
    compatibility_date: "2026-01-01",
    d1_databases: [
      { binding: "DB", database_name: "app-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a", migrations_dir: "config/db/migrations" },
    ],
    ...over,
  };
  return { path: join(root, "wrangler.jsonc"), text: `${JSON.stringify(config, null, 2)}\n` };
}

/** A migration file as compose writes one: the body under a valid compose stamp, which every verb requires of a pending file. @internal */
export function composed(body: string): string {
  const sql = body.endsWith("\n") ? body : `${body}\n`;
  return `${formatComposeHeader({ desired: {}, baseline: "", forge: "0.0.0" }, sql)}${sql}`;
}

/** Runs `body` with `io.terminal` a stream answering `answer`, a terminal when `tty`, and returns what the prompt wrote to it. */
export async function onStdin<T>(io: DbIo, tty: boolean, answer: string, body: () => Promise<T>): Promise<{ prompted: string; value: T }> {
  const input = Object.assign(new PassThrough(), { isTTY: tty });
  const output = new PassThrough();
  const chunks: string[] = [];
  output.write = (chunk: unknown) => chunks.push(String(chunk)) > 0;
  input.write(`${answer}\n`);
  io.terminal = { input, output };
  try {
    const value = await body();
    return { prompted: chunks.join(""), value };
  } finally {
    delete io.terminal;
  }
}
