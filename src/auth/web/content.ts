import type { OtpLength } from "../../ui/core/types";
import type { AdminUserFilter, AdminUserOutcome, AuthFactorKind, AuthSecurityEventType } from "../types";
import type {
  AuthNotice,
  EmailChangeConfirmState,
  PasskeyEditViewProps,
  RecoveryCodesViewProps,
  TotpEnrollState,
  VerifyViewProps,
} from "./views/types";

type VerifyStage = Pick<VerifyViewProps, "factor" | "codeSent">;

const SECOND_MS = 1000;
const MINUTE_SECONDS = 60;

const CODE_LENGTH: Readonly<Record<OtpLength, string>> = { 4: "a four", 5: "a five", 6: "a six", 7: "a seven", 8: "an eight" };

const UNNAMED_PASSKEY = "Unnamed passkey";

const VERIFY_PROMPT: Readonly<Record<Exclude<AuthFactorKind, "email-otp" | "totp-app">, string>> = {
  passkey: "Confirm with the passkey saved on this device.",
  "recovery-code": "Enter one of your recovery codes.",
};

function totpPrompt(brand: string | undefined): string {
  const shows = brand === undefined ? "the code it shows" : `the code it shows for ${brand}`;
  return `Open your authenticator app and enter ${shows} — nothing is sent by email.`;
}

function awaitsEmailedCode({ factor, codeSent }: VerifyStage): boolean {
  return factor === "email-otp" && codeSent !== false;
}

function waitFor(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / SECOND_MS));
  if (seconds < MINUTE_SECONDS) return seconds === 1 ? "1 second" : `${seconds} seconds`;
  const minutes = Math.ceil(seconds / MINUTE_SECONDS);
  return minutes === 1 ? "a minute" : `${minutes} minutes`;
}

function totpHeading(state: TotpEnrollState): string {
  switch (state.status) {
    case "enrolled":
      return "Your authenticator app";
    case "unstarted":
      return state.mode === "replace" ? "Replace your authenticator app" : "Add an authenticator app";
    case "enrolling":
      return "Set up your authenticator app";
    case "replacing":
      return "Set up your new authenticator app";
  }
}

function recoveryCodesHeading(props: Pick<RecoveryCodesViewProps, "remaining" | "stagedCode">): string {
  if (props.stagedCode !== undefined) return "Save your recovery codes";
  return props.remaining === null ? "Set up recovery codes" : "Your recovery codes";
}

function emailChangeConfirmHeading(state: EmailChangeConfirmState): string {
  switch (state.status) {
    case "confirming":
      return state.stage === "approve" ? "Approve the new email address" : "Confirm your new email address";
    case "forwarded":
      return "Check your new inbox";
    case "moved":
      return "Email address changed";
    case "replaced":
    case "unusable":
      return "Change your email address";
  }
}

/** What each factor is called on a page. @internal */
export const FACTOR_LABEL: Readonly<Record<AuthFactorKind, string>> = {
  "email-otp": "Emailed code",
  passkey: "Passkey",
  "recovery-code": "Recovery codes",
  "totp-app": "Authenticator app",
};

/** What each security event is called in the account's recent activity. @internal */
export const EVENT_LABEL: Readonly<Record<AuthSecurityEventType, string>> = {
  "signed-in": "Signed in",
  "stepped-up": "Verified again",
  "sessions-revoked": "Sessions signed out",
  "factor-added": "Factor added",
  "factor-removed": "Factor removed",
  "factor-replaced": "Factor replaced",
  "factor-locked": "Factor locked",
  "factor-guesses": "Many wrong codes entered",
  "otp-locked": "Sign-in codes locked",
  "locks-cleared": "Locks cleared",
  "recovery-codes-issued": "New recovery codes issued",
  "recovery-code-used": "Recovery code used",
  "email-changed": "Email address changed",
  "admin-granted": "Administrator role granted",
  "admin-revoked": "Administrator role removed",
  "factors-reset": "Factors reset",
  "account-deactivated": "Account deactivated",
  "account-reactivated": "Account reactivated",
};

/** The toast each completed account change is confirmed with on the page it lands on. @internal */
export const AUTH_NOTICE_COPY: Readonly<Record<AuthNotice, { readonly title: string; readonly description: string }>> = {
  "passkey-added": { title: "Passkey added", description: "You can sign in with it now." },
  "passkey-renamed": { title: "Passkey renamed", description: "Your passkey list shows the new name." },
  "passkey-removed": { title: "Passkey removed", description: "It no longer signs in to your account." },
  "totp-added": { title: "Authenticator app added", description: "Sign-ins can ask for a code from it." },
  "totp-replaced": { title: "Authenticator app replaced", description: "Codes from your old app no longer work." },
  "totp-removed": { title: "Authenticator app removed", description: "Its codes no longer work for this account." },
  "recovery-codes-saved": { title: "Recovery codes saved", description: "Use one if you can't reach your other sign-in methods." },
  "session-revoked": { title: "Session signed out", description: "That device has to sign in again." },
  "sessions-revoked": { title: "Other sessions signed out", description: "Every other device has to sign in again." },
};

/** Every word forge's auth views and the issuer's framed pages draw for themselves, one entry per view; a message an action or resolver hands a view as a prop is written where it is handed. @internal */
export const AUTH_COPY = {
  topBar: { account: "Account", passkeys: "Passkeys", totp: "Authenticator app", backToApp: (app: string) => `Back to ${app}` },
  journey: { continueTo: "Continue to", continue: (app: string | null) => (app === null ? "Continue" : `Continue to ${app}`) },
  setup: {
    step: { "email-otp": "Email", passkey: "Passkey", "recovery-code": "Recovery codes", "totp-app": "Authenticator app" },
    trail: (index: number, count: number) => `Step ${index + 1} of ${count}`,
  },
  formErrors: { problems: (count: number) => (count === 1 ? "1 problem to fix" : `${count} problems to fix`) },
  emailLabel: "Email address",
  goToSignin: "Go to sign-in",
  backToPasskeys: "Back to your passkeys",
  signin: {
    heading: (app: string | undefined) => (app === undefined ? "Sign in" : `Sign in to ${app}`),
    headingTo: "Sign in to",
    description: "We email you a single-use code — there is no password.",
    signup: "Create an account",
    unlockedTitle: "Sign-in codes unlocked",
    unlockedDescription: "Enter your email address to get a new code.",
    expiredTitle: "Your sign-in timed out",
    expiredDescription: "Sign in again to finish setting up your account.",
    failed: "Sign-in failed",
    submit: "Send a code",
  },
  signup: {
    heading: (app: string | undefined) => (app === undefined ? "Create your account" : `Create your ${app} account`),
    headingFor: ["Create your", "account"],
    description: (addsSecondFactor: boolean, digits: OtpLength) =>
      `We email you ${CODE_LENGTH[digits]}-digit code to confirm the address${addsSecondFactor ? ", then you add a second factor" : ""}.`,
    signin: "Sign in instead",
    failed: "We could not use that address",
    emailDescription: "This is the address you will sign in with.",
    submit: "Create account",
  },
  signout: { heading: "Sign out", description: "End your session on this device.", submit: "Sign out" },
  unlock: {
    heading: "Unlock sign-in codes",
    description: "Too many wrong codes stopped your sign-in codes; unlocking lets you ask for a new one, but does not sign you in.",
    refusedTitle: "This link can't be used",
    refusedDescription: "It has expired or was already used. Ask for a sign-in code and we will email you a new link.",
    submit: "Unlock sign-in codes",
  },
  verify: {
    heading: (stage: VerifyStage) => (awaitsEmailedCode(stage) ? "Check your email" : "Confirm it's you"),
    /** `brand` is the issuer label the authenticator app shows beside the code, the auth host's own name. */
    prompt: (stage: VerifyStage, digits: number, email: string | undefined, brand?: string) => {
      if (stage.factor === "totp-app") return totpPrompt(brand);
      if (stage.factor !== "email-otp") return VERIFY_PROMPT[stage.factor];
      if (stage.codeSent === false) return "Send yourself a code by email, then enter it here.";
      return `We sent a ${digits}-digit code to ${email ?? "your email address"}.`;
    },
    // Never "we sent one": a page that reported the difference would be telling an anonymous visitor
    // whether the address it just named has an account here.
    resent: (waitMs: number | undefined) => {
      const asked = "If another code was due, it is on its way — check your inbox.";
      return waitMs === undefined ? asked : `${asked} You can ask again in ${waitFor(waitMs)}.`;
    },
    choice: {
      "email-otp": "Use an emailed code instead",
      "totp-app": "Use your authenticator app instead",
      passkey: "Use a passkey instead",
      "recovery-code": "Use a recovery code instead",
    },
    differentEmail: "Use a different email",
    signout: "Not you? Sign out",
    send: "Send a code",
    resend: "Resend code",
    failed: "We could not confirm that",
    passkey: "Confirm with a passkey",
    passkeyUnsupported: "This browser cannot use passkeys. Open this page in a current Chrome, Edge, Firefox or Safari.",
    codeLabel: (factor: AuthFactorKind) => (factor === "totp-app" ? "Authenticator app code" : "Emailed code"),
    codeDescription: (digits: number, factor: AuthFactorKind, period: number) =>
      factor === "totp-app"
        ? `${digits} digits. Your app shows a new code every ${period} seconds.`
        : `${digits} digits. Spaces and dashes are ignored.`,
    submit: "Verify code",
  },
  approval: {
    heading: "Administrator approval",
    description: "Enter the administrator code to continue.",
    failed: "The code was not accepted",
    codeLabel: "Administrator code",
    submit: "Approve",
  },
  accountHome: {
    heading: "Your account",
    description: (email: string) => `Signed in as ${email}`,
    nav: "Account",
    rows: {
      factors: "Sign-in methods",
      passkeys: "Passkeys",
      totp: "Authenticator app",
      recoveryCodes: "Recovery codes",
      sessions: "Sessions",
      activity: "Recent activity",
      emailChange: "Email",
      administration: "Administration",
    },
  },
  passkeyEdit: {
    heading: (props: Pick<PasskeyEditViewProps, "credential">) => props.credential.label ?? UNNAMED_PASSKEY,
    added: "Added",
    failed: "The name was not saved",
    nameLabel: "Name",
    nameDescription: "This is how the passkey is named in your list.",
    submit: "Save name",
  },
  passkeyEnroll: {
    heading: "Add a passkey",
    description: (owed: boolean, email: string) =>
      owed
        ? `The account ${email} needs a second factor before you can continue.`
        : "Use this device's screen lock or a security key as a second factor.",
    notNow: "Not now?",
    finishLater: "and finish on a device you have on hand.",
    failed: "Enrollment failed",
    nameLabel: "Name this passkey",
    nameDescription: "So you can tell your devices apart later.",
    submit: "Create a passkey",
    unsupported: "This browser cannot create passkeys. Open this page in a current Chrome, Edge, Firefox or Safari.",
  },
  passkeyList: {
    heading: "Your passkeys",
    description: "A passkey confirms it's you with a device's screen lock or a security key, as a second factor.",
    unnamed: UNNAMED_PASSKEY,
    mandatory: "Your account requires a passkey. Add another before you remove this one.",
    added: "Added",
    lastUsed: "Last used",
    neverUsed: "Never used",
    rename: "Rename",
    remove: "Remove",
    add: "Add a passkey",
    failed: "We could not remove that passkey",
    backupTitle: "Add a backup passkey",
    backupDescription: "This is your only passkey. If you lose this device, you'll need a recovery code to finish signing in.",
    backupLink: "Add a second passkey on another device or a security key",
    section: "Registered passkeys",
    emptyTitle: "No passkeys yet",
    emptyDescription: "Add one to confirm it's you with this device's screen lock.",
  },
  totp: {
    heading: (state: TotpEnrollState) => totpHeading(state),
    about: "An authenticator app confirms it's you with a code that changes every few seconds, as a second factor.",
    replacing: "Your current app keeps working until you confirm a code from the new one.",
    scan: "Scan the QR code with your authenticator app, replacing any entry it already holds for this account.",
    scanReplacing: "Scan the QR code with your new authenticator app; your current one keeps working until you confirm a code.",
    mandatory: "Your account requires an authenticator app, so it can't be removed.",
    replaceInstead: "Replace it instead.",
    changedTitle: "Your authenticator app changed",
    restartTitle: "Start the setup again",
    removeFailed: "We could not remove your authenticator app",
    begin: "Set up authenticator app",
    beginReplace: "Set up the new app",
    enrolled: "Enrolled",
    confirmed: "Confirmed",
    replace: "Replace authenticator app",
    remove: "Remove authenticator app",
    keyLabel: "Can't scan it? Enter this key",
    copyKey: "Copy key",
    keyCopied: "Key copied",
    openApp: "Open in authenticator app",
    qrLabel: "QR code that adds this account to your authenticator app",
    codeLabel: (digits: number) => `Enter the ${digits}-digit code from the app`,
    codeDescription: (period: number) =>
      `The app shows a new code every ${period} seconds. The QR code and key are not shown again once you confirm one.`,
    submit: "Confirm the code",
  },
  recoveryCodes: {
    heading: (props: Pick<RecoveryCodesViewProps, "remaining" | "stagedCode">) => recoveryCodesHeading(props),
    about: "Each code works once, in place of a second factor you can't reach.",
    remaining: (remaining: number) =>
      remaining === 1 ? "You have 1 unused recovery code left." : `You have ${remaining} unused recovery codes left.`,
    keepSafe: "Keep these codes somewhere safe, such as a password manager — they won't be shown again.",
    oldCodes: "Your old codes keep working until you continue.",
    failed: "Your new codes were not saved",
    generate: "Generate recovery codes",
    regenerate: "Generate a new set",
    downloadLabel: "Download",
    copy: "Copy",
    copied: "Codes copied",
    print: "Print",
    saved: "I have saved my recovery codes",
    submit: "Continue",
    codeLabel: "Recovery code",
    codeDescription: "Spaces, dashes and letter case are ignored.",
  },
  emailChange: {
    heading: "Change your email address",
    description: (current: string) => `You sign in with ${current}.`,
    back: "Back to your account",
    failed: "Your address was not changed",
    emailLabel: "New email address",
    emailDescription: "We send a confirmation link there. Nothing changes until you open it.",
    submit: "Send confirmation link",
    sentTitle: "Confirmation sent",
    sentDescription: (sentTo: string, current: string) => `Open the link we sent to ${sentTo}. Until then you keep signing in with ${current}.`,
  },
  emailChangeConfirm: {
    heading: (state: EmailChangeConfirmState) => emailChangeConfirmHeading(state),
    approveDescription: (address: string) => `Someone signed in to your account asked to move it to ${address}; approve only if that was you.`,
    confirmDescription: (address: string) => `Once ${address} is the address you sign in with, every session signs out.`,
    approve: "Approve the change",
    confirm: "Confirm the new address",
    forwardedTitle: "One step left",
    forwardedDescription: (sentTo: string) => `We sent a link to ${sentTo}. Your address changes only once you open it there.`,
    movedTitle: "Address changed",
    movedDescription: (address: string) => `You now sign in with ${address}. Every session was signed out, so sign in again.`,
    replacedTitle: "This link was replaced",
    replacedDescription: "A newer request replaced it. Use the link in the latest email we sent.",
    unusableTitle: "This link can't be used",
    unusableDescription: "It has expired or was already used. Ask for the change again from your account.",
    toAccount: "Go to your account",
  },
  factors: {
    heading: "Sign-in methods",
    description: "How this account signs in, and the second factors that confirm it.",
    trigger: "Show factors",
    status: { always: "Always on", enrolled: "On", pending: "Unconfirmed", none: "Off" },
    lastUsed: "Last used",
    started: "Started",
    added: "Added",
    setUp: "Set up",
    manage: "Manage",
    sessions: "Sessions",
    refusedTitle: "That change was refused",
    recoveredTitle: "You signed in with a recovery code",
    recoveredLeft: (count: number) => (count === 1 ? "1 unused code left." : `${count} unused codes left.`),
    recoveredReplace: "Replace the sign-in method you lost, or continue and do it later from your account.",
    recoveredApp: "If it was your authenticator app,",
    recoveredAppLink: "replace it",
    emptyTitle: "No sign-in methods offered",
    emptyDescription: "This deployment offers none, so nothing can be enrolled here.",
    method: "Method",
    state: "Status",
    action: "Action",
    admin: "Administrator actions",
    clearLocks: "Clear locks",
    reset: "Reset second factors",
    resetConfirm: "Remove every second factor and recovery code on this account, and sign it out everywhere? This cannot be undone.",
  },
  sessions: {
    heading: "Your sessions",
    description: "Sign out any browser signed in to this account that you don't recognize.",
    table: "Active sessions",
    device: "Device",
    action: "Action",
    unknownDevice: "Unknown device",
    thisDevice: "This device",
    signedIn: "Signed in",
    lastActive: "Last active",
    verifiedWith: (factor: AuthFactorKind) => `Verified with ${FACTOR_LABEL[factor]}`,
    revoke: "Sign out",
    revokeOthers: "Sign out other sessions",
  },
  activity: {
    heading: "Recent activity",
    description: "Sign-ins and changes to how this account is secured.",
    table: "Recent activity",
    event: "Event",
    when: "When",
    time: (minute: string) => `${minute} UTC`,
    emptyTitle: "No activity recorded",
    emptyDescription: "Nothing has happened to this account in the time its activity is kept.",
    byAdmin: "by an administrator",
    pages: "Activity pages",
    older: "Older",
    olderLabel: "Older events",
    newest: "Newest",
  },
  admin: {
    usersHeading: "Users",
    elevateHeading: "Claim the administrator role",
    elevate: {
      description: "An administrator can promote, deactivate and delete every account in this deployment.",
      closedTitle: "The claim is closed",
      closedReason: "This deployment already has an administrator, so the first-admin claim is closed. Ask one of them to grant you the role.",
      submit: "Make me an administrator",
    },
    users: {
      searchLabel: "Search by email address",
      search: "Search",
      emptyTitle: (searched: boolean) => (searched ? "No account matches that search" : "No accounts yet"),
      emptyDescription: (searched: boolean) =>
        searched ? "Search matches a whole address or the start of one." : "An account appears here the first time someone signs up.",
      filteredTitle: "No account matches that filter",
      filters: "Show",
      everyone: "All",
      filter: { admins: "Administrators", deactivated: "Deactivated", locked: "Locked", unverified: "Unverified" } satisfies Record<
        AdminUserFilter,
        string
      >,
      showAll: "Show every account",
      table: "Users",
      email: "Email address",
      role: "Role",
      status: "Status",
      verified: "Email verified",
      created: "Created",
      access: "Apps",
      noAccess: "None granted",
      manage: "Manage",
      unverified: "Unverified",
      pages: "User pages",
      next: "Next page",
    },
    role: (isAdmin: boolean) => (isAdmin ? "Admin" : "Member"),
    cancel: "Cancel",
    status: (active: boolean) => (active ? "Active" : "Deactivated"),
    userEdit: {
      created: "Created",
      verified: "Address verified",
      neverVerified: "Address never verified",
      roleSubmit: (isAdmin: boolean) => (isAdmin ? "Remove the admin role" : "Grant the admin role"),
      statusSubmit: (active: boolean) => (active ? "Deactivate this account" : "Reactivate this account"),
      deleteSubmit: "Delete this account",
      deleteConfirm: "Delete this account and everything held for it? This cannot be undone.",
      accessHeading: "App access",
      accessManage: "Change access",
      accessEmpty: "No access granted yet. An open app still lets this account in, and grants it access at its first sign-in.",
      accessDisabled: "App disabled",
      sessionsHeading: "Sessions",
      sessionsNote:
        "Ending a session signs its whole browser out, of this host and of every app. To keep someone out of one app, revoke their access; make an open app invite-only first.",
      sessionsEmpty: "This account is signed in nowhere.",
      sessionsOwn: "Your own sessions",
      sessionsTable: "Live sessions",
      sessionApps: "Apps",
      sessionNoApps: "None",
      sessionRevoke: "End session",
      sessionsRevoke: "End every session",
      sessionsConfirm: "Sign this account out of every browser and every app? They can sign in again.",
      methodsHeading: "Sign-in methods",
      methodsManage: "Reset or unlock",
      methodsOwn: "Your own sign-in methods",
      locked: (methods: string) => `Locked after too many wrong codes: ${methods}.`,
      activityHeading: "Recent activity",
      activityEmpty: "Nothing recorded yet.",
      selfDeactivate: "This is your own account — deactivating it would sign you out of this console.",
      selfSessions: "These are your own sessions, so nothing was ended. End them from your account's session list.",
      selfDelete: "This is your own account — ask another admin to delete it.",
    },
    refusal: {
      "last-admin-demote": "This is the last admin who can still sign in — promote another admin before removing this role.",
      "last-admin-deactivate": "This is the last admin who can still sign in — promote another admin before deactivating this account.",
      "last-admin-delete": "This is the last admin who can still sign in — promote another admin before deleting this account.",
      "not-found": "That account no longer exists, so nothing was changed.",
      referenced: "This account still owns records in this app — remove or transfer them before deleting it.",
      self: "That would have locked you out of your own account, so nothing was changed.",
      stale: "This account changed since the page was loaded, so nothing was changed. Review it as it is now and try again.",
    } satisfies Readonly<Partial<Record<AdminUserOutcome, string>>>,
  },
  // The visitor arrived from an app they trust, so the copy names the request, never the address
  // the app asked for: echoing an unregistered URL would lend it the auth host's credibility.
  issuer: {
    refused: {
      malformed: {
        title: "This sign-in link can't be used",
        detail: "The app that sent you here built the request wrongly. Go back and try again.",
      },
      "unknown-client": {
        title: "This app cannot sign you in here",
        detail: "The app that sent you here is not registered with this sign-in service.",
      },
      "unregistered-redirect": {
        title: "This sign-in link can't be used",
        detail: "The app that sent you here asked to return to an address it has not registered.",
      },
      "unregistered-post-logout": {
        title: "This sign-out link can't be used",
        detail: "The app that sent you here asked to return to an address it has not registered.",
      },
    },
    denied: {
      heading: (clientName: string) => `You do not have access to ${clientName}`,
      description: (email: string, clientName: string) =>
        `You are signed in as ${email}. Ask an administrator of ${clientName} for access, or sign in with another account.`,
      signOut: "Sign out",
    },
  },
} as const;

/** Why an administrative write that answered `outcome` was refused, in the console's words, or `undefined` for an outcome that refused nothing. @internal */
export function authAdminRefusal(outcome: AdminUserOutcome): string | undefined {
  const refusals: Readonly<Partial<Record<AdminUserOutcome, string>>> = AUTH_COPY.admin.refusal;
  return refusals[outcome];
}
