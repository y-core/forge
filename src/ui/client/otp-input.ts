import { OTP_INPUT_SLOT, OTP_LENGTH_ATTR } from "../contracts/otp-input-contract";
import { readOwnerDocument } from "./dom";
import type { FollowElement } from "./types";

const INPUT_SELECTOR = `[data-slot~='${OTP_INPUT_SLOT}']`;
const NON_DIGITS = /\D/g;

const mountedOtpInputs = new WeakMap<HTMLElement, () => void>();

/** An OTP entry reduced to at most `length` digits, with the caret moved to where the same digits now end. @internal */
export function normalizeOtpEntry(value: string, caret: number, length: number): { value: string; caret: number } {
  const digits = value.replace(NON_DIGITS, "").slice(0, length);
  const digitsBeforeCaret = value.slice(0, caret).replace(NON_DIGITS, "").length;
  return { value: digits, caret: Math.min(digitsBeforeCaret, digits.length) };
}

/** Mounts the digit filter for `<OtpInput>` and returns a disposer. */
export function mountOtpInput(root: HTMLElement, follow?: FollowElement): () => void {
  const existing = mountedOtpInputs.get(root);
  if (existing) return existing;

  const length = Number(root.getAttribute(OTP_LENGTH_ATTR));
  const input = root.querySelector<HTMLInputElement>(INPUT_SELECTOR);
  follow?.(input);
  if (!input) {
    console.warn(`[otp-input] no ${INPUT_SELECTOR} element inside the frame`);
    return () => {};
  }
  if (!Number.isInteger(length) || length <= 0) {
    console.warn(`[otp-input] ${OTP_LENGTH_ATTR} is not a positive integer`);
    return () => {};
  }

  const controller = new AbortController();
  const { signal } = controller;

  const normalize = () => {
    const next = normalizeOtpEntry(input.value, input.selectionStart ?? input.value.length, length);
    if (next.value === input.value) return;
    input.value = next.value;
    if (readOwnerDocument(root).activeElement === input) input.setSelectionRange(next.caret, next.caret);
  };

  input.addEventListener(
    "input",
    (event) => {
      if ((event as InputEvent).isComposing) return;
      normalize();
    },
    { signal },
  );
  input.addEventListener("compositionend", normalize, { signal });
  // A `maxlength` counting digits would cut "123 456" to "123 45" before any `input` event ran, so a
  // paste inserts the digits alone; the paste itself is never refused (WCAG 2.2 SC 3.3.8).
  input.addEventListener(
    "paste",
    (event) => {
      const pasted = event.clipboardData?.getData("text");
      if (pasted === undefined || input.readOnly || input.disabled) return;
      event.preventDefault();
      const start = input.selectionStart ?? input.value.length;
      input.setRangeText(pasted.replace(NON_DIGITS, ""), start, input.selectionEnd ?? start, "end");
      normalize();
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
    { signal },
  );

  const dispose = () => {
    controller.abort();
    mountedOtpInputs.delete(root);
  };
  mountedOtpInputs.set(root, dispose);
  return dispose;
}
