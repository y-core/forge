import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** What a faked `wrangler deploy --dry-run` leaves behind, each part defaulting to a one-module Worker's. */
export interface FakeBuild {
  /** What each input imports, by input. */
  readonly imports?: Readonly<Record<string, readonly string[]>>;
  /** The files wrangler emits, by path within its outdir. */
  readonly files?: Readonly<Record<string, string>>;
  /** Each source input with the bytes it kept in the output; null writes no metafile, as an unbundled run does. */
  readonly inputs?: Readonly<Record<string, number>> | null;
  /** The modules the upload form carries beside the entry, by name, with their MIME types. */
  readonly modules?: Readonly<Record<string, string>>;
  /** The form's metadata, naming the main module unless a case replaces it. */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** The source the entry was built from; null leaves the metafile naming none. */
  readonly entryPoint?: string | null;
}

/** The value `flag` takes in `args`, or `""` without it. */
export const flagValue = (args: readonly string[], flag: string): string => (args.includes(flag) ? (args[args.indexOf(flag) + 1] ?? "") : "");

const FORM_BOUNDARY = "----forge-fake-upload";

function encodeForm(metadata: Readonly<Record<string, unknown>>, modules: Readonly<Record<string, string>>): string {
  const field = `Content-Disposition: form-data; name="metadata"\r\n\r\n${JSON.stringify(metadata)}`;
  const files = Object.entries(modules).map(
    ([name, type]) => `Content-Disposition: form-data; name="${name}"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\nx`,
  );
  return `${[field, ...files].map((part) => `--${FORM_BOUNDARY}\r\n${part}\r\n`).join("")}--${FORM_BOUNDARY}--\r\n`;
}

/** Writes what `wrangler deploy --dry-run` would to the paths `args` names, its README included. */
export function createFakeBuild(args: readonly string[], build: FakeBuild = {}): void {
  const outdir = flagValue(args, "--outdir");
  const files = { "README.md": "built output\n", ...(build.files ?? { "index.js": "export default {};\n" }) };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(outdir, path)), { recursive: true });
    writeFileSync(join(outdir, path), text);
  }
  if (build.inputs !== null) {
    const kept = Object.entries(build.inputs ?? { "src/index.ts": 10 });
    const inputs = Object.fromEntries(kept.map(([input, bytesInOutput]) => [input, { bytesInOutput }]));
    const imported = Object.fromEntries(
      Object.entries(build.imports ?? {}).map(([input, paths]) => [input, { imports: paths.map((path) => ({ path, kind: "import-statement" })) }]),
    );
    const entry = build.entryPoint === null ? {} : { entryPoint: build.entryPoint ?? "src/index.ts" };
    const outputs = { [join(outdir, "index.js.map")]: { inputs: {} }, [join(outdir, "index.js")]: { ...entry, inputs } };
    writeFileSync(flagValue(args, "--metafile"), JSON.stringify({ inputs: imported, outputs }));
  }
  const modules = { "index.js": "application/javascript+module", ...build.modules };
  writeFileSync(flagValue(args, "--outfile"), encodeForm(build.metadata ?? { main_module: "index.js" }, modules));
}
