---
title: The CLI Toolkit
description: "Typed, hierarchical commands with declared flags, plus the process, PATH, JSONC-editing and scoped-logging primitives forge's own scripts run on."
audience: consumer
---

# `@y-core/forge/tooling/cli`

A command-line tool here is **data, not registration**: you build a tree of command values, hand the root to `execute`, and it does the parsing,
the `--help`, the argument validation and the error reporting. Flags are declared once in a typed record, so a handler reads `flags.profile` as a
`string` with no cast and no runtime shape check.

This README is for a developer who writes a build script, a `bin` entry, or anything else that reads a terminal's arguments.

```ts
import { addCommand, createCommand, execute, requireTools, run, createScopedLogger } from "@y-core/forge/tooling/cli";
```

> **Node.js / Bun only.** `execute` reads `node:process`, and the process primitives use `node:child_process`, `node:fs` and `node:path`. **Do not
> import this namespace into a Cloudflare Worker or a client bundle** ([`NAMESPACES.md`][n-5g] §5g).

> The decisions behind the surface are [`BUILD_TOOLING.md`][bt] §1's.

---

## Getting started

The common case is a root command, a sub-command and one `execute` call. The root's `persistent` flag is inherited by every descendant, which
is how a tool declares `--verbose` once.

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
    // flags.profile : string   (has a default → never undefined)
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

```bash
forge-build wasm --profile dev --verbose
forge-build wasm --help        # sub-command help
forge-build                    # a group command with no handler prints its own help
forge-build wsam               # Unknown command "wsam" for "forge-build". Did you mean "wasm"?
```

**A handler's `flags` type covers the command's own flags only.** The inherited `--verbose` reaches `wasm` at run time, but reading
`flags.verbose` there does not typecheck. Declare the flag on the command that reads it.

`addCommand(parent, child)` mutates `parent` and throws on a duplicate sibling name, so a tree cannot hold two commands answering to one word. A
leaf with no `run` is a `missing-command` error; a branch with no `run` prints its help.

The third handler argument is the **context**. It is optional, and a handler that only spawns things can ignore it:

- `ctx.io` is the `stdout`, `stderr` and `exit` sink.
- `ctx.out` and `ctx.err` are stylers resolved separately for each stream, so `tool > log.txt` stays plain on the file and colored on the
  terminal. `--no-color` and `--color=<when>` set both on any command, and never reach its flags.
- `ctx.width` is the number of columns available on stdout.

---

## Adding your own commands to `forge`

To add an app's verbs under the `forge` bin, export them as `commands` from `config/commands.config.ts`. `defineCommands` types that export, and
`forge` attaches each command under its own root after its first-party commands, so `forge seed` runs the command below:

```ts
// config/commands.config.ts
import { createCommand, defineCommands } from "@y-core/forge/tooling/cli";

const seed = createCommand({
  name: "seed",
  description: "Load the demo fixtures into the local database",
  args: { kind: "none" },
  run: () => {
    console.log("seeded");
  },
});

export const commands = defineCommands([seed]);
```

A command whose name a first-party command already uses throws when `forge` starts, as any duplicate sibling does.

---

## Declaring flags

A flag's **long name is its key** in the record; `short` is the optional one-letter alias. There is no `long` field. The type a handler reads
is inferred from the declaration, so choose the declaration by what the handler needs. A boolean flag reads `false` when it was not passed. A
string flag reads `undefined` unless you give it a `default` or mark it `required`, and a run that omits a `required` flag throws `missing-value`.
Mark a flag `multiple: true as const` to collect every occurrence into an array, and `persistent: true` to let every descendant command inherit it.

On the command line, the forms the parser accepts:

| Form | Meaning |
| --- | --- |
| `--name value`, `-n value` | String flag taking the next element. An element that is a flag, or a bare `-`, is refused rather than swallowed; a negative number such as `-5` is taken as the value. |
| `--name=value`, `-n=value` | String flag with an inline value. |
| `--flag`, `-f` | Boolean flag set to `true`. |
| `--flag=false`, `--flag=0`, `--flag=no`, `--flag=off` | Boolean flag set to `false`. `true`, `1`, `yes` and `on` set it to `true`, in any letter case; any other inline value is refused, so a typo never reads as `--yes`. |
| `-abc`, `-ab=cd` | A cluster, expanded to `-a -b -c` and `-a -b=cd`. `-=cd`, which names no flag, is refused. |
| `--` | Stops flag parsing; every later element is a positional. |
| `-`, `-5` | Positionals — stdin by convention, and a negative number through the tokenizer's digit guard. |

**Repeating a flag that is not `multiple` is refused, not last-wins**, and the error quotes the values that would have been dropped; a repeated
boolean, such as `--yes --yes=false`, is refused the same way. An unknown long
flag is refused with the nearest known name offered; an unknown short flag is refused without a guess, because with one-letter names every other
short is one edit away.

To drive the parser without `execute`, call `parseArgs` with a command's `collectFlags`. `collectFlags` merges the command's own flags with its
ancestors' persistent ones. For tokens rather than a resolved record, call `tokenize`.

---

## Validating positional arguments

Declare `args` and `execute` enforces the count before your handler runs, so a handler never opens with a length check:

```ts
import { createCommand } from "@y-core/forge/tooling/cli";

createCommand({ name: "copy", args: { kind: "exact", count: 2 }, run: ([from, to]) => {} });
```

`{ kind: "none" }` is the default and takes no arguments. `exact` takes a `count`, `min` and `max` take one bound each, and `range` takes both. A
mismatch throws `invalid-args`, and the error names the command, the rule and the count it got.

---

## Reporting a failure

Throw a `CliError` from a handler and `execute` prints `Error: <message>` to stderr and exits 1. **The `kind` is the classification, never an exit
code.** Every failure is exit 1, and a user-facing message never carries a stack trace.

`CliErrorKind` names the kinds. The framework throws every kind but `external`, which is yours: throw it when a program your command ran —
`wrangler`, say — failed, or answered in a shape your command cannot read. Any non-`CliError` throw still reaches stderr as `Error: <message>` and
still exits 1, so a thrown `Error` from a spawned tool is never silently swallowed.

---

## Running other programs

Choose the primitive by what you do with the outcome:

| You want to | Reach for |
| --- | --- |
| Run a tool, let its output reach the terminal, and abort the script on failure | `run` |
| Run a tool, let its output reach the terminal, and read the exit status rather than abort | `runUnchecked` |
| Run a tool, keep its output, and report the failure rather than abort | `capture` |
| Run a tool and read stdout and stderr separately, e.g. to parse JSON from stdout | `captureStreams` |
| Assert several tools up front, each with its own install hint | `requireTools` |
| Ask whether an executable is on `PATH` | `hasTool` |
| Ask whether the thing a tool needs is there | `isCommandRunnable` |
| Make `node_modules/.bin` resolvable to everything you spawn afterwards | `insertPath` |

[`proc.ts`](./proc.ts) owns each signature and the options it takes.

```ts
import { capture } from "@y-core/forge/tooling/cli";

const { code, output, ms } = capture("bun", ["fmt", "--check", "src/"], { cwd: repoRoot });
if (code !== 0) console.error(output.trimEnd().split("\n").slice(-20).join("\n"));
```

`capture` interleaves both streams, so `output` matches what `cmd > log 2>&1` would have written. A spawn failure appends its own error message to
`output`, so the capture is never empty. `capture` ignores `stdin`, so a captured process never blocks waiting on a terminal.

`run`, `runUnchecked`, `capture` and `captureStreams` take `timeoutMs`. When it is set, the child is killed with `SIGKILL` at the deadline and
reported as a non-zero exit. Without it, no deadline applies, because gate steps can run long. `runUnchecked` and `captureStreams` also report
`exited: false` for a child that was killed or never started. A caller that reads a specific exit code as an answer can then tell a real exit
from a kill or a failed start.

**Probe for the thing, not for the CLI that uses it.** `hasTool` runs `<cmd> --version`, which passes vacuously when the CLI is installed but the
browser, the service or the credential it needs is not. That case needs a probe command of its own, and `isCommandRunnable` runs it:

```ts
import { isCommandRunnable } from "@y-core/forge/tooling/cli";

if (!isCommandRunnable("docker", ["compose", "ps", "--status=running", "--quiet"])) {
  throw new Error("no running container — docker compose up -d");
}
```

`requireTools` checks the tools in insertion order and throws `<cmd> not found — <hint>` on the first missing one. The hint is quoted verbatim, and
`execute` reports it and exits 1. `insertPath` is idempotent, and it does nothing when the directory is empty, absent, or already on `PATH`.

---

## Writing to the terminal

`createScopedLogger(scope)` prefixes every line with `[scope]`: `info` and `done` write to stdout, `warn` writes to stderr. When a progress line is
redirected to a log file, the split leaves the warning on the terminal.

```ts
import { createScopedLogger } from "@y-core/forge/tooling/cli";

const log = createScopedLogger("build");
log.info("compiling…");
log.warn("optional tool missing, skipping");
log.done("done");
```

`execute` renders help text. A tool that prints help somewhere else can call `formatHelp(command, { width, style })` and `formatUsage(command)`.
The **Flags** block lists inherited persistent flags alongside the command's own.

**Pin `width` in a test.** `execute` renders help at `ctx.width`, the terminal's columns, so an exact-match assertion on the help it prints
drifts with the window. Assert on `formatHelp` with a stated `width`; without one it falls back to `DEFAULT_WIDTH` from
[`@y-core/forge/tooling/term`][term-readme].

---

## Confirming a destructive action

`confirm` asks `Continue? [y/N]` and returns a `Promise<void>`. Any answer but `y` throws `invalid-args`, so a declined run aborts rather than
falling through.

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

The options form a sentence. `verb` and `what` complete `About to <verb> <what>`, and `detail` lists the things affected after a colon.
`consequence` is the one line that says why the action cannot be taken back. The refusal reuses each one verbatim, so write them to read in both.

**A non-interactive run is refused, not assumed.** With no TTY and no `yes`, `confirm` throws an error that names the verb, the object and the
consequence, and says that `--yes` is how to mean it. A CI job therefore cannot silently take a destructive path. To drive the prompt from a
test, pass `input`, `output`, `interactive` and `print`.

---

## Reading a secret value

`readSecretInput` reads one value without echoing it. At a terminal it writes `prompt` to stderr, reads keystrokes in raw mode until Enter, and
drops control bytes and escape sequences from what was typed; piped in, it reads stdin to its end, drops one trailing newline, and prints nothing.

```ts
import { readSecretInput } from "@y-core/forge/tooling/cli";

const token = await readSecretInput({ prompt: "API token: " });
```

**Ctrl-C, or input ending before Enter, throws `invalid-args`** ("Canceled; nothing was written."), so a command that writes the value never
runs on a half-typed one. A terminal that cannot turn echo off is refused, naming the pipe as the way in. Raw mode is switched off on every exit,
and a `SIGTERM` or `SIGHUP` during the read is re-raised once it is. To drive it from a test, pass `input`, `output` and `signals`.

---

## Finding the application root

`resolveAppRoot(explicit?)` returns the directory that a consuming application lives in. If you pass a directory, it returns that one. Otherwise
it returns everything before the first `node_modules` segment of forge's own module path. When forge is not installed under one, it **throws**
an error that names the fix, rather than guessing.

```ts
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveAppRoot } from "@y-core/forge/tooling/cli";

const consumerRoot = resolveAppRoot();
// Inside forge itself there is no `node_modules` above this file, so the root is stated:
const forgeRoot = resolveAppRoot(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
```

**Nothing here walks the disk looking for a marker file.** A root is stated or derived, never discovered ([`BUILD_TOOLING.md`][bt-2h] §2h). Call
`findInstalledAppRoot()` instead when an uninstalled forge should yield `undefined` rather than throw.

---

## Editing a JSONC file in place

A Worker config is JSONC, with comments and trailing commas, and a rewrite through `JSON.parse`/`stringify` destroys both. `applyJsoncEdits` splices
the bytes each edit names and leaves every other byte alone.

```ts
import { applyJsoncEdits, countComments } from "@y-core/forge/tooling/cli";

const result = applyJsoncEdits(source, [{ path: ["vars", "LOG_LEVEL"], value: "debug" }]);
if (!result.ok) console.error(result.error.message); // carries the `path` that failed
```

A `path` is object keys and array indices, outermost first. A missing final key is **inserted** at the right indent. A missing parent key or array
slot is refused as an error. A value replaces only its own kind: an array replaces an array, an object an object, and a single value a single
value. Any other replacement comes back as a [`Result`][result-readme] error, such as an array written over an object. A missing key may take any
value. The error message renders the path as a reader would point at it, `kv_namespaces[0].id`.

`parseJsoncTree` is the span tree beneath `applyJsoncEdits`, and `stripJsonc` yields text that `JSON.parse` accepts. `countComments` gives the
number a tool reports when a write would have destroyed the comments.

---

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

`exit` is typed `never`, so throwing from it is how a test observes a failure path without ending the run. The parser and help functions beneath
`execute` are pure, so a test can assert on them directly.

---

## Gotchas

**`multiple: true` needs `as const` in a flag table.** Written `{ type: "string" as const, multiple: true }`, the field widens to `boolean`, the
conditional type stops matching `{ multiple: true }`, and the flag silently infers `string | undefined` instead of `string[]`.

**A flag with neither `default`, `required` nor `multiple` can be absent.** Its type, `string | undefined`, says so. There is no runtime fallback
to `""`.

**`--help` is answered before flags are parsed**, so a command with a `required` flag still prints its help rather than refusing.

**`run` throws and `capture` does not.** A step runner built on `run` unwinds on the first failing tool rather than reporting it.

---

## See also

- [`BUILD_TOOLING.md`][bt-2h] §2h — where a root comes from.
- [`@y-core/forge/tooling/term`][term-readme] — the terminal primitives help text and color are rendered with.
- [`@y-core/forge/tooling/gate`][gate-readme] — the verification gate built on this framework.
- [`@y-core/forge/result`][result-readme] — the `Result` shape the JSONC functions return.

[bt]: ../../../docs/BUILD_TOOLING.md
[bt-2h]: ../../../docs/BUILD_TOOLING.md#2h-roots-are-stated-or-derived-never-discovered
[gate-readme]: ../gate/README.md
[n-5g]: ../../../docs/NAMESPACES.md#5g-tooling--where-a-developer-facing-tool-belongs
[result-readme]: ../../result/README.md
[term-readme]: ../term/README.md
