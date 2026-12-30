/** One removal the gate lets no test notice, and why nothing observable changes. @public */
export interface RedProofExemption {
  /** Repository-relative path of the source file. */
  file: string;
  /** The code as the finding quotes it, exactly. */
  code: string;
  /** A longer quote that holds `code` once and that the file holds once, where the file repeats `code`. */
  within?: string;
  reason: string;
}

/** What `checkRedProof` alters and which tests it runs. @public */
export interface RedProofCheckOptions {
  root: string;
  /** Directories whose changed `.ts` and `.tsx` files are altered, and whose tests are run. */
  sources: readonly string[];
  exempt?: readonly RedProofExemption[];
  /** The most test files run per alteration, nearest first and at most three imports away where any is. Defaults to 16. */
  maxTests?: number;
  /** The most alterations tried at once, each in a `bun test` process of its own. Defaults to one fewer than the cores. */
  workers?: number;
  /** Takes each line of progress while the check runs: how many alterations an earlier run settled, each that no test noticed, how many are tried, that saving stopped, and what an interrupt left. */
  onProgress?: (line: string) => void;
}

/** One replacement in one file, by UTF-16 offsets into its source. @internal */
export interface Alteration {
  file: string;
  line: number;
  start: number;
  end: number;
  text: string;
  /** The code the alteration takes away, trimmed. */
  code: string;
  /** What the alteration did, read after the quoted code: "forced to true". */
  change: string;
  /** Why the altered module cannot be a proof, when that is known without running it. */
  unusable?: string;
  /** On a forced condition, where the drop of the operand that covers it starts. */
  coveredBy?: number;
}

/** What the preload plugin reads from the environment. @internal */
export interface AlterationRequest {
  /** Absolute path of the altered module. */
  path: string;
  start: number;
  end: number;
  text: string;
}

/** A syntax tree node of `oxc-parser`, whose fields differ by type. @internal */
export interface SyntaxNode {
  type: string;
  start: number;
  end: number;
  [field: string]: unknown;
}

/** The part of the optional `oxc-parser` peer the gate calls. @internal */
export interface OxcModule {
  parseSync(filename: string, source: string): { program: SyntaxNode; errors: readonly unknown[] };
}

/** How each file of one `bun test` run ended: `unloaded` when it reached no test. @internal */
export type TestFileOutcome = "passed" | "failed" | "unloaded";

/** The test that noticed an alteration; with no `name`, its file alone is known, as when a hook failed. @internal */
export interface NoticingTest {
  test: string;
  /** The `describe` titles and the test's own, outermost first, as `bun test -t` matches them. */
  name?: string | undefined;
}

/** What one `bun test` run reported. @internal */
export interface TestRun {
  timedOut: boolean;
  ms: number;
  outcomes: ReadonlyMap<string, TestFileOutcome>;
  /** The first test that failed, or its file alone where an error came from outside a test. */
  failed?: NoticingTest | undefined;
}

/** What the tests said of one alteration: `unproved` when it stopped a test file loading, `broken` when no test passes without it either, and `unreached` when an interrupt came first. @internal */
export type AlterationVerdict = "caught" | "survived" | "unproved" | "broken" | "unreached";

/** Runs `tests`, or only their test called `name`, with `alteration` in place, or with none, killing them after `deadlineMs`. @internal */
export type TestRunner = (tests: readonly string[], alteration?: Alteration, deadlineMs?: number, name?: string) => Promise<TestRun>;

/** What a test command did in a copy without the code: `broken` when it already failed with the code in place, `killed` when a signal ended it without the code. @internal */
export interface CopyProof {
  verdict: "caught" | "survived" | "broken" | "killed";
  output: string;
}

/** A test file that loads a module, and how many imports away. @internal */
export interface LoadingTest {
  test: string;
  distance: number;
}

/** What earlier runs proved, kept in the git directory: the trees a green run judged, and each alteration a test noticed. @internal */
export interface Checkpoint {
  /** The trees that a green run of the same `scope` judged. */
  proved(scope: string): ReadonlySet<string>;
  /** Records the tree the checkpoint was opened on, unless it was touched since, even if it was put back. */
  prove(scope: string): Promise<void>;
  /** The test that noticed each of `asked` before: `kept` while its source and that test are unchanged, else a test to try first. */
  recall(asked: readonly Alteration[]): ReadonlyMap<Alteration, { kept: boolean; by: NoticingTest }>;
  add(caught: Alteration, by: NoticingTest): void;
  /** Writes what was added, on the same terms as `prove`, and drops what was recorded for an alteration that `recall` did not ask for. */
  save(): Promise<void>;
}

/** One alteration, the tests it is run against, how many load its file in all, and what they said. @internal */
export interface JudgedAlteration {
  alteration: Alteration;
  tests: readonly string[];
  loading: number;
  verdict: AlterationVerdict;
  /** The test that noticed it before the last edit, run first. */
  hint?: NoticingTest;
}
