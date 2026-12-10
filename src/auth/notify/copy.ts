import type { AuthFactorKind, AuthMessage, AuthNotifiedEventType, AuthSecurityNotice } from "../types";
import type { AuthMailCopy } from "./types";

const SIGN_OFF = "If this was not you, contact your administrator.";

const FACTOR_LABELS: Readonly<Record<AuthFactorKind, string>> = {
  "email-otp": "email code",
  passkey: "passkey",
  "recovery-code": "recovery code",
  "totp-app": "authenticator app",
};

// Keyed by `AuthNotifiedEventType`, so a notice type forge adds fails to compile here instead of mailing a blank.
const NOTICE_COPY: Readonly<Record<AuthNotifiedEventType, { readonly subject: string; readonly body: string }>> = {
  "factor-added": { subject: "A sign-in method was added", body: "A sign-in method was added to your account." },
  "factor-removed": { subject: "A sign-in method was removed", body: "A sign-in method was removed from your account." },
  "factor-replaced": { subject: "A sign-in method was replaced", body: "A sign-in method on your account was replaced." },
  "factor-locked": { subject: "A sign-in method was locked", body: "A sign-in method on your account was locked after too many wrong codes." },
  "factor-guesses": { subject: "Wrong codes were entered", body: "Wrong codes were entered for a sign-in method on your account." },
  "locks-cleared": { subject: "Locks were cleared", body: "The locks on your account's sign-in methods were cleared." },
  "recovery-codes-issued": { subject: "New recovery codes were issued", body: "New recovery codes were issued, and the old ones no longer work." },
  "recovery-code-used": { subject: "A recovery code was used", body: "A recovery code was used to sign in to your account." },
  "email-changed": { subject: "Your email address was changed", body: "The email address on your account was changed." },
  "admin-granted": { subject: "Administrator role granted", body: "Your account was given the administrator role." },
  "admin-revoked": { subject: "Administrator role removed", body: "The administrator role was removed from your account." },
  "factors-reset": { subject: "Your sign-in methods were reset", body: "An administrator reset the sign-in methods on your account." },
  "account-deactivated": { subject: "Your account was deactivated", body: "Your account was deactivated, and every session on it was signed out." },
  "account-reactivated": { subject: "Your account was reactivated", body: "Your account was reactivated." },
};

/** Builds the function that writes an epoch-millisecond time as `YYYY-MM-DD HH:mm <zone>`; an unknown zone throws here. @internal */
export function createAuthTimeFormatter(timeZone: string): (at: number) => string {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (at) => {
    const parts = format.formatToParts(at);
    const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")} ${timeZone}`;
  };
}

/** Forge's plain-text copy for one auth message, with times written by `formatTime`. @internal */
export function renderAuthMailCopy(message: AuthMessage, formatTime: (at: number) => string): AuthMailCopy {
  switch (message.kind) {
    case "otp":
      return {
        subject: "Your sign-in code",
        text: `Your sign-in code is ${message.code}\n\nIt expires at ${formatTime(message.expiresAt)}.\n\n${SIGN_OFF}`,
      };
    case "email-change":
      return {
        subject: "Confirm your new email address",
        text: `Open this link to confirm your new email address:\n\n${message.url}\n\nIt expires at ${formatTime(message.expiresAt)}.\n\n${SIGN_OFF}`,
      };
    case "otp-unlock":
      return {
        subject: "Unlock sign-in codes",
        text: `Sign-in codes for your account are locked after too many wrong codes. Open this link to unlock them:\n\n${message.url}\n\nThe link unlocks the codes and does not sign anyone in. It expires at ${formatTime(message.expiresAt)}.\n\n${SIGN_OFF}`,
      };
    case "security-event":
      return renderNotice(message.notice, formatTime);
  }
}

function renderNotice(notice: AuthSecurityNotice, formatTime: (at: number) => string): AuthMailCopy {
  const copy = NOTICE_COPY[notice.type];
  const lines = [
    copy.body,
    ...(notice.factorKind === null ? [] : [`Method: ${FACTOR_LABELS[notice.factorKind]}`]),
    ...(notice.type === "factor-guesses" ? [`${notice.guesses} wrong codes were entered since you last used it.`] : []),
    `When: ${formatTime(notice.at)}`,
    "",
    SIGN_OFF,
  ];
  return { subject: copy.subject, text: lines.join("\n") };
}
