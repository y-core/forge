import { spawn } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const forgeRoot = fileURLToPath(new URL("../..", import.meta.url));
const forgeBin = join(forgeRoot, "src", "tooling", "root", "bin.ts");

/** What a finished command leaves for an assertion. */
export interface CliRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const MEMORY_WARNING = /^.*\bcgroup working set is at least \d+% of the memory limit \(.*(?:\n|$)/gm;

/** `stderr` without the lines workerd writes when its container nears the memory limit, which say nothing of the command that ran. */
export function dropMemoryWarnings(stderr: string): string {
  return stderr.replace(MEMORY_WARNING, "");
}

interface CollectOptions {
  readonly env?: Record<string, string | undefined>;
  /** Kills the command once this long has passed, so the run answers a failing code instead of hanging the spec. */
  readonly timeoutMs?: number;
}

/** Runs `command` from `cwd` to its end, with its exit code, 1 when a signal ended it. */
export function collectCommandOutput(command: string, args: readonly string[], cwd: string, options: CollectOptions = {}): Promise<CliRun> {
  const child = spawn(command, [...args], { cwd, env: options.env ?? process.env });
  const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => child.kill(), options.timeoutMs);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf-8")));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf-8")));
  return new Promise((resolve) =>
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    }),
  );
}

/** Runs the installed `wrangler` from `cwd` under `node`, with metrics off. */
export function runWrangler(args: readonly string[], cwd: string): Promise<CliRun> {
  // `node`, never `process.execPath`: under `bun test` that is bun, which the CLI refuses. Resolved
  // through the package, never `bunx`, which on a cold cache or against a racing install dies mid-copy.
  const cli = fileURLToPath(new URL("./bin/wrangler.js", import.meta.resolve("wrangler/package.json")));
  return collectCommandOutput("node", [cli, ...args], cwd, { env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
}

/** Runs `forge db` against the app at `root`, from forge's own checkout, leaving workerd's memory warnings out of its stderr. */
export async function runForgeDb(root: string, args: readonly string[]): Promise<CliRun> {
  const ran = await collectCommandOutput("bun", ["run", forgeBin, "db", ...args, "--root", root], forgeRoot);
  return { ...ran, stderr: dropMemoryWarnings(ran.stderr) };
}
