import { describe, expect, it } from "bun:test";
import { PassThrough } from "node:stream";

import { CliError } from "./errors";
import { readSecretInput } from "./secret-input";

type Terminal = PassThrough & { isTTY: boolean; setRawMode(mode: boolean): void };

/** A terminal stand-in recording each raw-mode switch, fed `keys` (one chunk each) once raw mode is on; `end` closes it after them. */
function terminal(keys: readonly (string | Uint8Array)[], end = false): { input: Terminal; modes: boolean[] } {
  const modes: boolean[] = [];
  const input: Terminal = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode(mode: boolean) {
      modes.push(mode);
      if (!mode) return;
      queueMicrotask(() => {
        for (const key of keys) input.write(key);
        if (end) input.end();
      });
    },
  });
  return { input, modes };
}

function recorder(): { output: { write(data: string): boolean }; written: string[] } {
  const written: string[] = [];
  return { output: { write: (data: string) => written.push(data) > 0 }, written };
}

function piped(...chunks: (string | Uint8Array)[]): PassThrough {
  const input = new PassThrough();
  for (const chunk of chunks) input.write(chunk);
  input.end();
  return input;
}

const EURO = new TextEncoder().encode("€");

describe("readSecretInput — piped", () => {
  const cases: { case: string; chunks: (string | Uint8Array)[]; expected: string }[] = [
    { case: "drops one trailing LF", chunks: ["piped-value\n"], expected: "piped-value" },
    { case: "drops one trailing CRLF", chunks: ["piped-value\r\n"], expected: "piped-value" },
    { case: "keeps a value with no trailing newline whole", chunks: ["piped-value"], expected: "piped-value" },
    { case: "drops only one of two trailing newlines", chunks: ["piped-value\n\n"], expected: "piped-value\n" },
    { case: "keeps an inner newline", chunks: ["line-one\nline-two\n"], expected: "line-one\nline-two" },
    { case: "reads empty input as empty", chunks: [], expected: "" },
    { case: "joins a character split across two chunks", chunks: [EURO.slice(0, 1), EURO.slice(1), "\n"], expected: "€" },
  ];

  for (const { case: name, chunks, expected } of cases) {
    it(name, async () => {
      expect(await readSecretInput({ prompt: "never shown: ", input: piped(...chunks) })).toBe(expected);
    });
  }

  it("prints no prompt", async () => {
    const { output, written } = recorder();
    await readSecretInput({ prompt: "KEY: ", input: piped("value\n"), output });
    expect(written).toEqual([]);
  });
});

describe("readSecretInput — a terminal", () => {
  const cases: { case: string; keys: (string | Uint8Array)[]; expected: string }[] = [
    { case: "ends at CR", keys: ["value\r"], expected: "value" },
    { case: "ends at LF", keys: ["value\n"], expected: "value" },
    { case: "drops a character per DEL", keys: ["valx\u007fue\r"], expected: "value" },
    { case: "drops a character per BS", keys: ["valx\bue\r"], expected: "value" },
    { case: "ignores a backspace with nothing typed", keys: ["\u007f\u007fv\r"], expected: "v" },
    { case: "collects keys across chunks", keys: ["va", "lu", "e", "\r"], expected: "value" },
    { case: "ignores what follows Enter in the same chunk", keys: ["value\rtrailing"], expected: "value" },
    { case: "joins a character split across two chunks", keys: [EURO.slice(0, 2), EURO.slice(2), "\r"], expected: "€" },
  ];

  for (const { case: name, keys, expected } of cases) {
    it(`${name}, in raw mode, echoing nothing but the prompt and a newline`, async () => {
      const { input, modes } = terminal(keys);
      const { output, written } = recorder();
      expect([await readSecretInput({ prompt: "KEY: ", input, output }), modes, written]).toEqual([expected, [true, false], ["KEY: ", "\n"]]);
    });
  }

  const cancels: { case: string; keys: string[]; end: boolean }[] = [
    { case: "Ctrl-C", keys: ["abc\u0003"], end: false },
    { case: "the stream ending before Enter", keys: ["abc"], end: true },
  ];

  for (const { case: name, keys, end } of cancels) {
    it(`cancels on ${name}, leaving raw mode off and echoing nothing typed`, async () => {
      const { input, modes } = terminal(keys, end);
      const { output, written } = recorder();
      const error = await readSecretInput({ prompt: "KEY: ", input, output }).catch((caught: unknown) => caught);
      expect([error instanceof CliError && error.kind, (error as Error).message, modes, written]).toEqual([
        "invalid-args",
        "Cancelled; nothing was written.",
        [true, false],
        ["KEY: ", "\n"],
      ]);
    });
  }

  it("refuses a terminal that cannot turn echo off, prompting for nothing", async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const { output, written } = recorder();
    const error = await readSecretInput({ prompt: "KEY: ", input, output }).catch((caught: unknown) => caught);
    expect([error instanceof CliError && error.kind, (error as Error).message, written]).toEqual([
      "invalid-args",
      "This terminal cannot turn echo off; pipe the value on stdin instead.",
      [],
    ]);
  });
});
