import type { JSXNode } from "../../../render/jsx/types";
import type { ButtonProps } from "../../../ui/core/types";
import type { ForgeIcon } from "../../../ui/core/types";
import type { OtpLength } from "../../../ui/core/types";
import type { TotpAppEnrollment } from "../../factors/types";
import type { AuthEmailChangeStage } from "../../flows/types";
import type { AdminUserFilter } from "../../types";
import type { AdminUserOutcome } from "../../types";
import type { AuthUser } from "../../types";
import type { AuthCredential } from "../../types";
import type { AuthSessionRecord } from "../../types";
import type { AuthSecurityEvent } from "../../types";
import type { PasskeyMode } from "../../types";
import type { AuthFactorKind } from "../../types";
import type { AuthAdminPaths } from "../types";
import type { AuthAccountPaths } from "../types";
import type { AuthConsoleAccess } from "../types";
/** The CSRF header and field every auth form's props carry. @public */
export type AuthCsrfHeaderProps = {
  /** The header the app's CSRF policy checks the token on, when the app renamed it. */
  readonly csrfHeader?: string | undefined;
  /** The field the app's CSRF policy reads the token from, when the app renamed it. */
  readonly csrfField?: string | undefined;
};

/** The auth host's name and optional logo, drawn at the left of the top bar of every page `AuthLayout` frames. @public */
export interface AuthBrand {
  readonly name: string;
  /** An image URL drawn beside the name, which already names the host, so the image is decorative. */
  readonly logo?: string | undefined;
}

/** The one ghost link at the right of the top bar: `up` to a parent page, or `app` back to the registered app. @public */
export interface AuthTopBarLink {
  readonly href: string;
  readonly label: string;
  readonly kind: "up" | "app";
}

/** A completed account change the next page confirms in a toast, carried across the redirect in the session's flash. @public */
export type AuthNotice =
  | "passkey-added"
  | "passkey-renamed"
  | "passkey-removed"
  | "totp-added"
  | "totp-replaced"
  | "totp-removed"
  | "recovery-codes-saved"
  | "session-revoked"
  | "sessions-revoked";

/** What a full auth page draws around its step: the top bar's brand and link, and the notice under it; `resolveAuthView` fills it. @public */
export interface AuthTopBar {
  readonly brand?: AuthBrand | undefined;
  readonly link?: AuthTopBarLink | undefined;
  /** The change the POST before this page made, confirmed above the column. */
  readonly notice?: AuthNotice | undefined;
}

/** What every auth view accepts so a host page can place it. @public */
export interface AuthViewChrome {
  /** Composed onto the root after the view's own classes, so the caller's width or margin wins. */
  readonly class?: string | undefined;
  /** Heading level, from the view's place in the host document. Never from its size. Defaults to `1`. */
  readonly level?: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
  /** The top bar's brand, link and notice, drawn only at `level` 1, where the view is the whole page. */
  readonly topBar?: AuthTopBar | undefined;
}

/** The new-account setup a page is a step of: the factors it enrolls in order, the primary first and the recovery codes last. @public */
export type AuthOnboarding = { readonly steps: readonly AuthFactorKind[] };

/** The registered app a sign-in journey continues to, which the journey and recovery pages name in their header. @public */
export type AuthJourneyProps = {
  /** The client's registered name, present only when the return-to resolved to a registered app. */
  readonly appName?: string | undefined;
};

/** What the auth page layout renders: the top bar, then one column of steps. @public */
export type AuthLayoutProps = {
  /** Put on the `<main>`, which a view that swaps itself in place targets. */
  readonly id?: string | undefined;
  /** The top bar's brand and link, and the notice under it; the bar keeps its place without either. */
  readonly topBar?: AuthTopBar | undefined;
  /** Composed onto the `<main>` after the layout's own classes. */
  readonly class?: string | undefined;
  readonly children?: JSXNode | undefined;
};

/** What one auth step renders: the task's heading, then its body, its primary action and its secondary links. @public */
export type AuthStepProps = Omit<AuthViewChrome, "topBar"> & {
  readonly id?: string | undefined;
  /** Names the task, in the words the page title repeats. */
  readonly heading: JSXNode;
  readonly description?: JSXNode | undefined;
  /** Above the heading, usually an `AuthStepIndicator`. */
  readonly progress?: JSXNode | undefined;
  /** The primary action, stretched to the column's width. A submit outside its form names it with `form`. */
  readonly action?: JSXNode | undefined;
  /** The secondary links, in one row under the action. */
  readonly links?: JSXNode | undefined;
  readonly children?: JSXNode | undefined;
};

/** What one section of an account page renders: its heading, one level below the page's, and its body. @public */
export type AuthAccountSectionProps = {
  /** Put on the `<section>`; its heading takes `{id}-heading`, which labels the section. */
  readonly id: string;
  readonly heading: JSXNode;
  /** The heading's level, one below the page's own — `nestedHeadingLevel` of the view's `level`. */
  readonly level: NonNullable<AuthViewChrome["level"]>;
  readonly description?: JSXNode | undefined;
  /** Beside the heading: one control acting on the whole section. */
  readonly action?: JSXNode | undefined;
  readonly class?: string | undefined;
  readonly children?: JSXNode | undefined;
};

/** One field's refusal, which the form's error summary links to by the field's name. @internal */
export type AuthFieldRefusal = { readonly name: string; readonly message: string | undefined };

/** What a journey form's errors render: the attempt's refusal, then the summary of its refused fields. @internal */
export type AuthFormErrorsProps = {
  /** Names the attempt's refusal, which `error` explains. */
  readonly title: string;
  readonly error: string | undefined;
  readonly fields: readonly AuthFieldRefusal[];
  readonly icon: ForgeIcon<"alert">;
};

/** What the step indicator renders: every step's name, and which one the visitor is on. @public */
export type AuthStepIndicatorProps = {
  readonly steps: readonly string[];
  /** The zero-based index of the visitor's step; those before it read as complete. */
  readonly current: number;
  /** Names the trail, which no list takes from its contents. */
  readonly label: string;
  readonly class?: string | undefined;
};

/** A link back to a registered app: its name and the origin the link leads to. @public */
export interface AuthReturnLink {
  /** The client's registered name, which the link text shows. */
  readonly name: string;
  /** The origin of the client's first registered redirect URI. */
  readonly href: string;
}

/** Where a page sends the visitor on once they are done there, and the registered app it leads back to. @public */
export interface AuthOnward {
  /** A same-origin path, already cleaned of anything that would leave the auth host. */
  readonly href: string;
  /** The registered app the path continues to, or `null` when it names none. */
  readonly appName: string | null;
}

/** What the continue button renders. @internal */
export interface AuthContinueProps {
  readonly onward: AuthOnward;
  readonly class?: string | undefined;
}

/** What the first-admin elevation page renders. @public */
export type AdminElevateViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    /** Admins who could still sign in; the claim is open only while this is zero. */
    readonly adminCount: number;
    readonly paths: AuthAdminPaths;
    readonly csrfToken: string;
    readonly icon: ForgeIcon<"alert">;
  };

/** What the administrator approval prompt renders. @public */
export type ApprovalViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    /** The prompt's own path, carrying the return-to the request arrived with. */
    readonly submitPath: string;
    readonly csrfToken: string;
    /** A refused code, in the web layer's words — a wrong code and a failed challenge read alike. */
    readonly fieldError?: string | undefined;
    readonly turnstile?: AuthTurnstileWidget | undefined;
    readonly icon: ForgeIcon<"alert">;
  };

/** What the administrative account page renders. @public */
export type AdminUserEditViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    readonly user: AuthUser;
    /** Whether this account is the last admin who could still sign in, read off `AdminUserStore.countAdmins`. */
    readonly lastAdmin: boolean;
    /** Whether the administrator reading this page *is* this account, which is what the self-lockout controls are disabled on. */
    readonly self: boolean;
    /** What an administrative write last reported for this account, or `null` on a plain page load. */
    readonly outcome: AdminUserOutcome | null;
    readonly paths: AuthAdminPaths;
    /** Bound to `paths.users.update`, for the role and status forms. */
    readonly csrfToken: string;
    /** Bound to `paths.users.remove`, for the deletion form. */
    readonly removeToken: string;
    /** A refusal `outcome` has no words for, shown in its place. */
    readonly error?: string | undefined;
    /** What the admin console adds to the page; absent where the deployment mounts none. */
    readonly console?: AdminUserConsole | undefined;
    readonly icon: ForgeIcon<"alert">;
  };

/** One live browser session of the account, and the names of the apps signed in to under it. @public */
export interface AdminUserSession {
  readonly session: AuthSessionRecord;
  readonly apps: readonly string[];
}

/** What the admin console adds to one account's page. @public */
export interface AdminUserConsole {
  readonly access: readonly AuthConsoleAccess[];
  /** The page changing which apps the account may sign in to. */
  readonly accessPath: string;
  readonly sessions: readonly AdminUserSession[];
  /** The administrator's own session list, linked in place of the revoke forms on their own account. */
  readonly ownSessionsPath: string;
  readonly ownFactorsPath: string;
  /** The forms ending one session and every session, each token bound to its own path, or `null` on the administrator's own account. */
  readonly revoke: { readonly onePath: string; readonly oneToken: string; readonly allPath: string; readonly allToken: string } | null;
  readonly factors: readonly AuthFactorRow[];
  /** The page resetting the account's factors and clearing its locks. */
  readonly factorsPath: string;
  /** The factor kinds a run of wrong codes has locked. */
  readonly locks: readonly AuthFactorKind[];
  /** The account's newest security events, newest first. */
  readonly events: readonly AuthSecurityEvent[];
}

/** What the administrative user listing renders. @public */
export type AdminUsersViewProps = AuthViewChrome & {
  readonly users: readonly AuthUser[];
  /** The search term this page was read with; empty when the listing is unfiltered. */
  readonly query: string;
  /** Where the next page starts after — the last user's id for a listing, its `emailKey` for a search — or `null` when this page is the last one. */
  readonly nextCursor: string | null;
  /** What the admin console adds to the listing; absent where the deployment mounts none. */
  readonly console?: AdminUsersConsole | undefined;
  readonly paths: AuthAdminPaths;
  readonly icon: ForgeIcon<"chevron-right">;
};

/** What the admin console adds to the user listing. @public */
export interface AdminUsersConsole {
  /** Each listed account's apps by account id; an account with none has no entry. */
  readonly access: ReadonlyMap<string, readonly AuthConsoleAccess[]>;
  /** The filter this page was read with, or `null` for every account and for a search. */
  readonly filter: AdminUserFilter | null;
}

/** Where one factor stands on an account, `always` being an implicit factor that offering alone enrolls. @public */
export type AuthFactorState = "always" | "enrolled" | "pending" | "none";

/** One offered factor as a page reports it. @public */
export interface AuthFactorRow {
  readonly kind: AuthFactorKind;
  readonly state: AuthFactorState;
  /** When the enrollment was confirmed, or started for a `pending` one; `null` where there is no enrollment row. */
  readonly at: number | null;
  /** When the factor last signed this account in: a passkey row's newest credential use, `null` for every other kind and for one never used. */
  readonly lastUsedAt: number | null;
}

/** What the button that fetches the factors panel needs. @public */
export type AuthFactorsTriggerProps = {
  /** The fragment route this presses to — the account holder's own, or the administrative one for a named account. */
  readonly loadPath: string;
  /** Overrides the button's own wording, for a host that names the panel differently. */
  readonly label?: string | undefined;
  readonly class?: string | undefined;
};

/** A form an administrator acts on another account's factors with: the reset, or clearing its locks. @public */
export type AuthFactorsResetForm = AuthCsrfHeaderProps & { readonly path: string; readonly csrfToken: string };

/** What the factors panel renders — the same shape for the account holder and for an administrator. @public */
export type AuthFactorsViewProps = AuthViewChrome & {
  readonly factors: readonly AuthFactorRow[];
  /** The holder's own management pages, absent when an administrator is reading someone else's account. */
  readonly manage?: AuthAccountPaths | undefined;
  /** Unused recovery codes left after a step-up by one, which is what makes the panel explain the repair. */
  readonly recovered?: number | undefined;
  /** Where the visitor goes on to when the repair can wait, carried from the step-up the recovery code finished. */
  readonly onward?: AuthOnward | undefined;
  /** Where the repair replaces the holder's authenticator app in place, set beside `recovered` when they hold one the factor can replace. */
  readonly replaceAppPath?: string | undefined;
  /** Offered to an administrator reading someone else's account, never to the account holder. */
  readonly reset?: AuthFactorsResetForm | undefined;
  /** Offered to an administrator reading someone else's account, never to the account holder. */
  readonly clearLocks?: AuthFactorsResetForm | undefined;
  /** Why an administrator's reset or clear-locks was refused, shown at the top of the panel it answers with. */
  readonly error?: string | undefined;
  /** Draws the panel without `AuthLayout`, for a page whose own frame holds the `<main>`. */
  readonly bare?: boolean | undefined;
  readonly icon: ForgeIcon<"key">;
};

/** What the email-change page renders. @public */
export type EmailChangeViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    /** The address in force now, so the visitor can see what they are replacing. */
    readonly currentEmail: string;
    readonly submitPath: string;
    readonly accountPath: string;
    readonly csrfToken: string;
    /** The new address the visitor already typed, kept across a refusal. */
    readonly email?: string | undefined;
    readonly fieldError?: string | undefined;
    readonly turnstile?: AuthTurnstileWidget | undefined;
    /** A refusal about the attempt as a whole. */
    readonly error?: string | undefined;
    /** Set once the confirmation has gone out, so the page reports the outcome rather than repeating the form. */
    readonly sentTo?: string | undefined;
    readonly icon: ForgeIcon<"alert" | "mail">;
  };

/** What the email-change confirmation page shows: the form a link opens, what answering it did, or why the link cannot be used. @public */
export type EmailChangeConfirmState =
  | {
      readonly status: "confirming";
      readonly stage: AuthEmailChangeStage;
      /** The address the account moves to. */
      readonly address: string;
      /** The link's own token, posted back so `confirm` can burn it. */
      readonly token: string;
    }
  | {
      readonly status: "forwarded";
      /** The new address the second link went to. */
      readonly sentTo: string;
    }
  | {
      readonly status: "moved";
      /** The address the account now signs in with. */
      readonly address: string;
    }
  | { readonly status: "replaced" }
  | { readonly status: "unusable" };

/** What the email-change confirmation page renders. @public */
export type EmailChangeConfirmViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    readonly state: EmailChangeConfirmState;
    /** Where the form posts, from `createAuthPaths(...).account.emailChangeConfirm.submit()`. */
    readonly submitPath: string;
    /** Where a moved account and a link that cannot be used send the visitor. */
    readonly signinPath: string;
    /** The way off a link still being answered, or one forwarded to the new inbox: the account home. */
    readonly accountPath: string;
    readonly csrfToken: string;
    readonly icon: ForgeIcon<"alert" | "mail">;
  };

/** What the passkey rename page renders. @public */
export type PasskeyEditViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    readonly credential: AuthCredential;
    readonly renamePath: string;
    readonly cancelPath: string;
    readonly csrfToken: string;
    readonly fieldError?: string | undefined;
    readonly icon: ForgeIcon<"alert">;
  };

/** Everything the browser controller reads off the ceremony's scope root. @public */
export type AuthPasskeyContract = AuthCsrfHeaderProps & {
  readonly mode: PasskeyMode;
  readonly optionsPath: string;
  readonly verifyPath: string;
  /** Minted for `optionsPath` alone — the CSRF policy binds a token to one path. */
  readonly optionsToken: string;
  /** Minted for `verifyPath` alone, and never the same value as `optionsToken`. */
  readonly verifyToken: string;
  readonly redirect?: string | undefined;
};

/** What the passkey enrollment page renders. @public */
export type PasskeyEnrollViewProps = AuthViewChrome &
  AuthCsrfHeaderProps &
  AuthJourneyProps & {
    readonly contract: AuthPasskeyContract;
    /** The way off the page: a sign-out form for an owed enrollment, whose POST needs its own token, or a link back for an optional one. */
    readonly exit:
      | { readonly kind: "signout"; readonly path: string; readonly csrfToken: string }
      | { readonly kind: "back"; readonly path: string };
    /** The address the enrollment is being made for, shown so the visitor can tell whose account it is. */
    readonly email: string;
    /** A refusal about the attempt as a whole, in this view's own words. */
    readonly error?: string | undefined;
    readonly icon: ForgeIcon<"alert" | "key">;
  };

/** One registered passkey and the token authorizing the writes on it. @public */
export type PasskeyRow = { readonly credential: AuthCredential; readonly csrfToken: string };

/** What the passkey management page renders. @public */
export type PasskeyListViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    readonly rows: readonly PasskeyRow[];
    /** Set when passkeys are mandatory and the visitor holds one, which disables removing it. */
    readonly mandatory: boolean;
    readonly paths: AuthAccountPaths;
    /** Where a passkey is enrolled from the account pages — `defineAccountRoutes`' `passkeyEnroll`. */
    readonly enrollPath: string;
    /** Set when the visitor holds exactly one passkey, so losing that device leaves only a recovery code. */
    readonly backupPrompt: boolean;
    /** A refused removal, in the web layer's words. */
    readonly error?: string | undefined;
    readonly icon: ForgeIcon<"alert">;
  };

/** What the session list renders: every live session, one sign-out form per other row and one for all of them. @public */
export type SessionListViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    readonly rows: readonly AuthSessionRecord[];
    /** The public id of the session this page is being read from, which is marked and offered no sign-out. */
    readonly currentId: string;
    readonly revokePath: string;
    /** One token for every row's form, since each names its session in a field rather than the path. */
    readonly revokeToken: string;
    readonly revokeOthersPath: string;
    readonly revokeOthersToken: string;
  };

/** What the account home renders: who is signed in, and a row per account page; the way back to the app is `topBar.link`. @public */
export type AccountHomeViewProps = AuthViewChrome & {
  readonly email: string;
  readonly paths: AuthAccountPaths;
  /** The factors the deployment offers, which decide whether the passkey, authenticator-app and recovery-code rows show. */
  readonly offered: readonly AuthFactorKind[];
  /** Where the Administration row leads, set only for an administrator of a deployment mounting the admin console. */
  readonly adminPath?: string | undefined;
  readonly icon: ForgeIcon<"chevron-right">;
};

/** What the security event list renders: one page of an account's events, in the order given, and the links to the pages beside it. @public */
export type SecurityEventListViewProps = AuthViewChrome & {
  /** As `AuthSecurityEventStore.listByUser` answers them, newest first. */
  readonly rows: readonly AuthSecurityEvent[];
  /** The page of events older than the last row, or `null` when this page is the oldest. */
  readonly olderPath: string | null;
  /** The first page, or `null` when this page is the first. */
  readonly newestPath: string | null;
  readonly icon: ForgeIcon<"chevron-right">;
};

/** What the recovery-code page renders: the codes left, and a new set shown once until the user confirms they saved it. @public */
export type RecoveryCodesViewProps = AuthViewChrome &
  AuthCsrfHeaderProps &
  AuthJourneyProps & {
    /** Unused codes of the confirmed set, or `null` where no set has been confirmed yet. */
    readonly remaining: number | null;
    /** The setup this page ends, drawn as a step trail; absent outside an owed onboarding. */
    readonly onboarding?: AuthOnboarding | undefined;
    readonly generatePath: string;
    readonly generateToken: string;
    /** The staged set, present only on the render that issued it. */
    readonly issued?: readonly string[] | undefined;
    /** A code of the staged set, which the confirmation posts back to name it; the confirmation renders only where this is set. */
    readonly stagedCode?: string | undefined;
    readonly confirmPath: string;
    readonly confirmToken: string;
    /** A confirmation refused for its box left cleared, in the web layer's words. */
    readonly fieldError?: string | undefined;
    /** A confirmation refused because the staged set is gone, in the web layer's words. */
    readonly error?: string | undefined;
    /** The auth host's name, which the saved file is named after. */
    readonly host?: string | undefined;
    readonly icon: ForgeIcon<"alert">;
  };

/** One factor a visitor may pick, and the page that asks for it or enrolls it. @public */
export type AuthFactorChoice = { readonly kind: AuthFactorKind; readonly href: string };

/** The public half of a Turnstile challenge a form renders: the site key and the action it is bound to. @public */
export type AuthTurnstileWidget = { readonly siteKey: string; readonly action: string };

/** What the sign-in page renders. @public */
export type SigninViewProps = AuthViewChrome &
  AuthCsrfHeaderProps &
  AuthJourneyProps & {
    readonly submitPath: string;
    readonly signupPath: string;
    readonly csrfToken: string;
    /** The address the visitor already typed, so a refusal does not empty the field. */
    readonly email?: string | undefined;
    /** A refusal about the address itself, in this view's own words — `describeValidationIssue` names a field and nothing more. */
    readonly fieldError?: string | undefined;
    /** A refusal about the attempt as a whole: a rate limit, a refused code. */
    readonly error?: string | undefined;
    readonly turnstile?: AuthTurnstileWidget | undefined;
    /** Set where an unlock link just cleared the account's emailed-code lock, so the page says a code may be asked for again. */
    readonly unlocked?: boolean | undefined;
    /** Set where a sign-in was ended because it went stale before the account's first second factor, so the page says why it asks again. */
    readonly expired?: boolean | undefined;
    readonly icon: ForgeIcon<"alert" | "mail">;
  };

/** What the sign-up page renders. @public */
export type SignupViewProps = AuthViewChrome &
  AuthCsrfHeaderProps &
  AuthJourneyProps & {
    readonly submitPath: string;
    readonly signinPath: string;
    readonly csrfToken: string;
    readonly email?: string | undefined;
    readonly fieldError?: string | undefined;
    /** A refusal about the attempt as a whole. */
    readonly error?: string | undefined;
    /** Whether the visitor adds a second factor after confirming the address, which they do where one is required of everyone. */
    readonly addsSecondFactor: boolean;
    /** How long the emailed code is, read off the primary factor. Defaults to the six digits forge's own OTP uses. */
    readonly codeDigits?: OtpLength | undefined;
    readonly turnstile?: AuthTurnstileWidget | undefined;
    readonly icon: ForgeIcon<"alert">;
  };

/** Where the owed storage clear is posted, and the token and header that authorize it. @public */
export type AuthSiteDataProps = {
  /** The POST-only route from `createAuthPaths(...).auth.signoutSiteData()`. */
  readonly path: string;
  readonly csrfToken: string;
  /** The header the app's CSRF policy checks the token on, stated even when it is the default. */
  readonly csrfHeader: string;
};

/** What the control that ends a session needs, and the knobs a host places it with. @public */
export type AuthSignoutProps = AuthCsrfHeaderProps & {
  /** Where the form posts, from `createAuthPaths(...).auth.signout()`. */
  readonly action: string;
  /** The token authorizing that POST; without one the CSRF policy refuses it. */
  readonly csrfToken: string;
  /** Overrides the button's own wording, for a host that names the action differently. */
  readonly label?: string | undefined;
  readonly tone?: ButtonProps["tone"];
  readonly appearance?: ButtonProps["appearance"];
  readonly size?: ButtonProps["size"];
  /** Marks the button an item of the menu it sits in — what a navbar slot needs, and a card footer does not. */
  readonly menuitem?: boolean | undefined;
  /** Composed onto the button, not the form it submits: the form is a wrapper with no box of its own. */
  readonly class?: string | undefined;
};

/** What the sign-out confirmation page renders. @public */
export type SignoutConfirmViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    /** Where the form posts, from `createAuthPaths(...).auth.signout()`. */
    readonly submitPath: string;
    readonly csrfToken: string;
  };

/** What the page an emailed-code unlock link opens renders. @public */
export type UnlockViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    /** Where the form posts, from `createAuthPaths(...).auth.unlockSubmit()`. */
    readonly submitPath: string;
    readonly signinPath: string;
    readonly csrfToken: string;
    /** The link's own token, posted back so `confirm` can burn it, or `null` where it cannot be used. */
    readonly token: string | null;
    readonly icon: ForgeIcon<"alert">;
  };

/** Which authenticator-app page state is rendering; only the enrolling one carries the secret. @public */
export type TotpEnrollState =
  | { readonly status: "unstarted"; readonly mode: "enroll" | "replace"; readonly beginPath: string }
  | ({ readonly status: "enrolling" } & TotpAppEnrollment)
  | ({ readonly status: "replacing" } & TotpAppEnrollment)
  | { readonly status: "enrolled"; readonly enrolledAt: number };

/** What the authenticator-app page renders. @public */
export type TotpEnrollViewProps = AuthViewChrome &
  AuthCsrfHeaderProps &
  AuthJourneyProps & {
    readonly state: TotpEnrollState;
    /** The setup this page is a step of, drawn as a step trail; absent outside an owed onboarding. */
    readonly onboarding?: AuthOnboarding | undefined;
    /** Where the confirmation code is posted — the replacement's own confirmation while `replacing`. */
    readonly enrollPath: string;
    /** Where the settled enrollment is deleted, absent where removal is not offered. */
    readonly removePath?: string | undefined;
    /** The page that replaces the settled enrollment's app, absent where replacing is not offered. */
    readonly replacePath?: string | undefined;
    readonly csrfToken: string;
    /** Set when the authenticator app is mandatory, which disables removing the settled enrollment. */
    readonly mandatory: boolean;
    /** How wide the code field is, read off the factor. Defaults to the six digits forge's own factor asks for. */
    readonly codeDigits?: OtpLength | undefined;
    /** How often the app refreshes the code, in seconds, read off the factor. Defaults to the thirty seconds forge's own factor uses. */
    readonly codePeriodSeconds?: number | undefined;
    /** Copy for a rejected confirmation code; the view owns the wording, since `describeValidationIssue` returns only a field name. */
    readonly fieldError?: string | undefined;
    /** A refused removal, or a replacement whose row went first, in the web layer's words. */
    readonly error?: string | undefined;
    readonly icon: ForgeIcon<"alert">;
  };

/** What the verification page renders. @public */
export type VerifyViewProps = AuthViewChrome &
  AuthCsrfHeaderProps &
  AuthJourneyProps & {
    /** Which enrolled factor is being presented; a `passkey` step-up is a ceremony, not a code. */
    readonly factor: AuthFactorKind;
    /** How wide the code field is, read off the factor being presented. Defaults to the six digits forge's own OTP uses. */
    readonly codeDigits?: OtpLength | undefined;
    /** The ceremony contract, required when `factor` is `passkey`. */
    readonly passkey?: AuthPasskeyContract | undefined;
    /** Every confirmed factor this step-up may be met with, `factor` included; absent unless there is another to switch to. */
    readonly choices?: readonly AuthFactorChoice[] | undefined;
    readonly submitPath: string;
    /** Where a new code is asked for, given only for an emailed code. */
    readonly resendPath?: string | undefined;
    readonly signinPath: string;
    /** The sign-out confirm page, given only on a step-up: it replaces the link back to `signinPath`, as a signed-in visitor has no email to change. */
    readonly signoutPath?: string | undefined;
    readonly csrfToken: string;
    /** The token for `resendPath`, required whenever that path is given. */
    readonly resendToken?: string | undefined;
    /** Whether this render follows a press of the resend control. */
    readonly resent?: boolean | undefined;
    /** `false` when no code has been mailed for this step-up yet, so the page offers to send one rather than asking for it. */
    readonly codeSent?: boolean | undefined;
    /** How long until another code can be asked for, absent once the factor's reissue window has passed. */
    readonly resendWaitMs?: number | undefined;
    /** The address the code went to, so the visitor can see they are watching the right inbox. */
    readonly email?: string | undefined;
    /** A refusal about the code itself. */
    readonly fieldError?: string | undefined;
    /** A refusal about the attempt as a whole: too many tries, an expired sign-in. */
    readonly error?: string | undefined;
    readonly turnstile?: AuthTurnstileWidget | undefined;
    /** The challenge on the resend form, present whenever `resendPath` is. */
    readonly resendTurnstile?: AuthTurnstileWidget | undefined;
    readonly icon: ForgeIcon<"alert" | "key" | "mail">;
  };
