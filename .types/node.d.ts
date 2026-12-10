// A stub rather than @types/node, whose globals conflict with the generated Workers runtime types and
// the DOM types.

declare interface Buffer extends Uint8Array {
  equals(other: Uint8Array): boolean;
  toString(encoding?: string): string;
}

interface NodeStdioStream {
  readonly isTTY?: boolean;
  readonly columns?: number;
  // `warden show` writes a payload with no trailing newline, which `console.log` cannot express.
  write(data: string): boolean;
}

// stdin, read a chunk at a time or to its end; `setRawMode` exists only on a terminal.
interface NodeReadStream extends NodeStdioStream, AsyncIterable<Buffer | string> {
  setRawMode?(mode: boolean): unknown;
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  off(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off(event: "end", listener: () => void): unknown;
  pause(): unknown;
  resume(): unknown;
}

declare module "node:process" {
  export const argv: string[];
  export const env: Record<string, string | undefined>;
  export const stdin: NodeReadStream;
  export const stderr: NodeStdioStream;
  export function exit(code?: number): never;

  // The object form, needed for `process.exitCode = n` — a settable property a named import
  // cannot express, since imported bindings are read-only.
  export interface Process {
    argv: string[];
    exitCode?: number;
    readonly pid: number;
    readonly stderr: NodeStdioStream;
    chdir(directory: string): void;
    kill(pid: number, signal: string | number): void;
    off(event: string, listener: () => void): void;
  }
}

declare const process: {
  exit(code?: number): never;
  cwd(): string;
  env: Record<string, string | undefined>;
  exitCode?: number;
  readonly pid: number;
  readonly execPath: string;
  readonly stdin: NodeReadStream;
  readonly stdout: NodeStdioStream;
  readonly stderr: NodeStdioStream;
  kill(pid: number, signal: string | number): void;
  once(event: string, listener: () => void): void;
  on(event: "unhandledRejection", listener: (reason: unknown) => void): void;
};

declare module "node:readline/promises" {
  interface Interface {
    question(query: string): Promise<string>;
    close(): void;
  }
  export function createInterface(options: { input: NodeStdioStream; output: NodeStdioStream }): Interface;
}

interface PathApi {
  readonly sep: string;
  readonly delimiter: string;
  resolve(...paths: string[]): string;
  dirname(path: string): string;
  join(...paths: string[]): string;
  basename(path: string, ext?: string): string;
  extname(path: string): string;
  relative(from: string, to: string): string;
  normalize(path: string): string;
}

declare module "node:path" {
  export const delimiter: string;
  export const sep: string;
  export function resolve(...paths: string[]): string;
  export function dirname(path: string): string;
  export function join(...paths: string[]): string;
  export function isAbsolute(path: string): boolean;
  export function basename(path: string, ext?: string): string;
  export function extname(path: string): string;
  export function relative(from: string, to: string): string;
  export function normalize(path: string): string;
  export function matchesGlob(path: string, pattern: string): boolean;
  /** POSIX-semantics variants, for a path that must resolve the same way on every host. */
  export const posix: PathApi;
}

declare module "node:module" {
  export function createRequire(path: string | URL): { (id: string): unknown; resolve(id: string): string; cache: Record<string, unknown> };
  export function isBuiltin(moduleName: string): boolean;
}

declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
  export function pathToFileURL(path: string): { href: string };
}

declare module "node:fs" {
  export function readFileSync(path: string): Buffer;
  export function readFileSync(path: string, encoding: "utf-8"): string;
  export function writeFileSync(path: string, data: string | Uint8Array): void;
  export function writeFileSync(path: string, data: string, encoding: "utf-8"): void;
  // The options form, for a file that must be created with a restrictive mode, or only when absent.
  export function writeFileSync(path: string, data: string, options: { encoding: "utf-8"; mode?: number; flag?: "wx" }): void;
  export function existsSync(path: string | URL): boolean;
  export function accessSync(path: string, mode?: number): void;
  export const constants: { readonly W_OK: number };
  export function chmodSync(path: string, mode: number): void;
  export function utimesSync(path: string, atime: Date | number, mtime: Date | number): void;
  export interface Stats {
    mode: number;
    size: number;
    mtimeMs: number;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }
  export function statSync(path: string): Stats;
  export function lstatSync(path: string, options: { throwIfNoEntry: false }): Stats | undefined;
  export function realpathSync(path: string): string;
  export function readlinkSync(path: string): string;
  export function mkdirSync(path: string, options?: { recursive?: boolean; mode?: number }): void;
  export function mkdtempSync(prefix: string): string;
  export function copyFileSync(src: string, dest: string): void;
  export function cpSync(
    src: string,
    dest: string,
    options?: { recursive?: boolean; verbatimSymlinks?: boolean; errorOnExist?: boolean; force?: boolean },
  ): void;
  export function renameSync(oldPath: string, newPath: string): void;
  export function symlinkSync(target: string, path: string, type?: "dir" | "file" | "junction"): void;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function rmdirSync(path: string): void;
  export function unlinkSync(path: string): void;
  export function openSync(path: string, flags: string): number;
  export function closeSync(fd: number): void;
  export function writeSync(fd: number, data: string): number;
  export interface Dirent {
    name: string;
    parentPath: string;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }
  export function readdirSync(path: string, options: { recursive?: boolean; withFileTypes: true }): Dirent[];
  export function readdirSync(path: string, options?: { recursive?: boolean }): string[];
}

declare module "node:fs/promises" {
  export interface FileHandle {
    write(buffer: Uint8Array, offset?: number): Promise<{ bytesWritten: number }>;
    read(buffer: Uint8Array, offset: number, length: number, position: number | null): Promise<{ bytesRead: number }>;
    close(): Promise<void>;
  }
  export function open(path: string, flags: string, mode?: number): Promise<FileHandle>;
}

declare module "node:child_process" {
  interface ExecSyncOptions {
    cwd?: string;
    encoding?: string;
    stdio?: string | string[];
  }
  export function execSync(command: string, options?: ExecSyncOptions): Buffer | string;
  export function execFileSync(file: string, args?: string[], options?: ExecSyncOptions): Buffer | string;
  interface SpawnSyncOptions {
    cwd?: string;
    // A numeric entry is a file descriptor the child inherits — `capture` passes the same
    // fd for both stdout and stderr to interleave them the way `cmd > log 2>&1` does.
    stdio?: string | (string | number)[];
    env?: Record<string, string | undefined>;
    encoding?: string;
    maxBuffer?: number;
    timeout?: number;
    killSignal?: string;
    input?: string;
  }
  interface SpawnSyncReturns {
    status: number | null;
    error?: Error;
    /** Present only when `stdio` captured the output and an `encoding` decoded it. */
    stdout?: string;
    stderr?: string;
  }
  /** With `stdio` left to its `"pipe"` default, an `encoding` decodes both streams. */
  export function spawnSync(
    command: string,
    args: string[],
    options: SpawnSyncOptions & { encoding: string; stdio?: undefined },
  ): SpawnSyncReturns & { stdout: string; stderr: string };
  export function spawnSync(command: string, args?: string[], options?: SpawnSyncOptions): SpawnSyncReturns;
  interface SpawnOptions {
    cwd?: string;
    stdio?: string | (string | number)[];
    detached?: boolean;
    env?: Record<string, string | undefined>;
  }
  interface Readable {
    on(event: "data", listener: (chunk: Buffer) => void): Readable;
  }
  interface Writable {
    on(event: "error", listener: (error: Error) => void): Writable;
    end(chunk?: string): Writable;
  }
  interface ChildProcess {
    readonly pid?: number;
    readonly exitCode: number | null;
    readonly signalCode: string | null;
    readonly stdin: Writable | null;
    readonly stdout: Readable | null;
    readonly stderr: Readable | null;
    on(event: "close", listener: (code: number | null) => void): ChildProcess;
    on(event: "error", listener: (error: Error) => void): ChildProcess;
    kill(signal?: string): boolean;
    unref(): void;
  }
  /** With `stdio` left to its `"pipe"` default, both streams exist. */
  export function spawn(
    command: string,
    args: string[],
    options: SpawnOptions & { stdio?: undefined },
  ): ChildProcess & { readonly stdin: Writable; readonly stdout: Readable; readonly stderr: Readable };
  export function spawn(command: string, args?: string[], options?: SpawnOptions): ChildProcess;
}

declare module "node:stream" {
  export class PassThrough implements NodeReadStream {
    isTTY?: boolean;
    readonly readableLength: number;
    write(data: string | Uint8Array): boolean;
    end(data?: string): void;
    on(event: "data", listener: (chunk: Buffer | string) => void): this;
    on(event: "end", listener: () => void): this;
    off(event: "data", listener: (chunk: Buffer | string) => void): this;
    off(event: "end", listener: () => void): this;
    pause(): this;
    resume(): this;
    [Symbol.asyncIterator](): AsyncIterator<Buffer | string>;
  }
}

declare module "node:net" {
  interface AddressInfo {
    port: number;
  }
  interface Server {
    once(event: "error", listener: (error: Error) => void): Server;
    listen(port: number, host: string, listener: () => void): Server;
    address(): AddressInfo | string | null;
    close(listener?: () => void): Server;
  }
  export function createServer(): Server;
  interface Socket {
    write(data: string): boolean;
    on(event: "data", listener: (chunk: Buffer) => void): Socket;
    on(event: "error", listener: (error: Error) => void): Socket;
    destroy(): void;
    end(data?: string): void;
  }
  export function connect(port: number, host: string, listener: () => void): Socket;
}

declare module "node:dns" {
  type LookupOptions = number | Readonly<Record<string, unknown>>;
  interface DnsPromises {
    lookup(hostname: string, options?: LookupOptions): Promise<unknown>;
  }
  interface Dns {
    readonly promises: DnsPromises;
  }
  const dns: Dns;
  export default dns;
}

declare module "node:http" {
  import type { AddressInfo, Socket } from "node:net";
  type IncomingHttpHeaders = Record<string, string | string[] | undefined>;
  interface IncomingMessage {
    statusCode?: number;
    headers: IncomingHttpHeaders;
    setEncoding(encoding: "utf8"): void;
    on(event: "data", listener: (chunk: string) => void): IncomingMessage;
    on(event: "end", listener: () => void): IncomingMessage;
  }
  interface ClientRequest {
    on(event: "upgrade", listener: (response: IncomingMessage, socket: Socket) => void): ClientRequest;
    on(event: "response", listener: (response: IncomingMessage) => void): ClientRequest;
    on(event: "timeout", listener: () => void): ClientRequest;
    on(event: "error", listener: (error: Error) => void): ClientRequest;
    destroy(error?: Error): void;
    end(): void;
  }
  interface Server {
    on(event: "upgrade", listener: (request: IncomingMessage, socket: Socket) => void): Server;
    listen(port: number, host: string, listener: () => void): Server;
    address(): AddressInfo | string | null;
    close(): Server;
    closeAllConnections(): void;
  }
  export function request(url: URL, options: { headers?: Record<string, string>; timeout?: number }): ClientRequest;
  export function createServer(): Server;
}

declare module "node:https" {
  export { request } from "node:http";
}

declare module "node:crypto" {
  interface Hash {
    update(data: string | Uint8Array): Hash;
    digest(encoding: "hex"): string;
    digest(): Uint8Array;
  }
  export function createHash(algorithm: string): Hash;
}

declare module "node:os" {
  export function tmpdir(): string;
  export function homedir(): string;
  export function hostname(): string;
}

declare module "node:vm" {
  export interface CreateContextOptions {
    codeGeneration?: { strings?: boolean; wasm?: boolean };
    microtaskMode?: "afterEvaluate";
  }
  export function createContext<T extends object>(sandbox: T, options?: CreateContextOptions): T;
  export class Script {
    constructor(code: string, options?: { filename?: string });
    runInContext(context: object, options?: { timeout?: number }): unknown;
  }
}
