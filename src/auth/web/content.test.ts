import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { blankSourceLiterals, extractPlacedStringLiterals, isTestSource } from "../../tooling/gate/checks/source-scan";
import { AUTH_COPY, AUTH_NOTICE_COPY, authAdminRefusal, EVENT_LABEL, FACTOR_LABEL } from "./content";
import { createFakeAuthCredential } from "./web.fixture";

const ENROLLMENT = { secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP" };

// Every function in AUTH_COPY, called across the branches it chooses between; a function added without a row fails "samples every function".
const SAMPLES: Readonly<Record<string, readonly string[]>> = {
  "topBar.backToApp": [AUTH_COPY.topBar.backToApp("Notes")],
  "journey.continue": [AUTH_COPY.journey.continue(null), AUTH_COPY.journey.continue("Notes")],
  "setup.trail": [AUTH_COPY.setup.trail(0, 3)],
  "formErrors.problems": [AUTH_COPY.formErrors.problems(1), AUTH_COPY.formErrors.problems(2)],
  "signin.heading": [AUTH_COPY.signin.heading(undefined), AUTH_COPY.signin.heading("Notes")],
  "signup.heading": [AUTH_COPY.signup.heading(undefined), AUTH_COPY.signup.heading("Notes")],
  "signup.description": [AUTH_COPY.signup.description(false, 6), AUTH_COPY.signup.description(true, 8)],
  "verify.heading": [AUTH_COPY.verify.heading({ factor: "email-otp" }), AUTH_COPY.verify.heading({ factor: "passkey" })],
  "verify.prompt": [
    AUTH_COPY.verify.prompt({ factor: "email-otp" }, 6, "ada@example.com"),
    AUTH_COPY.verify.prompt({ factor: "email-otp" }, 6, undefined),
    AUTH_COPY.verify.prompt({ factor: "email-otp", codeSent: false }, 6, undefined),
    AUTH_COPY.verify.prompt({ factor: "totp-app" }, 6, undefined),
    AUTH_COPY.verify.prompt({ factor: "totp-app" }, 6, undefined, "Forge Demo"),
    AUTH_COPY.verify.prompt({ factor: "passkey" }, 6, undefined),
    AUTH_COPY.verify.prompt({ factor: "recovery-code" }, 6, undefined),
  ],
  "verify.resent": [
    AUTH_COPY.verify.resent(undefined),
    AUTH_COPY.verify.resent(1000),
    AUTH_COPY.verify.resent(30_000),
    AUTH_COPY.verify.resent(120_000),
  ],
  "verify.codeLabel": [AUTH_COPY.verify.codeLabel("email-otp"), AUTH_COPY.verify.codeLabel("totp-app")],
  "verify.codeDescription": [AUTH_COPY.verify.codeDescription(6, "email-otp", 30), AUTH_COPY.verify.codeDescription(6, "totp-app", 30)],
  "accountHome.description": [AUTH_COPY.accountHome.description("ada@example.com")],
  "passkeyEdit.heading": [
    AUTH_COPY.passkeyEdit.heading({ credential: createFakeAuthCredential({ label: null }) }),
    AUTH_COPY.passkeyEdit.heading({ credential: createFakeAuthCredential({ label: "Work laptop" }) }),
  ],
  "passkeyEnroll.description": [
    AUTH_COPY.passkeyEnroll.description(true, "ada@example.com"),
    AUTH_COPY.passkeyEnroll.description(false, "ada@example.com"),
  ],
  "totp.heading": [
    AUTH_COPY.totp.heading({ status: "unstarted", mode: "enroll", beginPath: "/b" }),
    AUTH_COPY.totp.heading({ status: "unstarted", mode: "replace", beginPath: "/b" }),
    AUTH_COPY.totp.heading({ status: "enrolling", ...ENROLLMENT }),
    AUTH_COPY.totp.heading({ status: "replacing", ...ENROLLMENT }),
    AUTH_COPY.totp.heading({ status: "enrolled", enrolledAt: 0 }),
  ],
  "totp.codeLabel": [AUTH_COPY.totp.codeLabel(6)],
  "totp.codeDescription": [AUTH_COPY.totp.codeDescription(30)],
  "recoveryCodes.heading": [
    AUTH_COPY.recoveryCodes.heading({ remaining: null }),
    AUTH_COPY.recoveryCodes.heading({ remaining: 0 }),
    AUTH_COPY.recoveryCodes.heading({ remaining: 5, stagedCode: "AAAA" }),
  ],
  "recoveryCodes.remaining": [AUTH_COPY.recoveryCodes.remaining(1), AUTH_COPY.recoveryCodes.remaining(9)],
  "emailChange.description": [AUTH_COPY.emailChange.description("ada@example.com")],
  "emailChange.sentDescription": [AUTH_COPY.emailChange.sentDescription("new@example.com", "ada@example.com")],
  "emailChangeConfirm.heading": [
    AUTH_COPY.emailChangeConfirm.heading({ status: "confirming", stage: "approve", address: "new@example.com", token: "t" }),
    AUTH_COPY.emailChangeConfirm.heading({ status: "confirming", stage: "move", address: "new@example.com", token: "t" }),
    AUTH_COPY.emailChangeConfirm.heading({ status: "forwarded", sentTo: "new@example.com" }),
    AUTH_COPY.emailChangeConfirm.heading({ status: "moved", address: "new@example.com" }),
    AUTH_COPY.emailChangeConfirm.heading({ status: "replaced" }),
    AUTH_COPY.emailChangeConfirm.heading({ status: "unusable" }),
  ],
  "emailChangeConfirm.approveDescription": [AUTH_COPY.emailChangeConfirm.approveDescription("new@example.com")],
  "emailChangeConfirm.confirmDescription": [AUTH_COPY.emailChangeConfirm.confirmDescription("new@example.com")],
  "emailChangeConfirm.forwardedDescription": [AUTH_COPY.emailChangeConfirm.forwardedDescription("new@example.com")],
  "emailChangeConfirm.movedDescription": [AUTH_COPY.emailChangeConfirm.movedDescription("new@example.com")],
  "factors.recoveredLeft": [AUTH_COPY.factors.recoveredLeft(1), AUTH_COPY.factors.recoveredLeft(4)],
  "sessions.verifiedWith": [AUTH_COPY.sessions.verifiedWith("passkey")],
  "activity.time": [AUTH_COPY.activity.time("14:05")],
  "admin.users.emptyTitle": [AUTH_COPY.admin.users.emptyTitle(false), AUTH_COPY.admin.users.emptyTitle(true)],
  "admin.users.emptyDescription": [AUTH_COPY.admin.users.emptyDescription(false), AUTH_COPY.admin.users.emptyDescription(true)],
  "admin.role": [AUTH_COPY.admin.role(true), AUTH_COPY.admin.role(false)],
  "admin.status": [AUTH_COPY.admin.status(true), AUTH_COPY.admin.status(false)],
  "admin.userEdit.roleSubmit": [AUTH_COPY.admin.userEdit.roleSubmit(true), AUTH_COPY.admin.userEdit.roleSubmit(false)],
  "admin.userEdit.locked": [AUTH_COPY.admin.userEdit.locked("Passkey")],
  "admin.userEdit.statusSubmit": [AUTH_COPY.admin.userEdit.statusSubmit(true), AUTH_COPY.admin.userEdit.statusSubmit(false)],
  "issuer.denied.heading": [AUTH_COPY.issuer.denied.heading("Notes")],
  "issuer.denied.description": [AUTH_COPY.issuer.denied.description("ada@example.com", "Notes")],
};

function walk(node: unknown, path: string, strings: string[], functions: string[]): void {
  if (typeof node === "string") strings.push(node);
  else if (typeof node === "function") functions.push(path);
  else if (typeof node === "object" && node !== null)
    for (const [key, value] of Object.entries(node)) walk(value, path === "" ? key : `${path}.${key}`, strings, functions);
}

const strings: string[] = [];
const functions: string[] = [];
walk(AUTH_COPY, "", strings, functions);

const EVERY_STRING = [
  ...strings,
  ...Object.values(SAMPLES).flat(),
  ...Object.values(FACTOR_LABEL),
  ...Object.values(EVENT_LABEL),
  ...Object.values(AUTH_NOTICE_COPY).flatMap((notice) => [notice.title, notice.description]),
];

const BRITISH =
  // warden-allow plain-language-us-spelling-code — the British spellings the rendered copy is checked against
  /colo(?:u)r|favour|behaviour|honour|centre\b|licence|cancell|recognis|organis|authoris|customis|realis[ei]|finalis|catalogue|enrol\b|enrolment/i;

describe("AUTH_COPY", () => {
  it("samples every function it holds", () => {
    expect(functions.toSorted()).toEqual(Object.keys(SAMPLES).toSorted());
  });

  it("never asks, apologizes or calls the visitor's input invalid", () => {
    expect(EVERY_STRING.filter((copy) => /please|sorry|invalid/i.test(copy))).toEqual([]);
  });

  it("spells in US English", () => {
    expect(EVERY_STRING.filter((copy) => BRITISH.test(copy))).toEqual([]);
  });

  it("fills a function's blanks with what it was handed, every branch returning text", () => {
    expect(
      Object.values(SAMPLES)
        .flat()
        .filter((copy) => copy.trim() === ""),
    ).toEqual([]);
    expect([AUTH_COPY.verify.resent(1000), AUTH_COPY.verify.resent(30_000), AUTH_COPY.verify.resent(120_000)]).toEqual([
      "If another code was due, it is on its way — check your inbox. You can ask again in 1 second.",
      "If another code was due, it is on its way — check your inbox. You can ask again in 30 seconds.",
      "If another code was due, it is on its way — check your inbox. You can ask again in 2 minutes.",
    ]);
  });

  it.each([
    { props: { remaining: null }, heading: "Set up recovery codes" },
    { props: { remaining: 0 }, heading: "Your recovery codes" },
    { props: { remaining: null, stagedCode: "AAAA" }, heading: "Save your recovery codes" },
    { props: { remaining: 5, stagedCode: "AAAA" }, heading: "Save your recovery codes" },
  ])("heads the recovery-code page $props as $heading", ({ props, heading }) => {
    expect(AUTH_COPY.recoveryCodes.heading(props)).toBe(heading);
  });

  it("names an unnamed passkey's page after no label at all", () => {
    expect(SAMPLES["passkeyEdit.heading"]).toEqual(["Unnamed passkey", "Work laptop"]);
  });

  it("states each page's description in one sentence", () => {
    const descriptions = [
      AUTH_COPY.signin.description,
      AUTH_COPY.signout.description,
      AUTH_COPY.unlock.description,
      AUTH_COPY.approval.description,
      AUTH_COPY.passkeyList.description,
      AUTH_COPY.totp.about,
      AUTH_COPY.totp.replacing,
      AUTH_COPY.totp.scan,
      AUTH_COPY.totp.scanReplacing,
      AUTH_COPY.recoveryCodes.about,
      AUTH_COPY.recoveryCodes.keepSafe,
      AUTH_COPY.factors.description,
      AUTH_COPY.sessions.description,
      AUTH_COPY.activity.description,
      ...SAMPLES["signup.description"]!,
      ...SAMPLES["verify.prompt"]!,
      ...SAMPLES["passkeyEnroll.description"]!,
      ...SAMPLES["recoveryCodes.remaining"]!,
      ...SAMPLES["emailChange.description"]!,
      ...SAMPLES["emailChangeConfirm.approveDescription"]!,
      ...SAMPLES["emailChangeConfirm.confirmDescription"]!,
    ];
    expect(descriptions.filter((copy) => /[.?!]\s+\S/.test(copy.replaceAll("example.com", "")))).toEqual([]);
  });
});

describe("authAdminRefusal", () => {
  it("words each outcome that refused a write, and none that did not", () => {
    expect([authAdminRefusal("stale"), authAdminRefusal("changed"), authAdminRefusal("unchanged")]).toEqual([
      AUTH_COPY.admin.refusal.stale,
      undefined,
      undefined,
    ]);
  });
});

const { Transpiler } = createRequire(import.meta.url)("bun") as {
  Transpiler: new (options: { loader: "tsx" }) => { transformSync(source: string): string };
};

const USER_FACING_PROPS = new Set([
  "children",
  "label",
  "placeholder",
  "title",
  "alt",
  "heading",
  "description",
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
]);

const OPENERS = new Set(["(", "[", "{"]);

const CLOSERS = new Set([")", "]", "}"]);

function propertyOf(code: string, masked: string, at: number): string | null {
  let i = at - 1;
  for (;;) {
    let depth = 0;
    let comma = -1;
    for (; i >= 0; i--) {
      const char = masked[i] ?? "";
      if (CLOSERS.has(char)) depth++;
      else if (OPENERS.has(char) && depth-- === 0) break;
      else if (char === "," && depth === 0 && comma === -1) comma = i;
    }
    if (i < 0) return null;
    if (masked[i] === "{") {
      const key = /^\s*(?:"([^"]+)"|([\w$-]+))\s*:/.exec(code.slice(comma === -1 ? i + 1 : comma + 1, at));
      return key?.[1] ?? key?.[2] ?? null;
    }
    if (/[\w$)\].]\s*$/.test(masked.slice(0, i))) return null;
    i--;
  }
}

function literalCopy(source: string): string[] {
  // Transpiled, JSX text is a `children` property, so one property walk judges text and attributes alike.
  const code = new Transpiler({ loader: "tsx" }).transformSync(source);
  const masked = blankSourceLiterals(code);
  return extractPlacedStringLiterals(code)
    .filter(({ text, start }) => {
      if (!/\p{L}/u.test(text)) return false;
      const before = code.slice(0, start - 1);
      const after = code.slice(start + text.length + 1);
      if (/\b(?:from|import)\s*$/.test(before) || /[!=]==?\s*$/.test(before) || /^\s*[!=]==?/.test(after)) return false;
      const prop = propertyOf(code, masked, start - 1);
      return (prop !== null && USER_FACING_PROPS.has(prop)) || /^\s*\p{Lu}\p{Ll}*(?:[\s.,!?']|$)/u.test(text);
    })
    .map(({ text }) => text);
}

const VIEW_SOURCES = [
  ...readdirSync(resolve(import.meta.dir, "views"))
    .filter((name) => /\.tsx?$/.test(name) && !isTestSource(name))
    .map((name) => resolve(import.meta.dir, "views", name)),
  resolve(import.meta.dir, "../issuer/front/views.tsx"),
];

describe("the auth views", () => {
  it.each([
    { label: "JSX text", source: "const V = () => <p>Hello there</p>;", found: ["Hello there"] },
    { label: "lowercase JSX text", source: "const V = () => <p>and finish later</p>;", found: ["and finish later"] },
    { label: "a ternary's branches", source: 'const V = ({ on }) => <p>{on ? "yes" : "no"}</p>;', found: ["yes", "no"] },
    { label: "an aria-label", source: "const V = () => <nav aria-label='main menu' />;", found: ["main menu"] },
    { label: "a label prop", source: "const V = () => <Table label='users' />;", found: ["users"] },
    { label: "a sentence in a constant", source: 'const REASON = "That was refused.";', found: ["That was refused."] },
  ])("finds $label", ({ source, found }) => {
    expect(literalCopy(source)).toEqual(found);
  });

  it.each([
    { label: "classes and data refs", source: "const V = () => <p class='text-sm font-semibold' data-ref='x-y' id='a-b'>{X.copy}</p>;" },
    { label: "a compared value", source: 'const V = ({ q }) => <p>{q === "admin" ? A : B}</p>;' },
    { label: "an index", source: 'const V = ({ r }) => <p>{r["last-admin"]}</p>;' },
    { label: "a call argument", source: 'const V = () => <p>{cn("mx-auto", "w-full")}</p>;' },
    { label: "punctuation between expressions", source: 'const V = () => <p>{a}{" · "}{b}</p>;' },
    { label: "an import", source: 'import { X } from "./Copy";' },
  ])("passes $label", ({ source }) => {
    expect(literalCopy(source)).toEqual([]);
  });

  it("render no literal copy: every word they draw is AUTH_COPY's", () => {
    expect(VIEW_SOURCES.flatMap((file) => literalCopy(readFileSync(file, "utf-8")).map((text) => `${file}: ${text}`))).toEqual([]);
  });
});
