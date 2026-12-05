import { stderr, stdin } from "node:process";

import { CliError } from "./errors";
import type { SecretInputOptions, SecretInputStream } from "./types";

const ENTER = new Set(["\r", "\n"]);
const BACKSPACE = new Set(["\u007f", "\b"]);
const INTERRUPT = "\u0003";

/** Decodes chunks as UTF-8, holding a character split across two chunks until its last byte arrives. */
function utf8Chunks(): (chunk: Uint8Array | string) => string {
  const decoder = new TextDecoder();
  return (chunk) => (typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }));
}

function cancelled(): CliError {
  return new CliError("invalid-args", "Cancelled; nothing was written.");
}

/** Collects keystrokes up to Enter; Ctrl-C, or the stream ending first, cancels. */
function readKeystrokes(input: SecretInputStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const decode = utf8Chunks();
    let typed: string[] = [];
    const finish = (settle: () => void) => {
      input.off("data", onData);
      input.off("end", onEnd);
      input.pause();
      settle();
    };
    const onEnd = () => finish(() => reject(cancelled()));
    const onData = (chunk: Uint8Array | string) => {
      for (const key of decode(chunk)) {
        if (key === INTERRUPT) return finish(() => reject(cancelled()));
        if (ENTER.has(key)) return finish(() => resolve(typed.join("")));
        typed = BACKSPACE.has(key) ? typed.slice(0, -1) : [...typed, key];
      }
    };
    input.on("data", onData);
    input.on("end", onEnd);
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

/** Reads one secret value: typed at a terminal in raw mode, so nothing is echoed, or piped in to EOF with one trailing newline dropped. @public */
export async function readSecretInput(options: SecretInputOptions): Promise<string> {
  const input = options.input ?? stdin;
  const output = options.output ?? stderr;
  if (input.isTTY !== true) return readToEnd(input);
  if (input.setRawMode === undefined) throw new CliError("invalid-args", "This terminal cannot turn echo off; pipe the value on stdin instead.");
  output.write(options.prompt);
  input.setRawMode(true);
  try {
    return await readKeystrokes(input);
  } finally {
    input.setRawMode(false);
    output.write("\n");
  }
}
