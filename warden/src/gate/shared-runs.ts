import { stripFences } from "../checks/docs";

/** One text the run detector compares, as its words and the line each sits on. @internal */
export interface RunText {
  /** Repository-relative path the finding names. */
  file: string;
  words: readonly string[];
  lines: readonly number[];
}

interface SharedRun {
  left: RunText;
  leftLine: number;
  right: RunText;
  rightLine: number;
  /** How many consecutive words the run spans. */
  words: number;
  /** The run's opening words, for the message. */
  opening: string;
}

const SHINGLE = 8;

const MIN_SHINGLES = 3;

const TOKEN = /[\p{L}\p{N}]+/gu;
const NOT_PROSE = /<!--.*?-->|\]\([^)]*\)|\]\[[^\]]*\]|<https?:[^>]*>|https?:\/\/\S+/g;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/;
const HEADING = /^ {0,3}(#{1,6})\s/;
const SEE_ALSO = /^ {0,3}#{2,3}\s+(?:\d[A-Za-z0-9]*\.\s+)?see also\s*$/i;

/** The words of a markdown source outside its frontmatter, headings, code, comments, links' targets and `See also` list, each with its 1-indexed line. @internal */
export function readRunWords(source: string, firstLine = 1): { words: string[]; lines: number[] } {
  const lines = stripFences(source);
  const close = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  const words: string[] = [];
  const at: number[] = [];
  let navigational = false;
  lines.forEach((text, index) => {
    const heading = HEADING.test(text);
    if (heading) navigational = SEE_ALSO.test(text);
    if (index <= close || heading || navigational || LINK_DEFINITION.test(text)) return;
    for (const [word] of text.replace(NOT_PROSE, " ").toLowerCase().matchAll(TOKEN)) {
      words.push(word);
      at.push(index + firstLine);
    }
  });
  return { words, lines: at };
}

function shingles(text: RunText): string[] {
  const out: string[] = [];
  for (let i = 0; i + SHINGLE <= text.words.length; i++) out.push(text.words.slice(i, i + SHINGLE).join(" "));
  return out;
}

/** Every maximal run of at least three consecutive shared eight-word shingles between two different texts that `comparable` pairs. @internal */
export function findSharedRuns(texts: readonly RunText[], comparable: (left: RunText, right: RunText) => boolean = () => true): SharedRun[] {
  const keyed = texts.map(shingles);
  const postings = new Map<string, [number, number][]>();
  keyed.forEach((keys, text) =>
    keys.forEach((key, position) => {
      const bucket = postings.get(key);
      if (bucket === undefined) postings.set(key, [[text, position]]);
      else bucket.push([text, position]);
    }),
  );

  const runs: SharedRun[] = [];
  keyed.forEach((keys, a) => {
    const left = texts[a];
    if (left === undefined) return;
    keys.forEach((key, i) => {
      for (const [b, j] of postings.get(key) ?? []) {
        const right = texts[b];
        const other = keyed[b];
        if (b <= a || right === undefined || other === undefined || !comparable(left, right)) continue;
        if (i > 0 && j > 0 && keys[i - 1] === other[j - 1]) continue;
        let length = 1;
        while (keys[i + length] !== undefined && keys[i + length] === other[j + length]) length++;
        if (length < MIN_SHINGLES) continue;
        runs.push({ left, leftLine: left.lines[i] ?? 1, right, rightLine: right.lines[j] ?? 1, words: length + SHINGLE - 1, opening: key });
      }
    });
  });
  return runs;
}
