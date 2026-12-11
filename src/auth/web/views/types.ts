import type { ButtonProps } from "../../../ui/core/types";
import type { ForgeIcon } from "../../../ui/core/types";
import type { OtpLength } from "../../../ui/core/types";
import type { TotpAppEnrollment } from "../../factors/types";
import type { AuthEmailChangeStage } from "../../flows/types";
import type { AdminUserOutcome } from "../../types";
import type { AuthUser } from "../../types";
import type { AuthCredential } from "../../types";
import type { AuthSessionRecord } from "../../types";
import type { AuthSecurityEvent } from "../../types";
import type { PasskeyMode } from "../../types";
import type { AuthFactorKind } from "../../types";
import type { AuthAdminPaths } from "../types";
import type { AuthAccountPaths } from "../types";
/** The CSRF header every auth form's props carry. @public */
export type AuthCsrfHeaderProps = {
  /** The header the app's CSRF policy checks the token on, when the app renamed it. */
  readonly csrfHeader?: string | undefined;
};

/** What every auth view accepts so a host page can place it. @public */
export interface AuthViewChrome {
  /** Composed onto the root after the view's own classes, so the caller's width or margin wins. */
  readonly class?: string | undefined;
  /** Heading level, from the view's place in the host document. Never from its size. Defaults to `1`. */
  readonly level?: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
}

/** The registered app a sign-in journey continues to, which the journey pages name in their header. @public */
export type AuthJourneyProps = {
  /** The client's registered name, present only when the return-to resolved to a registered app. */
  readonly appName?: string | undefined;
};

/** A link back to a registered app: its name and the origin the link leads to. @public */
export interface AuthReturnLink {
  /** The client's registered name, which the link text shows. */
  readonly name: string;
  /** The origin of the client's first registered redirect URI. */
  readonly href: string;
}

/** What the return-to-app link renders. @public */
export interface AuthReturnToAppProps {
  readonly returnTo: AuthReturnLink | null;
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
    readonly icon: ForgeIcon<"alert">;
  };

/** What the administrative user listing renders. @public */
export type AdminUsersViewProps = AuthViewChrome & {
  readonly users: readonly AuthUser[];
  /** The search term this page was read with; empty when the listing is unfiltered. */
  readonly query: string;
  /** Where the next page starts after — the last user's id for a listing, its `emailKey` for a search — or `null` when this page is the last one. */
  readonly nextCursor: string | null;
  readonly paths: AuthAdminPaths;
  readonly icon: ForgeIcon<"chevron-right">;
};

/** Where one factor stands on an account, `always` being an implicit factor that offering alone enrolls. @public */
export type AuthFactorState = "always" | "enrolled" | "pending" | "none";

/** One offered factor as a page reports it. @public */
export interface AuthFactorRow {
  readonly kind: AuthFactorKind;
  readonly state: AuthFactorState;
  /** When the enrollment was confirmed, or started for a `pending` one; `null` where there is no enrollment row. */
  readonly at: number | null;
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
  readonly passkeys: readonly AuthCredential[];
  /** The holder's own management pages, absent when an administrator is reading someone else's account. */
  readonly manage?: AuthAccountPaths | undefined;
  /** Unused recovery codes left after a step-up by one, which is what makes the panel explain the repair. */
  readonly recovered?: number | undefined;
  /** Where the repair replaces the holder's authenticator app in place, set beside `recovered` when they hold one the factor can replace. */
  readonly replaceAppPath?: string | undefined;
  /** Offered to an administrator reading someone else's account, never to the account holder. */
  readonly reset?: AuthFactorsResetForm | undefined;
  /** Offered to an administrator reading someone else's account, never to the account holder. */
  readonly clearLocks?: AuthFactorsResetForm | undefined;
  /** Why an administrator's reset or clear-locks was refused, shown at the top of the panel it answers with. */
  readonly error?: string | undefined;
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

/** What the security event list renders: an account's events, in the order given. @public */
export type SecurityEventListViewProps = AuthViewChrome & {
  /** As `AuthSecurityEventStore.listByUser` answers them, newest first. */
  readonly rows: readonly AuthSecurityEvent[];
};

/** What the recovery-code page renders: the codes left, and a new set shown once until one of it is typed back. @public */
export type RecoveryCodesViewProps = AuthViewChrome &
  AuthCsrfHeaderProps & {
    /** Unused codes of the confirmed set, or `null` where no set has been confirmed yet. */
    readonly remaining: number | null;
    readonly generatePath: string;
    readonly generateToken: string;
    /** The staged set, present only on the render that issued it. */
    readonly issued?: readonly string[] | undefined;
    readonly confirmPath: string;
    readonly confirmToken: string;
    /** A refused confirmation, in the web layer's words. */
    readonly fieldError?: string | undefined;
    readonly icon: ForgeIcon<"alert" | "key">;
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
