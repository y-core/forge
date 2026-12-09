import { createLogger } from "../../logging/logger";
import type { Logger } from "../../logging/types";
import { ok } from "../../result/result";
import type { AuthChallenge, ChallengeStore } from "../types";
import type { AuthFactorCaller } from "./types";

/** What the constant-time primitive answered, in the order a factor asked it. @internal */
export type TimingProbe = { compared: boolean[] };

/** A probe and the restore that must run before another suite reads `crypto.subtle`. @internal */
export type TimingProbeHandle = { probe: TimingProbe; restore: () => void };

type SubtleWithTimingSafeEqual = SubtleCrypto & {
  timingSafeEqual?: (a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView) => boolean;
};

function bytesOf(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  return ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
}

/** Installs a real constant-time comparison as `crypto.subtle.timingSafeEqual` and records each answer. @internal */
export function installTimingProbe(): TimingProbeHandle {
  const subtle = crypto.subtle as SubtleWithTimingSafeEqual;
  const original = subtle.timingSafeEqual;
  const probe: TimingProbe = { compared: [] };

  subtle.timingSafeEqual = (a, b) => {
    const left = bytesOf(a);
    const right = bytesOf(b);
    if (left.byteLength !== right.byteLength) throw new TypeError("Input buffers must have the same byte length");
    let diff = 0;
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounds guaranteed by the loop condition.
    for (let i = 0; i < left.byteLength; i++) diff |= left[i]! ^ right[i]!;
    const equal = diff === 0;
    probe.compared.push(equal);
    return equal;
  };

  return {
    probe,
    restore: () => {
      if (original) subtle.timingSafeEqual = original;
      else delete subtle.timingSafeEqual;
    },
  };
}

/** A caller whose emailed codes are bound to `binding`, signed out unless `sessionTokenHash` names its session's token hash. @internal */
export function createFakeFactorCaller(
  binding: string | null = "browser-a",
  sessionTokenHash: Uint8Array<ArrayBuffer> | null = null,
): AuthFactorCaller {
  return { binding, sessionTokenHash };
}

/** A logger whose channel lands each write a macrotask later, as a KV channel does, listing the message of every write that has landed. @internal */
export function lateLandingLogger(): { readonly logger: Logger; readonly landed: string[] } {
  const landed: string[] = [];
  const logger = createLogger("auth", {
    channels: [{ write: (record) => new Promise<void>((resolve) => setTimeout(() => resolve(void landed.push(record.message)), 0)) }],
  });
  return { logger, landed };
}

/** A challenge store held in memory, ignoring lifetimes, whose `take` removes what it answers as the real store's does. @internal */
export function createFakeChallengeStore(): ChallengeStore & { readonly held: Map<string, AuthChallenge> } {
  const held = new Map<string, AuthChallenge>();
  return {
    held,
    put: async (key, challenge) => ok(void held.set(key, challenge)),
    take: async (key) => {
      const taken = held.get(key) ?? null;
      held.delete(key);
      return ok(taken);
    },
    peek: async (key) => ok(held.get(key) ?? null),
  };
}
