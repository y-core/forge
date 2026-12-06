import { describe, expect, it } from "bun:test";
import { PassThrough } from "node:stream";

import { CliError } from "./errors";
import { readSecretInput } from "./secret-input";
import type { SecretInputSignals } from "./types";

type Terminal = PassThrough & { isTTY: boolean; setRawMode(mode: boolean): void };

/** A terminal stand-in recording each raw-mode switch, also into `log`, fed `keys` (one chunk each) once raw mode is on; `end` closes it after them. */
function terminal(keys: readonly (string | Uint8Array)[], end = false, log: string[] = []): { input: Terminal; modes: boolean[] } {
  const modes: boolean[] = [];
  const input: Terminal = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode(mode: boolean) {
      modes.push(mode);
      log.push(`raw ${mode}`);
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

/** A process stand-in holding its signal listeners, logging each `kill` into `log`; `heard` lists every registration, `emit` delivers a signal and `count` says how many listeners remain. */
function signalSource(log: string[]): {
  signals: SecretInputSignals;
  heard: string[];
  emit: (event: "SIGTERM" | "SIGHUP") => void;
  count: () => number;
} {
  const listeners = new Map<string, Set<() => void>>();
  const heard: string[] = [];
  const signals: SecretInputSignals = {
    pid: 4242,
    once: (event, listener) => {
      heard.push(event);
      listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
    },
    off: (event, listener) => listeners.get(event)?.delete(listener),
    kill: (pid, signal) => log.push(`kill ${pid} ${signal}`),
  };
  const emit = (event: string) => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener();
  };
  const count = () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
  return { signals, heard, emit, count };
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
    { case: "drops Ctrl-D", keys: ["val\u0004ue\r"], expected: "value" },
    { case: "drops NUL and Tab", keys: ["va\u0000l\tue\r"], expected: "value" },
    { case: "drops a CSI arrow key", keys: ["val\u001b[Aue\r"], expected: "value" },
    { case: "drops an SS3 arrow key", keys: ["val\u001bOBue\r"], expected: "value" },
    { case: "drops a CSI sequence with parameters", keys: ["val\u001b[1;5Cue\r"], expected: "value" },
    { case: "drops an escape sequence split across chunks", keys: ["val\u001b", "[", "1;5", "Cue\r"], expected: "value" },
    { case: "drops an Alt-chord", keys: ["val\u001bxue\r"], expected: "value" },
    { case: "drops bracketed-paste markers and keeps the pasted text", keys: ["\u001b[200~value\u001b[201~\r"], expected: "value" },
    { case: "drops a lone Escape before Enter", keys: ["value\u001b\r"], expected: "value" },
    { case: "deletes nothing on Alt-Backspace", keys: ["value\u001b\u007f\r"], expected: "value" },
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
    { case: "Ctrl-C inside an escape sequence", keys: ["ab\u001b[\u0003"], end: false },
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

  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    it(`restores the terminal before re-raising ${signal}, leaving no listener`, async () => {
      const log: string[] = [];
      const { input } = terminal(["abc"], false, log);
      const { output, written } = recorder();
      const { signals, emit, count } = signalSource(log);
      const read = readSecretInput({ prompt: "KEY: ", input, output, signals });
      emit(signal);
      const error = await read.catch((caught: unknown) => caught);
      expect([error instanceof CliError && error.kind, (error as Error).message, log, written, count()]).toEqual([
        "invalid-args",
        "Cancelled; nothing was written.",
        ["raw true", "raw false", `kill 4242 ${signal}`],
        ["KEY: ", "\n"],
        0,
      ]);
    });
  }

  const settled: { case: string; keys: string[]; outcome: string }[] = [
    { case: "Enter", keys: ["value\r"], outcome: "value" },
    { case: "Ctrl-C", keys: ["abc\u0003"], outcome: "Cancelled; nothing was written." },
  ];

  for (const { case: name, keys, outcome } of settled) {
    it(`re-raises nothing and leaves no listener after ${name}`, async () => {
      const log: string[] = [];
      const { input } = terminal(keys, false, log);
      const { signals, heard, count } = signalSource(log);
      const result = await readSecretInput({ prompt: "KEY: ", input, output: recorder().output, signals }).catch(
        (caught: unknown) => (caught as Error).message,
      );
      expect([result, log, heard, count()]).toEqual([outcome, ["raw true", "raw false"], ["SIGTERM", "SIGHUP"], 0]);
    });
  }
});

describe("readSecretInput — signals on a piped read", () => {
  it("listens for no signal on a piped read", async () => {
    const log: string[] = [];
    const { signals, heard } = signalSource(log);
    expect([await readSecretInput({ prompt: "KEY: ", input: piped("value\n"), signals }), heard, log]).toEqual(["value", [], []]);
  });
});
