/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Link } from "../../../ui/core/link";
import { OtpInput } from "../../../ui/core/otp-input";
import { Turnstile } from "../../../ui/core/turnstile";
import { AUTH_OTP_DIGITS, AUTH_TOTP_PERIOD_SECONDS } from "../../config";
import { PASSKEY } from "../../passkey-contract";
import { AUTH_COPY } from "../content";
import { AuthFormErrors } from "./form-errors";
import { AuthJourneyLine } from "./journey";
import { AuthViewFrame } from "./layout";
import { AuthPasskeyScope, AuthPasskeyStatus } from "./passkey-enroll";
import { RecoveryCodeField } from "./recovery-codes";
import type { AuthFactorChoice, VerifyViewProps } from "./types";

/** The id on the verify view's root, which its code and resend forms swap the re-rendered view into. @public */
export const AUTH_VERIFY_ID = "auth-verify";

const RESENT_ID = "auth-verify-resent";

const ChoiceLink: FC<{ readonly choice: AuthFactorChoice }> = ({ choice }) => (
  <Link href={choice.href} data-ref='verify-choice'>
    {AUTH_COPY.verify.choice[choice.kind]}
  </Link>
);

/** The verification page, whose affordance is the code field or a ceremony, per the factor. @public */
export const VerifyView: FC<VerifyViewProps> = ({
  factor,
  codeDigits,
  passkey,
  choices,
  submitPath,
  resendPath,
  signinPath,
  signoutPath,
  csrfToken,
  resendToken,
  resent,
  codeSent,
  resendWaitMs,
  csrfHeader,
  csrfField,
  email,
  fieldError,
  error,
  turnstile,
  resendTurnstile,
  appName,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) => {
  const digits = codeDigits ?? AUTH_OTP_DIGITS;
  const resends = resendPath !== undefined && resendToken !== undefined && factor === "email-otp";
  const prompt = AUTH_COPY.verify.prompt({ factor, codeSent }, digits, email, topBar?.brand?.name);
  // The way off a lost device sits under the primary control, where a visitor without their phone looks first.
  const offered = choices?.filter((choice) => choice.kind !== factor) ?? [];
  const recovery = offered.find((choice) => choice.kind === "recovery-code");
  const others = offered.filter((choice) => choice !== recovery);
  const recoveryLink =
    recovery === undefined ? null : (
      <div class='flex justify-center text-sm'>
        <ChoiceLink choice={recovery} />
      </div>
    );
  return (
    <AuthViewFrame
      id={AUTH_VERIFY_ID}
      class={cls}
      level={level}
      topBar={topBar}
      progress={<AuthJourneyLine appName={appName} />}
      heading={AUTH_COPY.verify.heading({ factor, codeSent })}
      description={
        factor === "totp-app" || factor === "recovery-code" ? (
          <>
            <AppIcon name='key' class='me-2 inline-block size-4' />
            {prompt}
          </>
        ) : (
          prompt
        )
      }
      links={
        <>
          {signoutPath === undefined ? (
            <Link href={signinPath}>{AUTH_COPY.verify.differentEmail}</Link>
          ) : (
            <Link href={signoutPath} data-ref='verify-signout'>
              {AUTH_COPY.verify.signout}
            </Link>
          )}
          {!resends ? null : (
            <Form
              action={resendPath}
              csrfToken={resendToken}
              csrfHeader={csrfHeader}
              csrfField={csrfField}
              {...createHxAttrs({ post: resendPath, target: `#${AUTH_VERIFY_ID}`, swap: "outerHTML" })}>
              {resendTurnstile === undefined ? null : (
                <Turnstile siteKey={resendTurnstile.siteKey} action={resendTurnstile.action} challenge='submit' appearance='interaction-only' />
              )}
              <Button type='submit' appearance='link' data-ref='verify-resend' aria-describedby={resent === true ? RESENT_ID : undefined}>
                {codeSent === false ? AUTH_COPY.verify.send : AUTH_COPY.verify.resend}
              </Button>
            </Form>
          )}
        </>
      }>
      <AuthFormErrors
        title={AUTH_COPY.verify.failed}
        error={error}
        fields={factor === "passkey" ? [] : [{ name: "code", message: fieldError }]}
        icon={AppIcon}
      />
      {resends && resent === true ? (
        <Alert id={RESENT_ID} tone='info' data-ref='verify-resent'>
          <AppIcon name='mail' class='size-4' />
          <Alert.Description>{AUTH_COPY.verify.resent(resendWaitMs)}</Alert.Description>
        </Alert>
      ) : null}
      {factor === "passkey" && passkey !== undefined ? (
        <AuthPasskeyScope contract={passkey} class='flex flex-col gap-3'>
          <Button type='button' data-ref={PASSKEY.trigger} class='w-full'>
            <AppIcon name='key' class='size-4' />
            {AUTH_COPY.verify.passkey}
          </Button>
          <AuthPasskeyStatus unsupported={AUTH_COPY.verify.passkeyUnsupported} />
          {recoveryLink}
        </AuthPasskeyScope>
      ) : (
        <Form
          action={submitPath}
          csrfToken={csrfToken}
          csrfHeader={csrfHeader}
          csrfField={csrfField}
          {...createHxAttrs({ post: submitPath, target: `#${AUTH_VERIFY_ID}`, swap: "outerHTML" })}
          class='flex flex-col gap-6'>
          {factor === "recovery-code" ? (
            <RecoveryCodeField fieldError={fieldError} icon={AppIcon} />
          ) : (
            <FormField invalid={fieldError !== undefined}>
              <FormField.Label name='code'>{AUTH_COPY.verify.codeLabel(factor)}</FormField.Label>
              <OtpInput length={digits} autofocus autocomplete='one-time-code' field={{ name: "code", error: fieldError, description: true }} />
              <FormField.Description name='code'>
                {AUTH_COPY.verify.codeDescription(digits, factor, AUTH_TOTP_PERIOD_SECONDS)}
              </FormField.Description>
              {fieldError === undefined ? null : (
                <FormField.Error name='code'>
                  <AppIcon name='alert' class='me-2 inline-block size-4' />
                  {fieldError}
                </FormField.Error>
              )}
            </FormField>
          )}
          <div data-ref='verify-actions' class='flex flex-col gap-3'>
            {turnstile === undefined ? null : (
              <Turnstile siteKey={turnstile.siteKey} action={turnstile.action} challenge='submit' appearance='interaction-only' />
            )}
            <Button type='submit' class='w-full'>
              {AUTH_COPY.verify.submit}
            </Button>
            {recoveryLink}
          </div>
        </Form>
      )}
      {others.length === 0 ? null : (
        <ul data-ref='verify-choices' class='flex flex-col gap-2'>
          {others.map((choice) => (
            <li key={choice.kind}>
              <ChoiceLink choice={choice} />
            </li>
          ))}
        </ul>
      )}
    </AuthViewFrame>
  );
};
