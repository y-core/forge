---
title: The CLI Toolkit
description: "Typed, hierarchical commands with declared flags, plus the process, PATH, JSONC-editing and scoped-logging primitives forge's own scripts run on."
audience: consumer
---

# `@y-core/forge/tooling/cli`

Build a command-line tool as a tree of command values and hand the root to `execute`, which parses, validates, prints `--help` and reports errors.
Flags are declared once in a typed record, so a handler reads `flags.profile` as a `string` with no cast. It runs on Node.js or Bun only, never in a
Worker or a client bundle ([`NAMESPACES.md`][n-5g] §5g).

```ts
import { addCommand, createCommand, execute, requireTools, run, createScopedLogger } from "@y-core/forge/tooling/cli";
```

## Getting started

A root's `persistent` flag reaches every descendant, so a tool declares `--verbose` once:

```ts
import { addCommand, createCommand, execute, requireTools, run, createScopedLogger } from "@y-core/forge/tooling/cli";

const root = createCommand({
  name: "forge-build",
  description: "Build the forge project",
  flags: { verbose: { type: "boolean", short: "v", description: "Verbose output", persistent: true } },
});

const wasm = createCommand({
  name: "wasm",
  description: "Compile the Rust kernel to WASM",
  args: { kind: "none" },
  flags: { profile: { type: "string", short: "p", description: "Cargo profile", default: "release" } },
  run: async (args, flags, ctx) => {
    const log = createScopedLogger("wasm");
    requireTools({ cargo: "install Rust — https://rustup.rs", "wasm-opt": "npm i -g binaryen" });
    log.info(`building with profile=${flags.profile}`);
    run("cargo", ["build", "--profile", flags.profile]);
    log.done("build complete");
  },
});

addCommand(root, wasm);
await execute(root); // reads process.argv.slice(2)
```

**A handler's `flags` type covers the command's own flags only.** The inherited `--verbose` reaches `wasm` at run time, but `flags.verbose` does not
typecheck there: declare the flag on the command that reads it.

The third handler argument is the context: `ctx.io` is the output and exit sink, `ctx.out` and `ctx.err` are stylers for each stream, and
`ctx.width` is the columns available on stdout. `createScopedLogger(scope)` prefixes each line with `[scope]`, writing `warn` to stderr and the rest
to stdout.

## Adding your own commands to `forge`

Export an app's verbs as `commands` from `config/commands.config.ts`, and `forge` attaches each under its root, so `forge seed` runs this one:

```ts
// config/commands.config.ts
import { createCommand, defineCommands } from "@y-core/forge/tooling/cli";

const seed = createCommand({
  name: "seed",
  run: () => console.log("seeded"),
});

export const commands = defineCommands([seed]);
```

## Declaring flags and arguments

A flag's long name is its key in the record, and `short` is its one-letter alias. A boolean reads `false` when absent; a string reads `undefined`
unless it has a `default` or is `required`. Mark a flag `multiple: true as const` to collect every occurrence into an array; without `as const` it
types as `string | undefined`.

Declare `args`, such as `{ kind: "exact", count: 2 }`, and `execute` checks the count before your handler runs. `{ kind: "none" }` is the default;
`min`, `max` and `range` take their bounds.

## Reporting a failure

Throw a `CliError` from a handler and `execute` prints `Error: <message>` to stderr and exits 1; any other throw exits 1 the same way. The `kind`
classifies the failure, never the exit code ([`BUILD_TOOLING.md`][bt-1c] §1c). Throw kind `external` when a program your command ran failed or
answered in a shape it cannot read.

## Running other programs

Choose the primitive by what you do with the outcome; [`proc.ts`](./proc.ts) owns each signature:

| You want to | Reach for |
| --- | --- |
| Run a tool with its output on the terminal, and abort on failure, or read the exit status instead | `run`, `runUnchecked` |
| Run a tool, keep its output, and report the failure rather than abort | `capture` |
| Read stdout and stderr separately, as to parse JSON from stdout | `captureStreams` |
| Assert several tools up front, each with an install hint | `requireTools` |
| Ask whether an executable is on `PATH`, or whether a probe command succeeds | `hasTool`, `isCommandRunnable` |
| Make `node_modules/.bin` resolvable to everything spawned afterwards | `insertPath` |

`capture("bun", ["fmt", "--check", "src/"], { cwd })` returns `{ code, output, ms }`, both streams interleaved in `output`. Pass `timeoutMs` for a
deadline; without it none applies. **Probe for the thing, not for the CLI that uses it**: `hasTool` passes when the CLI is installed but its
browser, service or credential is not. Run a real probe instead, such as
`isCommandRunnable("docker", ["compose", "ps", "--status=running", "--quiet"])`.

## Confirming a destructive action

`confirm` asks `Continue? [y/N]`, and any answer but `y` throws, so a declined run aborts:

```ts
import { confirm } from "@y-core/forge/tooling/cli";

await confirm({
  verb: "reset",
  what: `${database} (local)`,
  consequence: "Its local state files are removed and nothing here restores them.",
  yes: flags.yes,
  cancelMessage: "Reset canceled; the database is unchanged.",
});
```

`verb` and `what` complete `About to <verb> <what>`, and `consequence` says why the action cannot be taken back. With no TTY and no `yes`, it
throws.

## Reading a secret value

`await readSecretInput({ prompt: "API token: " })` reads one value without echoing it, from the terminal or from a pipe. Ctrl-C, or input ending
before Enter, throws, so a command never writes a half-typed value.

## Finding the application root

`resolveAppRoot(explicit?)` returns the directory you pass, or the one above forge's `node_modules` segment, and throws when forge is not installed
under one. `findInstalledAppRoot()` returns `undefined` instead.

## Editing a JSONC file in place

`applyJsoncEdits` splices the bytes each edit names and keeps every comment and trailing comma:

```ts
import { applyJsoncEdits, countComments } from "@y-core/forge/tooling/cli";

const result = applyJsoncEdits(source, [{ path: ["vars", "LOG_LEVEL"], value: "debug" }]);
if (!result.ok) console.error(result.error.message); // carries the `path` that failed
```

A `path` is object keys and array indices, outermost first. A missing final key is inserted; a missing parent is a [`Result`][result-readme] error.
`stripJsonc` yields text `JSON.parse` accepts.

## Testing a command

Pass an explicit `argv` and a fake `CliIO`, and nothing touches the real console or process:

```ts
import { execute, type CliIO } from "@y-core/forge/tooling/cli";

const out: string[] = [];
const err: string[] = [];
const io: CliIO = {
  stdout: (m) => out.push(m),
  stderr: (m) => err.push(m),
  exit: ((code: number) => {
    throw new Error(`exit ${code}`);
  }) as CliIO["exit"],
};

await execute(root, ["wasm", "--profile", "dev"], io);
```

**Pin `width` in a test.** `execute` renders help at the terminal's width, so assert on `formatHelp(command, { width })` instead. Its terminal
primitives are [`@y-core/forge/tooling/term`][term-readme]'s.

## Gotchas

- **`--help` is answered before flags are parsed**, so a command with a `required` flag still prints its help.

## See also

- [`BUILD_TOOLING.md`][bt] §1 — the decisions behind this surface
- [`@y-core/forge/tooling/gate`][gate-readme] — the verification gate built on this framework

[bt]: ../../../docs/BUILD_TOOLING.md#1-decisions-behind-the-toolingcli-namespace
[bt-1c]: ../../../docs/BUILD_TOOLING.md#1c-errors-carry-a-kind-not-an-exit-code
[gate-readme]: ../gate/README.md
[n-5g]: ../../../docs/NAMESPACES.md#5g-tooling--where-a-developer-facing-tool-belongs
[result-readme]: ../../result/README.md
[term-readme]: ../term/README.md
