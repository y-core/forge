import { describe, expect, it } from "bun:test";

import { MAIL_LIMITS, readMailAddress, readMailName, validateMailMessage } from "./message";
import type { MailMessage } from "./types";

const BASE: MailMessage = { from: "sender@example.com", to: ["a@example.com"], subject: "Hello", text: "Body" };

function refusal(message: MailMessage, limits = MAIL_LIMITS): string | null {
  const result = validateMailMessage(message, "mailchannels", limits);
  if (result.ok) return null;
  expect(result.error.failure).toBe("invalid");
  return result.error.code;
}

describe("validateMailMessage", () => {
  it("answers a valid message unchanged", () => {
    const result = validateMailMessage(BASE, "mailchannels");
    expect(result).toEqual({ ok: true, data: BASE });
  });

  it("refuses a CR or LF in the subject, a display name or a header value", () => {
    expect(refusal({ ...BASE, subject: "Hi\r\nBcc: x@evil.test" })).toBe("subject");
    expect(refusal({ ...BASE, to: [{ email: "a@example.com", name: "A\nB" }] })).toBe("recipient");
    expect(refusal({ ...BASE, from: { email: "s@example.com", name: "S\r" } })).toBe("from");
    expect(refusal({ ...BASE, replyTo: { email: "r@example.com", name: "R\n" } })).toBe("reply-to");
    expect(refusal({ ...BASE, headers: { "X-Tag": "a\r\nBcc: x@evil.test" } })).toBe("header");
  });

  it("refuses a malformed address", () => {
    expect(refusal({ ...BASE, to: ["not-an-address"] })).toBe("recipient");
    expect(refusal({ ...BASE, cc: ["a@b.test, c@d.test"] })).toBe("recipient");
    expect(refusal({ to: BASE.to, subject: BASE.subject, text: "T" })).toBe("from");
  });

  for (const refused of [
    " ",
    "\t",
    "\r",
    "\n",
    "@",
    "<",
    ">",
    "(",
    ")",
    '"',
    ",",
    ";",
    ":",
    "\\",
    "[",
    "]",
    "\0",
    "\u0001",
    "\u001b",
    "\u007f",
    "\u0085",
    "\u009f",
  ]) {
    for (const { side, email } of [
      { side: "local part", email: `a${refused}b@example.com` },
      { side: "domain", email: `a@example${refused}b.com` },
    ]) {
      it(`refuses ${JSON.stringify(refused)} in the ${side} of an address, in every address field`, () => {
        expect(refusal({ ...BASE, from: email })).toBe("from");
        expect(refusal({ ...BASE, replyTo: email })).toBe("reply-to");
        expect(refusal({ ...BASE, to: [email] })).toBe("recipient");
        expect(refusal({ ...BASE, cc: [email] })).toBe("recipient");
        expect(refusal({ ...BASE, bcc: [email] })).toBe("recipient");
      });
    }
  }

  it("refuses a NUL in the subject, a display name, a header value or a filename", () => {
    expect(refusal({ ...BASE, subject: "Hi\0" })).toBe("subject");
    expect(refusal({ ...BASE, to: [{ email: "a@example.com", name: "A\0" }] })).toBe("recipient");
    expect(refusal({ ...BASE, headers: { "X-Tag": "a\0" } })).toBe("header");
    const content = new Uint8Array(1);
    expect(refusal({ ...BASE, attachments: [{ filename: "a\0.pdf", type: "application/pdf", content }] })).toBe("attachment");
  });

  it("requires text or html, a subject and a `to` recipient", () => {
    expect(refusal({ from: "s@example.com", to: BASE.to, subject: "S" })).toBe("no-content");
    expect(refusal({ ...BASE, text: "", html: "" })).toBe("no-content");
    expect(refusal({ from: "s@example.com", to: BASE.to, subject: "S", html: "<p>x</p>" })).toBeNull();
    expect(refusal({ ...BASE, subject: "  " })).toBe("no-subject");
    expect(refusal({ ...BASE, to: [], cc: ["c@example.com"] })).toBe("no-recipient");
  });

  it("counts to, cc and bcc against the recipient limit", () => {
    const fifty = Array.from({ length: 25 }, (_, i) => `r${i}@example.com`);
    expect(refusal({ ...BASE, to: fifty, bcc: fifty })).toBeNull();
    expect(refusal({ ...BASE, to: fifty, cc: fifty, bcc: ["one@example.com"] })).toBe("too-many-recipients");
  });

  it("admits only List-Unsubscribe and X- headers", () => {
    expect(
      refusal({ ...BASE, headers: { "List-Unsubscribe": "<https://example.com/u>", "List-Unsubscribe-Post": "One-Click", "X-Tag": "1" } }),
    ).toBeNull();
    expect(refusal({ ...BASE, headers: { Bcc: "x@evil.test" } })).toBe("header-not-allowed");
    expect(refusal({ ...BASE, headers: { "X-Bad Name": "1" } })).toBe("header-not-allowed");
  });

  it("refuses a header name that starts another header ahead of an allowed one, or continues past it", () => {
    for (const name of ["Bcc: a@b.c\r\nX-A", "Bcc: a@b.c\nList-Unsubscribe", "X-A: 1\r\nBcc", "X-A\r\n", "X-"]) {
      expect({ name, code: refusal({ ...BASE, headers: { [name]: "1" } }) }).toEqual({ name, code: "header-not-allowed" });
    }
  });

  it("holds a message to the default attachment limits, and takes one at each of them", () => {
    const sized = (bytes: number) => ({ filename: "a.pdf", type: "application/pdf", content: new Uint8Array(bytes) });
    const many = (count: number) => Array.from({ length: count }, () => sized(1));
    expect(refusal({ ...BASE, attachments: many(32) })).toBeNull();
    expect(refusal({ ...BASE, attachments: many(33) })).toBe("too-many-attachments");
    expect(refusal({ ...BASE, attachments: [sized(16 * 1024 * 1024)] })).toBeNull();
    expect(refusal({ ...BASE, attachments: [sized(16 * 1024 * 1024), sized(1)] })).toBe("attachments-too-large");
  });

  it("takes a content id of 255 characters and refuses one of 256", () => {
    const withId = (contentId: string) => ({ filename: "a.png", type: "image/png", content: new Uint8Array(1), contentId });
    expect(refusal({ ...BASE, attachments: [withId("a".repeat(255))] })).toBeNull();
    expect(refusal({ ...BASE, attachments: [withId("a".repeat(256))] })).toBe("attachment");
  });

  it("refuses attachment content that is not bytes", () => {
    const content = "JVBERi0=" as unknown as Uint8Array;
    expect(refusal({ ...BASE, attachments: [{ filename: "a.pdf", type: "application/pdf", content }] })).toBe("attachment");
  });

  it("bounds the attachment count and their combined bytes before encoding", () => {
    const one = { filename: "a.pdf", type: "application/pdf", content: new Uint8Array(10) };
    const limits = { ...MAIL_LIMITS, maxAttachments: 2, maxAttachmentBytes: 20 };
    expect(refusal({ ...BASE, attachments: [one, one] }, limits)).toBeNull();
    expect(refusal({ ...BASE, attachments: [one, one, one] }, limits)).toBe("too-many-attachments");
    expect(refusal({ ...BASE, attachments: [one, { ...one, content: new ArrayBuffer(11) }] }, limits)).toBe("attachments-too-large");
  });

  it("refuses an attachment with an unsafe filename, a malformed type or content id", () => {
    const one = { filename: "a.pdf", type: "application/pdf", content: new Uint8Array(1) };
    expect(refusal({ ...BASE, attachments: [{ ...one, filename: "a\r\n.pdf" }] })).toBe("attachment");
    expect(refusal({ ...BASE, attachments: [{ ...one, filename: "../a.pdf" }] })).toBe("attachment");
    expect(refusal({ ...BASE, attachments: [{ ...one, type: "pdf" }] })).toBe("attachment");
    expect(refusal({ ...BASE, attachments: [{ ...one, contentId: "<logo>" }] })).toBe("attachment");
    expect(refusal({ ...BASE, attachments: [{ ...one, contentId: "logo123" }] })).toBeNull();
  });

  it("names the provider on the error", () => {
    const result = validateMailMessage({ ...BASE, subject: "" }, "dev");
    expect(result.ok ? null : result.error.provider).toBe("dev");
  });
});

describe("readMailAddress and readMailName", () => {
  it("read a bare address and a named one", () => {
    expect(readMailAddress("a@example.com")).toBe("a@example.com");
    expect(readMailAddress({ email: "a@example.com", name: "A" })).toBe("a@example.com");
    expect(readMailName("a@example.com")).toBeUndefined();
    expect(readMailName({ email: "a@example.com", name: "" })).toBeUndefined();
    expect(readMailName({ email: "a@example.com", name: "A" })).toBe("A");
  });
});
