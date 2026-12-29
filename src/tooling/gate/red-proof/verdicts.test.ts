import { describe, expect, it } from "bun:test";

import { alterationOf } from "./red-proof.fixture";
import { isExempted, validateAdded, validateExemptions, validateVerdicts } from "./verdicts";

describe("validateExemptions()", () => {
  it("fails an entry with no reason, with no code, or for a file that is not there", () => {
    const read = (file: string): string | undefined => ({ "a.ts": "code;", "c.ts": "one two" })[file];
    const messages = (entry: { file: string; code: string; reason: string }): number => validateExemptions([entry], read).length;
    expect([
      messages({ file: "a.ts", code: "code;", reason: "why" }),
      messages({ file: "a.ts", code: "code;", reason: " " }),
      messages({ file: "a.ts", code: "", reason: "why" }),
      messages({ file: "c.ts", code: " ", reason: "why" }),
      messages({ file: "b.ts", code: "code;", reason: "why" }),
    ]).toEqual([0, 1, 1, 1, 1]);
  });
});

describe("validateExemptions(), on code the file repeats", () => {
  it("tells code that is gone from code that is repeated", () => {
    expect(validateExemptions([{ file: "a.ts", code: "go();", reason: "why" }], () => "stop();\n")[0]?.message).toBe(
      "a red-proof exemption quotes `go();`, which the file does not hold — delete the entry",
    );
  });

  it("fails the entry, which would let every place through", () => {
    expect(validateExemptions([{ file: "a.ts", code: "go();", reason: "why" }], () => "go();\ngo();\n")).toEqual([
      {
        level: "fail",
        file: "a.ts",
        message: "a red-proof exemption quotes `go();`, which the file holds 2 times — quote a longer one in `within`",
      },
    ]);
  });

  it("passes one place named by a longer quote, and fails a quote that is gone, repeated or without the code", () => {
    const messages = (within: string): (string | undefined)[] =>
      validateExemptions([{ file: "a.ts", code: "go();", within, reason: "why" }], () => "a; go();\nb; go();\nb;\n").map(({ message }) => message);
    const quotes = (within: string, why: string): string[] => [`a red-proof exemption quotes \`${within}\`, which ${why}`];
    expect([messages("a; go();"), messages("c; go();"), messages("b;"), messages("a;")]).toEqual([
      [],
      quotes("c; go();", "the file does not hold — delete the entry"),
      quotes("b;", "the file holds 2 times — quote a longer one in `within`"),
      ["a red-proof exemption's `within` does not hold its `code` `go();` exactly once"],
    ]);
  });
});

describe("isExempted()", () => {
  it("matches the one place it names, and no other file, other code there or equal code elsewhere", () => {
    const source = "a; go();\nb; go();\nc; go();\n";
    const at = (within: string, code = "go();", file = "a.ts"): boolean => {
      const start = source.indexOf(within) + within.indexOf("go();");
      const altered = { ...alterationOf("a.ts", source, "b; go();"), file, code, start, end: start + "go();".length };
      return isExempted({ file: "a.ts", code: "go();", within: "b; go();", reason: "why" }, altered, source);
    };
    expect({
      named: at("b; go();"),
      before: at("a; go();"),
      after: at("c; go();"),
      otherCode: at("b; go();", "go()"),
      otherFile: at("b; go();", "go();", "b.ts"),
    }).toEqual({ named: true, before: false, after: false, otherCode: false, otherFile: false });
  });
});

describe("validateVerdicts()", () => {
  const alteration = alterationOf("a.ts", "go();\nstop(\n);\n", "stop(\n);");

  it("quotes a long or many-line code on one line, and shows the whole beneath", () => {
    const [short] = validateVerdicts([{ alteration, tests: ["t"], loading: 1, verdict: "survived" }]);
    const long = { ...alteration, code: "x".repeat(101) };
    const [cut] = validateVerdicts([{ alteration: long, tests: ["t", "u"], loading: 2, verdict: "survived" }]);
    expect([short?.message, short?.line, short?.detail?.at(-1), cut?.message, cut?.detail?.[0]]).toEqual([
      "no test fails with `stop( );` deleted",
      2,
      "stop(\n);",
      `no test fails with \`${"x".repeat(100)}…\` deleted`,
      "none of the 2 test files that load it noticed",
    ]);
  });

  it("fails once for each file whose tests fail with nothing altered, and passes an alteration a test noticed", () => {
    const judged = (file: string, verdict: "broken" | "caught") => ({ alteration: { ...alteration, file }, tests: ["t"], loading: 1, verdict });
    expect(validateVerdicts([judged("a.ts", "broken"), judged("b.ts", "broken"), judged("a.ts", "broken"), judged("a.ts", "caught")])).toEqual([
      {
        level: "fail",
        file: "a.ts",
        message: "the nearest tests fail, or run past 5 minutes, with nothing altered, so 2 alterations cannot be proved",
      },
      {
        level: "fail",
        file: "b.ts",
        message: "the nearest tests fail, or run past 5 minutes, with nothing altered, so 1 alteration cannot be proved",
      },
    ]);
    expect(validateVerdicts([judged("a.ts", "caught")])).toEqual([]);
  });

  it("says how many tests ran of how many that load the file, and quotes a one-line code once", () => {
    const line = { ...alteration, code: "go();" };
    const detail = (tests: string[], loading: number): unknown =>
      validateVerdicts([{ alteration: line, tests, loading, verdict: "survived" }])[0]?.detail;
    const advice = "add a test that fails without it, or exempt the code with a reason";
    expect([detail(["t"], 1), detail(["t"], 9)]).toEqual([
      ["none of the 1 test file that load it noticed", advice],
      ["none of the 1 nearest of 9 test files noticed", advice],
    ]);
  });

  it("gathers what an interrupt left into one failure", () => {
    const judged = (verdict: "unreached" | "caught") => ({ alteration, tests: ["t"], loading: 1, verdict });
    expect(validateVerdicts([judged("unreached"), judged("unreached"), judged("caught")])).toEqual([
      {
        level: "fail",
        message: "interrupted with 2 alterations of 3 left to try",
        detail: ["a.ts:2 `stop( );` deleted", "a.ts:2 `stop( );` deleted"],
      },
    ]);
  });

  it("says why an alteration was not counted, where that is known", () => {
    const why = (unusable: { unusable?: string }): unknown =>
      validateVerdicts([{ alteration: { ...alteration, ...unusable }, tests: [], loading: 1, verdict: "unproved" }])[0]?.detail;
    expect([why({ unusable: "does not parse" }), why({})]).toEqual([
      ["a.ts:2 `stop( );` deleted: does not parse"],
      ["a.ts:2 `stop( );` deleted: its module does not load, or its tests were killed"],
    ]);
  });
});

describe("validateAdded()", () => {
  it("gathers every new file into one warning, and says nothing where there is none", () => {
    expect([validateAdded([]), validateAdded(["a.ts", "b.ts"])]).toEqual([
      [],
      [
        {
          level: "warn",
          message: "only conditions, `&&` and `||` operands, throws, early returns and expression statements are altered in 2 new files",
          detail: ["prove any other code that matters with `forge red-proof`", "a.ts", "b.ts"],
        },
      ],
    ]);
  });
});
