/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import type { AuthCredential, AuthSessionRecord, AuthUser } from "../../types";
import { createAuthPaths } from "../paths";
import { defineAdminRoutes } from "../routes";
import {
  createApprovalSchema,
  createAuthAdminElevateSchema,
  createAuthAdminUserSchema,
  createAuthEmailChangeSchema,
  createAuthPasskeyLabelSchema,
  createAuthSessionRevokeSchema,
  createAuthSigninSchema,
  createAuthSignupSchema,
  createAuthTotpEnrollSchema,
  createAuthUnlockSchema,
  createAuthVerifySchema,
} from "../schemas";
import { valuesOf } from "../web.fixture";
import { AdminElevateView } from "./admin-elevate";
import { AdminUserEditView } from "./admin-user-edit";
import { ApprovalView } from "./approval";
import { EmailChangeView } from "./email-change";
import { PasskeyEditView } from "./passkey-edit";
import { SessionListView } from "./session-list";
import { SigninView } from "./signin";
import { SignupView } from "./signup";
import { TotpEnrollView } from "./totp-enroll";
import { UnlockView } from "./unlock";
import { VerifyView } from "./verify";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert" | "key" | "mail">;

const CREATED_AT = 1735689600000;

const CREDENTIAL: AuthCredential = {
  id: "c1",
  userId: "u1",
  credentialId: "cid-1",
  publicKey: new Uint8Array(0) as Uint8Array<ArrayBuffer>,
  algorithm: -7,
  signCount: 0,
  transports: [],
  backupEligible: false,
  backedUp: false,
  label: "Work laptop",
  lastUsedAt: null,
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
};

const fixedAdmin = createAuthPaths(defineAdminRoutes("/admin"));

const USER: AuthUser = {
  id: "u1",
  email: "ada@example.com",
  emailKey: "ada@example.com",
  emailVerifiedAt: CREATED_AT,
  isAdmin: true,
  deactivatedAt: null,
  webauthnId: null,
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
  emailChangeRequestedAt: null,
};

const SESSIONS: readonly AuthSessionRecord[] = ["0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c"].map((id) => ({
  id,
  signedInAt: CREATED_AT,
  expiresAt: CREATED_AT + 1,
  lastSeenAt: CREATED_AT,
  stepUpAt: null,
  stepUpKind: null,
  device: null,
}));

const TOTP_ENROLLING = {
  status: "enrolling",
  secret: "JBSWY3DPEHPK3PXP",
  uri: "otpauth://totp/Forge:ada@example.com?secret=JBSWY3DPEHPK3PXP",
} as const;

const SUBMITTING_VIEWS = [
  {
    view: "SigninView",
    schema: createAuthSigninSchema(),
    html: () => render(<SigninView submitPath='/auth/signin' signupPath='/auth/signup' csrfToken='csrf-1' icon={AppIcon} />),
  },
  {
    view: "SignupView",
    schema: createAuthSignupSchema(),
    html: () =>
      render(<SignupView submitPath='/auth/signup' signinPath='/auth/signin' csrfToken='csrf-1' addsSecondFactor={false} icon={AppIcon} />),
  },
  {
    view: "VerifyView",
    schema: createAuthVerifySchema(),
    html: () =>
      render(
        <VerifyView
          factor='email-otp'
          submitPath='/auth/verify'
          resendPath='/auth/verify/resend'
          signinPath='/auth/signin'
          csrfToken='csrf-1'
          icon={AppIcon}
        />,
      ),
  },
  {
    view: "EmailChangeView",
    schema: createAuthEmailChangeSchema(),
    html: () =>
      render(
        <EmailChangeView
          currentEmail='ada@example.com'
          submitPath='/account/email-change'
          accountPath='/account/passkeys'
          csrfToken='csrf-1'
          icon={AppIcon}
        />,
      ),
  },
  {
    view: "PasskeyEditView",
    schema: createAuthPasskeyLabelSchema(),
    html: () =>
      render(
        <PasskeyEditView
          credential={CREDENTIAL}
          renamePath='/account/passkeys/c1'
          cancelPath='/account/passkeys'
          csrfToken='csrf-1'
          icon={AppIcon}
        />,
      ),
  },
  {
    view: "TotpEnrollView",
    schema: createAuthTotpEnrollSchema(),
    html: () => render(<TotpEnrollView state={TOTP_ENROLLING} enrollPath='/account/totp' csrfToken='csrf-1' mandatory={false} icon={AppIcon} />),
  },
  {
    view: "AdminElevateView",
    schema: createAuthAdminElevateSchema(),
    html: () => render(<AdminElevateView adminCount={0} paths={fixedAdmin} csrfToken='csrf-1' icon={AppIcon} />),
  },
  {
    view: "ApprovalView",
    schema: createApprovalSchema(),
    html: () => render(<ApprovalView submitPath='/approve' csrfToken='csrf-1' icon={AppIcon} />),
  },
  {
    view: "AdminUserEditView",
    schema: createAuthAdminUserSchema(),
    html: () =>
      render(
        <AdminUserEditView
          user={USER}
          lastAdmin={false}
          self={false}
          outcome={null}
          paths={fixedAdmin}
          csrfToken='csrf-1'
          removeToken='csrf-2'
          icon={AppIcon}
        />,
      ),
  },
  {
    view: "UnlockView",
    schema: createAuthUnlockSchema(),
    html: () => render(<UnlockView submitPath='/auth/unlock' signinPath='/auth/signin' csrfToken='csrf-1' token='dG9rZW4' icon={AppIcon} />),
  },
  {
    view: "SessionListView",
    schema: createAuthSessionRevokeSchema(),
    html: () =>
      render(
        <SessionListView
          rows={SESSIONS}
          currentId={SESSIONS[0]?.id ?? ""}
          revokePath='/account/sessions/revoke'
          revokeToken='csrf-1'
          revokeOthersPath='/account/sessions/revoke-others'
          revokeOthersToken='csrf-2'
        />,
      ),
  },
] as const;

describe("every auth view submits exactly the fields its schema declares", () => {
  for (const { view, schema, html } of SUBMITTING_VIEWS) {
    it(`${view} submits its schema's fields and the CSRF token, and nothing besides`, async () => {
      const options = "options" in schema ? schema.options : [schema];
      const declared = [...new Set([...options.flatMap((option) => Object.keys(option.entries)), "_csrf"])].sort();
      expect([...new Set(valuesOf(await html(), "name"))].sort()).toEqual(declared);
    });
  }
});
