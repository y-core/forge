import type process from "node:process";

import type { Colorize } from "../term/types";

/** A flag that is present or absent, read as `true` or `false`, and refused for any other spelled value. @public */
export interface BooleanFlagDef {
  type: "boolean";
  short?: string;
  description?: string;
  persistent?: boolean;
}

/** A flag that takes a value, from the next argv element or after `=`. @public */
export interface StringFlagDef {
  type: "string";
  short?: string;
  description?: string;
  persistent?: boolean;
  default?: string;
  required?: boolean;
  /** Accept the flag more than once, collecting every occurrence, where a repeat otherwise throws. */
  multiple?: boolean;
}

/** One entry of a command's flag table. @public */
export type FlagDef = BooleanFlagDef | StringFlagDef;

/** A command's flag table, keyed by the long name a caller types after `--`. @public */
export type FlagDefs = Record<string, FlagDef>;

/** What `parseArgs` hands a handler, derived from the flag table. */
export type ResolvedFlags<F extends FlagDefs> = {
  [K in keyof F]: F[K] extends BooleanFlagDef
    ? boolean
    : F[K] extends { multiple: true }
      ? string[]
      : F[K] extends { type: "string"; default: string }
        ? string
        : F[K] extends { type: "string"; required: true }
          ? string
          : string | undefined;
};

/** How many positional arguments a command accepts; `execute` refuses any other count before the command runs. @public */
export type ArgValidator =
  | { kind: "none" }
  | { kind: "exact"; count: number }
  | { kind: "min"; min: number }
  | { kind: "max"; max: number }
  | { kind: "range"; min: number; max: number };

/** What `createCommand` builds a command from. @public */
export interface CommandDefinition<F extends FlagDefs = FlagDefs> {
  name: string;
  description?: string;
  flags?: F;
  args?: ArgValidator;
  run?: (args: string[], flags: ResolvedFlags<F>, ctx?: CliContext) => void | Promise<void>;
}

/** Flag-type-erased view of a command, used to walk the command tree where the flag generic cannot be carried. */
export interface CommandBase {
  name: string;
  description: string;
  flags: FlagDefs;
  args: ArgValidator;
  parent?: CommandBase;
  commands: CommandBase[];
}

/** A command whose handler receives `ResolvedFlags` of exactly its own flag table. @public */
export interface Command<F extends FlagDefs = FlagDefs> extends CommandBase {
  flags: F;
  run?: (args: string[], flags: ResolvedFlags<F>, ctx?: CliContext) => void | Promise<void>;
}

/** Where a command writes and how it ends the process, injected so a test can capture both. @public */
export interface CliIO {
  stdout: (msg: string) => void;
  stderr: (msg: string) => void;
  exit: (code: number) => never;
}

/** What a handler is told about the terminal it is writing to. @public */
export interface CliContext {
  io: CliIO;
  /** Styler resolved for stdout. */
  out: Colorize;
  /** Styler resolved for stderr, which may carry color where `out` does not. */
  err: Colorize;
  /** Columns available on stdout. */
  width: number;
}

/** Why a command failed: a flag or argument problem, a missing handler, or a command this tool ran that failed. @public */
export type CliErrorKind = "unknown-flag" | "missing-value" | "invalid-args" | "missing-command" | "external";

/** Map of tool command → install hint, surfaced verbatim when the tool is missing. */
export type ToolHints = Record<string, string>;

/** Outcome of a buffered child process spawned by `capture`. */
export interface CaptureResult {
  code: number;
  output: string;
  ms: number;
}

/** A logger bound to a `[scope]` prefix. */
export interface ScopedLogger {
  info(msg: string): void;
  warn(msg: string): void;
  done(msg: string): void;
}

/** Resolved flags with their table's types erased, as `execute` holds them. @internal */
export type AnyFlags = Record<string, boolean | string | string[] | undefined>;
/** Flag-type-erased call signature `execute` invokes a command through once its flag generic is gone. @internal */
export type CallableCommand = { run?: (args: string[], flags: AnyFlags, ctx?: CliContext) => void | Promise<void> };

/** Where a bin looks for its configuration module, and what to call it when it is wrong. */
export interface ConfigModuleRequest {
  /** Directory a relative `path` resolves against. */
  root: string;
  /** Module path, absolute or relative to `root`. */
  path: string;
  /** Whether the caller named `path` rather than falling back to the default. */
  explicit: boolean;
  /** What the module holds, named in every error — e.g. `"step table"`. */
  what: string;
  /** The named export the loader reads, named in its error when absent — e.g. "stepsConfig". */
  exportName: string;
  /** The option an explicit `path` came from, quoted when no module is there. Defaults to `--config`. */
  option?: string;
}

/** The value a config module exports under the loader's name. */
export interface LoadedConfigModule<T> {
  value: T;
}

/** How wide to render, and what to render it in. @public */
export interface HelpOptions {
  /** Columns the block must fit in. Defaults to 80. */
  width?: number;
  /** Styler for the headings. Defaults to `stylePlain`. */
  style?: Colorize;
}

/** One value to write at one path of a JSONC document. @public */
export interface JsoncEdit {
  path: JsonPath;
  value: JsonValue;
}

/** Why a JSONC edit was refused, and at which path when one is to blame. @public */
export interface JsoncEditError {
  message: string;
  path?: JsonPath | undefined;
}

/** A path into a JSON document: object keys and array indices, outermost first. @public */
export type JsonPath = (string | number)[];

/** A JSON scalar. @public */
export type Primitive = string | number | boolean | null;

/** Any JSON value: a primitive, or an array or object of JSON values. @public */
export type JsonValue = Primitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** A parsed JSONC value with the source offsets it spans. @public */
export type JsoncNode =
  | { kind: "object"; start: number; end: number; members: JsoncMember[] }
  | { kind: "array"; start: number; end: number; elements: JsoncNode[] }
  | { kind: "string" | "number" | "boolean" | "null"; start: number; end: number };

/** One `key: value` pair of a parsed JSONC object, with the offsets an edit splices at. @internal */
export interface JsoncMember {
  key: string;
  /** Offset of the key's opening quote. */
  keyStart: number;
  /** Offset just past the key's closing quote. */
  keyEnd: number;
  value: JsoncNode;
  /** Offset just past the value — before any trailing comma or comment. */
  end: number;
}

/** Why a JSONC document did not parse, and the offset where it stopped. @public */
export interface JsoncParseError {
  message: string;
  offset: number;
}

/** What one argv element turned out to be. @public */
export type TokenKind = "option" | "option-terminator" | "positional";

/** One element of the command line, classified but not yet matched against any definition. @public */
export interface ArgToken {
  kind: TokenKind;
  /** Index into the original argv, not into this token stream; a whole cluster carries the index it came from. */
  index: number;
  /** Flag name: the long name without `--`, or the single letter without `-`. */
  name?: string;
  /** The element as written, dashes included. */
  raw?: string;
  /** A positional's text, or an option's inline `=` value. */
  value?: string;
  /** Whether `value` came from an `=` rather than the next element. */
  inline?: boolean;
}

/** What `confirm` asks, and where it asks it. @public */
export interface ConfirmOptions {
  /** The object of the action, completing `About to <verb> <what>`. */
  what: string;
  /** Names of the things affected, listed after a colon in the prompt and the refusal. */
  detail?: string;
  /** One sentence on why the action cannot be taken back. */
  consequence: string;
  /** The verb the prompt and the refusal use. Defaults to `proceed`. */
  verb?: string;
  /** `--yes`: skip the prompt entirely. */
  yes?: boolean | undefined;
  /** Stream the answer is read from. Defaults to `process.stdin`. */
  input?: typeof process.stdin;
  /** Stream the question is written to. Defaults to `process.stdout`. */
  output?: typeof process.stdout;
  /** Whether a prompt can be shown. Defaults to `input.isTTY`. */
  interactive?: boolean;
  /** Where the preamble lines go. Defaults to `console.log`. */
  print?: (line: string) => void;
  /** The message of the error any answer other than `y` raises. */
  cancelMessage?: string;
}

/** The part of `process.stdin` a secret is read through: chunk by chunk in raw mode at a terminal, else to its end. @internal */
export interface SecretInputStream extends AsyncIterable<Uint8Array | string> {
  readonly isTTY?: boolean;
  /** Present only on a terminal. */
  setRawMode?(mode: boolean): unknown;
  on(event: "data", listener: (chunk: Uint8Array | string) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  off(event: "data", listener: (chunk: Uint8Array | string) => void): unknown;
  off(event: "end", listener: () => void): unknown;
  pause(): unknown;
  resume(): unknown;
}

/** The process a terminal read hears SIGTERM and SIGHUP on, and re-raises the signal through once raw mode is off. @public */
export interface SecretInputSignals {
  readonly pid: number;
  once(event: "SIGTERM" | "SIGHUP", listener: () => void): unknown;
  off(event: "SIGTERM" | "SIGHUP", listener: () => void): unknown;
  kill(pid: number, signal: "SIGTERM" | "SIGHUP"): unknown;
}

/** Where `readSecretInput` asks for a value and reads it. @public */
export interface SecretInputOptions {
  /** Written before a terminal read; a piped read prints nothing. */
  readonly prompt: string;
  /** Stream the value is read from. Defaults to `process.stdin`. */
  readonly input?: SecretInputStream;
  /** Stream the prompt is written to. Defaults to `process.stderr`. */
  readonly output?: { write(data: string): unknown };
  /** Where SIGTERM and SIGHUP are heard and re-raised during a terminal read. Defaults to `process`. */
  readonly signals?: SecretInputSignals;
}

/** The options this namespace's spawning helpers hand a spawner. */
export interface SpawnOptions {
  readonly stdio: "ignore" | "inherit" | ["ignore", number, number] | ["ignore", "pipe", "pipe"] | ["pipe", "pipe", "pipe"];
  readonly env: typeof process.env;
  readonly cwd?: string;
  readonly encoding?: "utf-8";
  readonly maxBuffer?: number;
  readonly timeout?: number;
  readonly killSignal?: "SIGKILL";
  readonly input?: string;
}

/** How a spawned command exited, narrowed to what this namespace reads of it. */
export interface SpawnOutcome {
  readonly status?: number | null | undefined;
  readonly error?: Error | undefined;
  readonly stdout?: string | undefined;
  readonly stderr?: string | undefined;
}

/** Outcome of a child process spawned by `captureStreams`, its two streams kept apart. */
export interface StreamCapture {
  /** The exit status, or 1 when the child never exited on its own. */
  readonly code: number;
  /** False on a spawn error or a kill by signal, where `code` is a stand-in rather than the child's answer. */
  readonly exited: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

/** Outcome of a child process spawned by `runUnchecked`, its output already sent to the terminal. */
export interface RunOutcome {
  /** The exit status, or 1 when the child never exited on its own. */
  readonly code: number;
  /** False on a spawn error or a kill by signal, where `code` is a stand-in rather than the child's answer. */
  readonly exited: boolean;
  /** The spawner's own failure, such as a missing executable or a passed deadline, when there was one. */
  readonly spawnError?: string | undefined;
}

/** Runs a command to completion; the seam this namespace's spawning helpers take. */
export type SpawnSync = (command: string, args: string[], options: SpawnOptions) => SpawnOutcome;

/** What `worktreeTracked` found: the tracked paths, no work tree at all, or a work tree git could not list, which a caller treats as unknown. @internal */
export type WorktreeListing =
  | { readonly kind: "listed"; readonly paths: string[] }
  | { readonly kind: "outside" }
  | { readonly kind: "failed"; readonly reason: string };

/** A run of lines the working tree changed, with the text `HEAD` held there. @internal */
export interface ChangedBlock {
  /** 1-indexed first line in the working tree; where `count` is 0, the line the removed ones followed. */
  line: number;
  count: number;
  old: string;
}
