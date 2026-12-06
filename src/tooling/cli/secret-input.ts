import process, { stderr, stdin } from "node:process";

import { CliError } from "./errors";
import type { SecretInputOptions, SecretInputSignals, SecretInputStream } from "./types";

const ENTER = new Set(["\r", "\n"]);
const BACKSPACE = new Set(["\u007f", "\b"]);
const INTERRUPT = "\u0003";
const ESCAPE = "\u001b";
const RESTORED_SIGNALS = ["SIGTERM", "SIGHUP"] as const;

type RestoredSignal = (typeof RESTORED_SIGNALS)[number];
type KeystrokeRead =
  | { readonly kind: "entered"; readonly value: string }
  | { readonly kind: "cancelled" }
  | { readonly kind: "signalled"; readonly signal: RestoredSignal };
type EscapeState = "text" | "escape" | "csi" | "ss3";

/** Decodes chunks as UTF-8, holding a character split across two chunks until its last byte arrives. */
function utf8Chunks(): (chunk: Uint8Array | string) => string {
  const decoder = new TextDecoder();
  return (chunk) => (typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }));
}

function cancelled(): CliError {
  return new CliError("invalid-args", "Cancelled; nothing was written.");
}

function afterEscape(state: Exclude<EscapeState, "text">, key: string): EscapeState {
  const code = key.codePointAt(0) ?? 0;
  switch (state) {
    case "escape":
      return key === "[" ? "csi" : key === "O" ? "ss3" : "text";
    case "csi":
      return code >= 0x20 && code <= 0x3f ? "csi" : "text";
    case "ss3":
      return "text";
  }
}

function readKeystrokes(input: SecretInputStream, signals: SecretInputSignals): Promise<KeystrokeRead> {
  return new Promise((resolve) => {
    const decode = utf8Chunks();
    let typed: string[] = [];
    let state: EscapeState = "text";
    const finish = (read: KeystrokeRead) => {
      input.off("data", onData);
      input.off("end", onEnd);
      for (const signal of RESTORED_SIGNALS) signals.off(signal, onSignal[signal]);
      input.pause();
      resolve(read);
    };
    const onSignal: Record<RestoredSignal, () => void> = {
      SIGTERM: () => finish({ kind: "signalled", signal: "SIGTERM" }),
      SIGHUP: () => finish({ kind: "signalled", signal: "SIGHUP" }),
    };
    const onEnd = () => finish({ kind: "cancelled" });
    const onData = (chunk: Uint8Array | string) => {
      for (const key of decode(chunk)) {
        if (key === INTERRUPT) return finish({ kind: "cancelled" });
        if (ENTER.has(key)) return finish({ kind: "entered", value: typed.join("") });
        if (key === ESCAPE) state = "escape";
        else if (state !== "text") state = afterEscape(state, key);
        else if (BACKSPACE.has(key)) typed = typed.slice(0, -1);
        else if ((key.codePointAt(0) ?? 0) >= 0x20) typed = [...typed, key];
      }
    };
    input.on("data", onData);
    input.on("end", onEnd);
    for (const signal of RESTORED_SIGNALS) signals.once(signal, onSignal[signal]);
    input.resume();
  });
}

async function readToEnd(input: SecretInputStream): Promise<string> {
  const decode = utf8Chunks();
  const chunks: string[] = [];
  for await (const chunk of input) chunks.push(decode(chunk));
  const text = chunks.join("");
  if (text.endsWith("\r\n")) return text.slice(0, -2);
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/** Reads one secret value: typed at a terminal in raw mode, so nothing is echoed, control keys dropped and the terminal restored before a SIGTERM or SIGHUP is re-raised, or piped in to EOF with one trailing newline dropped. @public */
export async function readSecretInput(options: SecretInputOptions): Promise<string> {
  const input = options.input ?? stdin;
  const output = options.output ?? stderr;
  if (input.isTTY !== true) return readToEnd(input);
  if (input.setRawMode === undefined) throw new CliError("invalid-args", "This terminal cannot turn echo off; pipe the value on stdin instead.");
  const signals = options.signals ?? process;
  output.write(options.prompt);
  input.setRawMode(true);
  let read: KeystrokeRead;
  try {
    read = await readKeystrokes(input, signals);
  } finally {
    input.setRawMode(false);
    output.write("\n");
  }
  if (read.kind === "signalled") signals.kill(signals.pid, read.signal);
  if (read.kind !== "entered") throw cancelled();
  return read.value;
}
