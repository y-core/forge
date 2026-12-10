/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { Card } from "../../../ui/core/card";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Link } from "../../../ui/core/link";
import { OtpInput } from "../../../ui/core/otp-input";
import { Turnstile } from "../../../ui/core/turnstile";
import { cn } from "../../../ui/core/utils/cn";
import { AUTH_OTP_DIGITS } from "../../config";
import { PASSKEY } from "../../passkey-contract";
import type { AuthFactorKind } from "../../types";
import { AuthJourneyApp } from "./journey";
import { AuthPasskeyScope, AuthPasskeyStatus } from "./passkey-enroll";
import { RecoveryCodeField } from "./recovery-codes";
import type { VerifyViewProps } from "./types";

/** The id on the verify view's root, which its code and resend forms swap the re-rendered view into. @public */
export const AUTH_VERIFY_ID = "auth-verify";

const SECOND_MS = 1000;
const MINUTE_SECONDS = 60;

function waitFor(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / SECOND_MS));
  if (seconds < MINUTE_SECONDS) return seconds === 1 ? "1 second" : `${seconds} seconds`;
  const minutes = Math.ceil(seconds / MINUTE_SECONDS);
  return minutes === 1 ? "a minute" : `${minutes} minutes`;
}

function resentNotice(resendWaitMs: number | undefined): string {
  // Never "we sent one": a page that reported the difference would be telling an anonymous visitor
  // whether the address it just named has an account here.
  const asked = "If another code was due, it is on its way — check your inbox.";
  return resendWaitMs === undefined ? asked : `${asked} You can ask again in ${waitFor(resendWaitMs)}.`;
}

const PROMPT: Record<AuthFactorKind, string> = {
  "email-otp": "Enter the code we emailed you.",
  "totp-app": "Enter the current code from your authenticator app.",
  passkey: "Confirm with the passkey saved on this device.",
  "recovery-code": "Enter one of your recovery codes.",
};

const UNSENT_PROMPT = "Send yourself a code by email, then enter it here.";

const CHOICE: Record<AuthFactorKind, string> = {
  "email-otp": "Use an emailed code instead",
  "totp-app": "Use your authenticator app instead",
  passkey: "Use a passkey instead",
  "recovery-code": "Use a recovery code instead",
};

/** The verification page, whose affordance is the code field or a ceremony, per the factor. @public */
export const VerifyView: FC<VerifyViewProps> = ({
  factor,
  codeDigits,
  passkey,
  choices,
  submitPath,
  resendPath,
  signinPath,
  csrfToken,
  resendToken,
  resent,
  codeSent,
  resendWaitMs,
  csrfHeader,
  email,
  fieldError,
  error,
  turnstile,
  resendTurnstile,
  appName,
  icon: AppIcon,
  class: cls,
  level,
}) => {
  const Heading = `h${level ?? 1}` as "h1";
  const digits = codeDigits ?? AUTH_OTP_DIGITS;
  return (
    <Card id={AUTH_VERIFY_ID} class={cn("mx-auto w-full max-w-md", cls)}>
      <Card.Header>
        <Card.Title>
          <Heading class='text-xl'>Confirm it&#39;s you</Heading>
        </Card.Title>
        <Card.Description>
          {factor === "email-otp" && codeSent === false ? UNSENT_PROMPT : PROMPT[factor]}
          {factor === "email-otp" && email !== undefined && codeSent !== false ? ` Sent to ${email}.` : ""}
        </Card.Description>
        <AuthJourneyApp appName={appName} />
      </Card.Header>
      <Card.Content class='flex flex-col gap-6'>
        {error === undefined ? null : (
          <Alert tone='destructive'>
            <AppIcon name='alert' class='size-4' />
            <Alert.Title>We could not confirm that</Alert.Title>
            <Alert.Description>{error}</Alert.Description>
          </Alert>
        )}
        {factor === "passkey" && passkey !== undefined ? (
          <AuthPasskeyScope contract={passkey} class='flex flex-col gap-3'>
            <Button type='button' data-ref={PASSKEY.trigger} class='w-full'>
              <AppIcon name='key' class='size-4' />
              Confirm with a passkey
            </Button>
            <AuthPasskeyStatus unsupported='This browser cannot use passkeys. Open this page in a current Chrome, Edge, Firefox or Safari.' />
          </AuthPasskeyScope>
        ) : (
          <Form
            action={submitPath}
            csrfToken={csrfToken}
            csrfHeader={csrfHeader}
            {...createHxAttrs({ post: submitPath, target: `#${AUTH_VERIFY_ID}`, swap: "outerHTML" })}
            class='flex flex-col gap-6'>
            {factor === "recovery-code" ? (
              <RecoveryCodeField fieldError={fieldError} icon={AppIcon} />
            ) : (
              <FormField invalid={fieldError !== undefined}>
                <FormField.Label name='code'>Verification code</FormField.Label>
                <OtpInput length={digits} autofocus autocomplete='one-time-code' field={{ name: "code", error: fieldError, description: true }} />
                <FormField.Description name='code'>{digits} digits. Spaces and dashes are ignored.</FormField.Description>
                {fieldError === undefined ? null : (
                  <FormField.Error name='code'>
                    <AppIcon name='alert' class='me-2 inline-block size-4' />
                    {fieldError}
                  </FormField.Error>
                )}
              </FormField>
            )}
            {turnstile === undefined ? null : (
              <Turnstile siteKey={turnstile.siteKey} action={turnstile.action} challenge='submit' appearance='interaction-only' />
            )}
            <Button type='submit'>Confirm</Button>
          </Form>
        )}
        {choices === undefined ? null : (
          <ul data-ref='verify-choices' class='flex flex-col gap-2'>
            {choices
              .filter((choice) => choice.kind !== factor)
              .map((choice) => (
                <li key={choice.kind}>
                  <Link href={choice.href} data-ref='verify-choice'>
                    {CHOICE[choice.kind]}
                  </Link>
                </li>
              ))}
          </ul>
        )}
        {resendPath === undefined || resendToken === undefined || factor !== "email-otp" ? null : (
          <div class='flex flex-col gap-3'>
            {!resent ? null : (
              <Alert tone='info' data-ref='verify-resent'>
                <AppIcon name='mail' class='size-4' />
                <Alert.Description>{resentNotice(resendWaitMs)}</Alert.Description>
              </Alert>
            )}
            <Form
              action={resendPath}
              csrfToken={resendToken}
              csrfHeader={csrfHeader}
              {...createHxAttrs({ post: resendPath, target: `#${AUTH_VERIFY_ID}`, swap: "outerHTML" })}>
              {resendTurnstile === undefined ? null : (
                <Turnstile siteKey={resendTurnstile.siteKey} action={resendTurnstile.action} challenge='submit' appearance='interaction-only' />
              )}
              <Button type='submit' tone='neutral' appearance='ghost' class='w-full' disabled={resendWaitMs !== undefined} data-ref='verify-resend'>
                <AppIcon name='mail' class='size-4' />
                {codeSent === false ? "Send a code" : "Send another code"}
              </Button>
            </Form>
          </div>
        )}
      </Card.Content>
      <Card.Footer>
        <p class='max-w-prose text-sm text-pretty text-muted-foreground'>
          Wrong address? <Link href={signinPath}>Start again</Link>.
        </p>
      </Card.Footer>
    </Card>
  );
};
