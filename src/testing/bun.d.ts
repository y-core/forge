// Module declarations rather than bun-types, which puts `Bun` and node's globals into scope over the Workers ones, and whose
// `expect(actual?: never)` overload beats an any-typed value, so `expect(await response.json()).toEqual(…)` fails to typecheck.

declare module "bun:test" {
  type AnyFn = (...args: any[]) => any;

  export interface Mock<T extends AnyFn = AnyFn> {
    (...args: Parameters<T>): ReturnType<T>;
    mock: { calls: Parameters<T>[]; contexts: ThisParameterType<T>[]; results: { type: "return" | "throw"; value: ReturnType<T> }[] };
    mockImplementation(fn: T): this;
    mockReturnValue(value: ReturnType<T>): this;
    mockReturnValueOnce(value: ReturnType<T>): this;
    mockResolvedValue(value: Awaited<ReturnType<T>>): this;
    mockResolvedValueOnce(value: Awaited<ReturnType<T>>): this;
    mockRejectedValue(value: unknown): this;
    mockClear(): this;
    mockReset(): this;
    mockRestore(): void;
  }

  export const mock: { <T extends AnyFn>(fn?: T): Mock<T>; module(id: string, factory: () => any): void | Promise<void>; restore(): void };

  export function spyOn<T extends object, K extends keyof T>(object: T, method: K): Mock<T[K] extends AnyFn ? T[K] : AnyFn>;

  export namespace jest {
    function fn<T extends AnyFn>(fn?: T): Mock<T>;
    function useFakeTimers(): typeof jest;
    function useRealTimers(): typeof jest;
    function advanceTimersByTime(milliseconds: number): typeof jest;
  }

  interface AsymmetricMatchers {
    any(constructor: AnyFn | (new (...args: any[]) => any)): any;
    anything(): any;
    arrayContaining(values: readonly unknown[]): any;
    objectContaining(value: object): any;
    stringContaining(value: string): any;
    stringMatching(pattern: string | RegExp): any;
    closeTo(value: number, digits?: number): any;
  }

  export interface Expect extends AsymmetricMatchers {
    <T = unknown>(value?: T, message?: string): any;
    not: Omit<AsymmetricMatchers, "any" | "anything">;
    assertions(count: number): void;
    hasAssertions(): void;
    unreachable(message?: string | Error): never;
  }

  export const expect: Expect;

  type TestFn = () => void | Promise<void>;
  // Each cell's type is the union of that cell across every row, as bun-types' `Flatten` builds it, so a callback may name fewer cells than a row holds.
  type Cells<Row extends readonly unknown[], Every extends Row = Row> = { [Cell in keyof Row]: Every[Cell] };
  export interface Test<Args extends readonly unknown[] = []> {
    (name: string, fn: (...args: Args) => void | Promise<void>, timeout?: number): void;
    only: Test<Args>;
    skip: ((name: string) => void) & Test<Args>;
    todo: ((name: string) => void) & Test<Args>;
    failing: Test<Args>;
    if(condition: boolean): Test<Args>;
    skipIf(condition: boolean): Test<Args>;
    each<Row extends readonly [unknown, ...unknown[]]>(table: readonly Row[]): Test<Cells<[...Row]>>;
    each<Row extends readonly unknown[]>(table: readonly Row[]): Test<Cells<[...Row]>>;
    each<const Row>(table: readonly Row[]): Test<[Row]>;
  }

  export interface Describe<Args extends readonly unknown[] = []> {
    (name: string, fn: (...args: Args) => void): void;
    only: Describe<Args>;
    skip: ((name: string | number) => void) & Describe<Args>;
    todo: ((name: string | number) => void) & Describe<Args>;
    if(condition: boolean): Describe<Args>;
    skipIf(condition: boolean): Describe<Args>;
    each<Row extends readonly [unknown, ...unknown[]]>(table: readonly Row[]): Describe<Cells<[...Row]>>;
    each<Row extends readonly unknown[]>(table: readonly Row[]): Describe<Cells<[...Row]>>;
    each<const Row>(table: readonly Row[]): Describe<[Row]>;
  }

  export const describe: Describe;
  export const it: Test;
  export const test: Test;
  export function setSystemTime(time?: Date | number): void;
  export function beforeAll(fn: TestFn, timeout?: number): void;
  export function afterAll(fn: TestFn, timeout?: number): void;
  export function beforeEach(fn: TestFn, timeout?: number): void;
  export function afterEach(fn: TestFn, timeout?: number): void;
}

declare module "bun:sqlite" {
  type TypedArray =
    | Uint8Array
    | Uint8ClampedArray
    | Uint16Array
    | Uint32Array
    | Int8Array
    | Int16Array
    | Int32Array
    | BigUint64Array
    | BigInt64Array
    | Float32Array
    | Float64Array;

  export type SQLQueryBindings =
    | string
    | bigint
    | TypedArray
    | number
    | boolean
    | null
    | Record<string, string | bigint | TypedArray | number | boolean | null>;

  export interface Changes {
    changes: number;
    lastInsertRowid: number | bigint;
  }

  export interface DatabaseOptions {
    readonly?: boolean;
    create?: boolean;
    readwrite?: boolean;
    safeIntegers?: boolean;
    strict?: boolean;
  }

  export class Statement<ReturnType = unknown, ParamsType extends SQLQueryBindings[] = any[]> {
    readonly columnNames: string[];
    all(...params: ParamsType): ReturnType[];
    get(...params: ParamsType): ReturnType | null;
    run(...params: ParamsType): Changes;
    finalize(): void;
  }

  export class Database {
    constructor(filename?: string, options?: number | DatabaseOptions);
    run<ParamsType extends SQLQueryBindings[]>(sql: string, ...bindings: ParamsType[]): Changes;
    exec<ParamsType extends SQLQueryBindings[]>(sql: string, ...bindings: ParamsType[]): Changes;
    query<ReturnType, ParamsType extends SQLQueryBindings | SQLQueryBindings[]>(
      sql: string,
    ): Statement<ReturnType, ParamsType extends any[] ? ParamsType : [ParamsType]>;
    prepare<ReturnType, ParamsType extends SQLQueryBindings | SQLQueryBindings[]>(
      sql: string,
      params?: ParamsType,
    ): Statement<ReturnType, ParamsType extends any[] ? ParamsType : [ParamsType]>;
    transaction<A extends any[], T>(
      insideTransaction: (...args: A) => T,
    ): { (...args: A): T; deferred: (...args: A) => T; immediate: (...args: A) => T; exclusive: (...args: A) => T };
    serialize(): Uint8Array;
    static deserialize(data: Uint8Array, options?: { readonly?: boolean; strict?: boolean }): Database;
    close(throwOnError?: boolean): void;
  }
}

// Functions and methods only, never a `const` or a property, so an app that keeps bun-types merges these with its declarations.
declare module "bun" {
  interface BunFile {
    exists(): Promise<boolean>;
    text(): Promise<string>;
    arrayBuffer(): Promise<ArrayBuffer>;
  }

  function file(path: string | URL): BunFile;
  function write(destination: string | URL, input: string | Uint8Array | ArrayBufferLike): Promise<number>;
  function spawnSync(
    cmd: readonly string[],
    options?: { cwd?: string; env?: Record<string, string | undefined> },
  ): { stdout: { toString(): string }; exitCode: number };

  function sleep(ms: number | Date): Promise<void>;
  function fileURLToPath(url: URL | string): string;
  function inspect(value: unknown, options?: { colors?: boolean; depth?: number; sorted?: boolean }): string;
  function spawn<const Out extends "pipe" | "inherit" | "ignore" = "pipe", const Err extends "pipe" | "inherit" | "ignore" = "inherit">(
    cmd: readonly string[],
    options?: { cwd?: string; env?: Record<string, string | undefined>; stdout?: Out; stderr?: Err },
  ): {
    readonly pid: number;
    readonly exited: Promise<number>;
    readonly exitCode: number | null;
    readonly stdout: Out extends "pipe" ? ReadableStream<Uint8Array> : undefined;
    readonly stderr: Err extends "pipe" ? ReadableStream<Uint8Array> : undefined;
    kill(signal?: number | string): void;
  };
  function build(config: {
    entrypoints: string[];
    outdir?: string;
    target?: "browser" | "bun" | "node";
    format?: "esm" | "cjs" | "iife";
    conditions?: string | string[];
    define?: Record<string, string>;
    external?: string[];
    minify?: boolean;
    splitting?: boolean;
    sourcemap?: "none" | "linked" | "inline" | "external";
  }): Promise<{
    readonly success: boolean;
    readonly outputs: readonly (Blob & { readonly path: string; readonly kind: string })[];
    readonly logs: readonly { readonly message: string; readonly level: string }[];
  }>;
  namespace JSONC {
    function parse(input: string): unknown;
  }
  namespace TOML {
    function parse(input: string): object;
  }
}
