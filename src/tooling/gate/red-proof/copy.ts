import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join, relative, resolve } from "node:path";
import { env, exit } from "node:process";

import { resolveAppRoot } from "../../cli/app-root";
import { createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import type { Command } from "../../cli/types";
import { worktreeCopyFiles } from "../../cli/worktree";
import { runGroup } from "./run";
import { withScratch } from "./scratch";
import type { CopyProof } from "./types";

const OUTPUT_TAIL = 40;

const RED_PROOF_FLAGS = {
  file: { type: "string", required: true, description: "The source file to take code out of, relative to the root" },
  remove: { type: "string", required: true, description: "The exact code to remove, which the file holds once" },
  root: { type: "string", description: "Repository root (default: the app forge is installed into)" },
} as const;

function copyTree(root: string, tree: string, files: readonly string[]): void {
  for (const file of files) cpSync(join(root, file), join(tree, file), { recursive: true, verbatimSymlinks: true });
  symlinkSync(join(root, "node_modules"), join(tree, "node_modules"), "dir");
}

function takeOut(root: string, files: readonly string[], file: string, code: string): { path: string; altered: string } {
  const path = relative(root, resolve(root, file));
  if (path.startsWith("..")) throw new CliError("invalid-args", `--file ${file} lies outside ${root}`);
  if (!existsSync(join(root, path))) throw new CliError("invalid-args", `--file ${file} does not exist`);
  // The copy links to the real modules, and may link elsewhere, so a write through a link would leave it.
  if (!files.includes(path)) throw new CliError("invalid-args", `--file ${file} is not in the copy: git ignores it, or it lies under a link`);
  if (lstatSync(join(root, path), { throwIfNoEntry: false })?.isSymbolicLink())
    throw new CliError("invalid-args", `--file ${file} is a link — name the file it points to`);
  const parts = code === "" ? [] : readFileSync(join(root, path), "utf-8").split(code);
  if (parts.length === 2) return { path, altered: parts.join("") };
  const count = Math.max(0, parts.length - 1);
  throw new CliError("invalid-args", `--remove must quote code ${file} holds exactly once, and it holds it ${count} times`);
}

/** Runs `argv` in a copy of the working tree at `at`, first whole and then without `code`; the copy is gone when it returns. @internal */
export async function proveOnCopy(at: string, removal: { file: string; code: string }, argv: readonly [string, ...string[]]): Promise<CopyProof> {
  const root = resolve(at);
  const files = worktreeCopyFiles(root);
  if (files === undefined) throw new CliError("external", `git ls-files failed in ${root} — forge red-proof copies a git working tree`);
  const { path, altered } = takeOut(root, files, removal.file, removal.code);
  return withScratch(async (dir, signal): Promise<CopyProof> => {
    const [tree, temp] = [join(dir, "tree"), join(dir, "tmp")];
    mkdirSync(temp, { recursive: true });
    copyTree(root, tree, files);
    const run = (): Promise<{ code: number | null; output: string }> =>
      runGroup(argv, {
        cwd: tree,
        env: { ...env, TMPDIR: temp, PATH: [join(root, "node_modules", ".bin"), env.PATH ?? ""].join(delimiter) },
        signal,
      });
    const whole = await run();
    if (whole.code !== 0) return { verdict: "broken", output: whole.output };
    writeFileSync(join(tree, path), altered);
    const without = await run();
    if (without.code === null) return { verdict: "killed", output: without.output };
    return { verdict: without.code === 0 ? "survived" : "caught", output: without.output };
  });
}

/** Builds the `forge red-proof` command, which proves a test fails without a piece of code, on a copy it always removes. @internal */
export function createRedProofCommand(root?: string): Command<typeof RED_PROOF_FLAGS> {
  return createCommand({
    name: "red-proof",
    description: "Prove that a test command fails once a piece of code is removed, on a copy: --file <path> --remove '<code>' -- <test command>",
    flags: RED_PROOF_FLAGS,
    args: { kind: "min", min: 1 },
    async run(args, flags, ctx) {
      const quit: (code: number) => never = ctx?.io.exit ?? exit;
      const argv = args as [string, ...string[]];
      const { verdict, output } = await proveOnCopy(resolveAppRoot(flags.root ?? root), { file: flags.file, code: flags.remove }, argv);
      console.log(output.trimEnd().split("\n").slice(-OUTPUT_TAIL).join("\n"));
      const command = `\`${argv.join(" ")}\``;
      if (verdict === "caught") {
        console.log(`✓ red proof: ${command} passes, and fails without the code — check above that it failed for that reason`);
        return;
      }
      const why = {
        broken: "fails with nothing removed — the copy leaves out what git ignores, so generate such a file in the command",
        killed: "was killed by a signal without the code, which no test did",
        survived: `still passes without the code — no test in it guards ${flags.file}`,
      }[verdict];
      console.error(`✗ no proof: ${command} ${why}`);
      quit(1);
    },
  });
}
