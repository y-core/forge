/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { Card } from "../../../ui/core/card";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Input } from "../../../ui/core/input";
import { Link } from "../../../ui/core/link";
import { Turnstile } from "../../../ui/core/turnstile";
import { cn } from "../../../ui/core/utils/cn";
import type { EmailChangeConfirmState, EmailChangeConfirmViewProps, EmailChangeViewProps } from "./types";

/** The id on the email-change view's root, which its form swaps the re-rendered view into. @public */
export const AUTH_EMAIL_CHANGE_ID = "auth-email-change";

/** The email-change page: request a change, then wait for the confirmation to be clicked. @public */
export const EmailChangeView: FC<EmailChangeViewProps> = ({
  currentEmail,
  submitPath,
  accountPath,
  csrfToken,
  csrfHeader,
  email,
  fieldError,
  turnstile,
  error,
  sentTo,
  icon: AppIcon,
  class: cls,
  level,
}) => {
  const Heading = `h${level ?? 1}` as "h1";
  return (
    <Card id={AUTH_EMAIL_CHANGE_ID} class={cn("mx-auto w-full max-w-md", cls)}>
      <Card.Header>
        <Card.Title>
          <Heading class='text-xl'>Change your email address</Heading>
        </Card.Title>
        <Card.Description>You sign in with {currentEmail} today. The change takes effect once you confirm the new address.</Card.Description>
      </Card.Header>
      <Card.Content>
        {sentTo === undefined ? (
          <Form
            action={submitPath}
            csrfToken={csrfToken}
            csrfHeader={csrfHeader}
            {...createHxAttrs({ post: submitPath, target: `#${AUTH_EMAIL_CHANGE_ID}`, swap: "outerHTML" })}
            class='flex flex-col gap-6'>
            {error === undefined ? null : (
              <Alert tone='destructive'>
                <AppIcon name='alert' class='size-4' />
                <Alert.Title>We could not use that address</Alert.Title>
                <Alert.Description>{error}</Alert.Description>
              </Alert>
            )}
            <FormField invalid={fieldError !== undefined}>
              <FormField.Label name='email'>New email address</FormField.Label>
              <Input
                type='email'
                value={email}
                autocomplete='email'
                autofocus
                required
                field={{ name: "email", error: fieldError, description: true }}
              />
              <FormField.Description name='email'>We send a confirmation link there. Nothing changes until you open it.</FormField.Description>
              {fieldError === undefined ? null : (
                <FormField.Error name='email'>
                  <AppIcon name='alert' class='me-2 inline-block size-4' />
                  {fieldError}
                </FormField.Error>
              )}
            </FormField>
            {turnstile === undefined ? null : (
              <Turnstile siteKey={turnstile.siteKey} action={turnstile.action} challenge='submit' appearance='interaction-only' />
            )}
            <Button type='submit'>Send the confirmation link</Button>
          </Form>
        ) : (
          <Alert tone='success'>
            <AppIcon name='mail' class='size-4' />
            <Alert.Title>Confirmation sent</Alert.Title>
            <Alert.Description>
              Open the link we sent to {sentTo}. Until then you keep signing in with {currentEmail}.
            </Alert.Description>
          </Alert>
        )}
      </Card.Content>
      <Card.Footer>
        <p class='max-w-prose text-sm text-pretty text-muted-foreground'>
          <Link href={accountPath}>Back to your account</Link>
        </p>
      </Card.Footer>
    </Card>
  );
};

function confirmHeading(state: EmailChangeConfirmState): string {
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

const SigninLink: FC<{ readonly href: string }> = ({ href }) => (
  <p class='max-w-prose text-sm text-pretty text-muted-foreground'>
    <Link href={href}>Go to sign-in</Link>
  </p>
);

const ConfirmAnswer: FC<Omit<EmailChangeConfirmViewProps, "class" | "level">> = ({
  state,
  submitPath,
  signinPath,
  csrfToken,
  csrfHeader,
  icon: AppIcon,
}) => {
  switch (state.status) {
    case "confirming":
      return (
        <Form action={submitPath} csrfToken={csrfToken} csrfHeader={csrfHeader} class='flex flex-col gap-6'>
          <input type='hidden' name='token' value={state.token} />
          <Button type='submit'>{state.stage === "approve" ? "Approve the change" : "Confirm the new address"}</Button>
        </Form>
      );
    case "forwarded":
      return (
        <Alert tone='success' data-ref='email-change-forwarded'>
          <AppIcon name='mail' class='size-4' />
          <Alert.Title>One step left</Alert.Title>
          <Alert.Description>We sent a link to {state.sentTo}. Your address changes only once you open it there.</Alert.Description>
        </Alert>
      );
    case "moved":
      return (
        <>
          <Alert tone='success' data-ref='email-change-moved'>
            <AppIcon name='mail' class='size-4' />
            <Alert.Title>Address changed</Alert.Title>
            <Alert.Description>You now sign in with {state.address}. Every session was signed out, so sign in again.</Alert.Description>
          </Alert>
          <SigninLink href={signinPath} />
        </>
      );
    case "replaced":
      return (
        <>
          <Alert tone='destructive' data-ref='email-change-refused'>
            <AppIcon name='alert' class='size-4' />
            <Alert.Title>This link was replaced</Alert.Title>
            <Alert.Description>A newer request replaced it. Use the link in the latest email we sent.</Alert.Description>
          </Alert>
          <SigninLink href={signinPath} />
        </>
      );
    case "unusable":
      return (
        <>
          <Alert tone='destructive' data-ref='email-change-refused'>
            <AppIcon name='alert' class='size-4' />
            <Alert.Title>This link can't be used</Alert.Title>
            <Alert.Description>It has expired or was already used. Ask for the change again from your account.</Alert.Description>
          </Alert>
          <SigninLink href={signinPath} />
        </>
      );
  }
};

/** The page an email-change link opens: the form that answers it, what answering it did, or why it cannot be used. @public */
export const EmailChangeConfirmView: FC<EmailChangeConfirmViewProps> = ({ class: cls, level, ...answer }) => {
  const Heading = `h${level ?? 1}` as "h1";
  const { state } = answer;
  return (
    <Card class={cn("mx-auto w-full max-w-md", cls)}>
      <Card.Header>
        <Card.Title>
          <Heading class='text-xl'>{confirmHeading(state)}</Heading>
        </Card.Title>
        {state.status === "confirming" ? (
          <Card.Description>
            {state.stage === "approve" ? (
              <>
                Someone signed in to your account asked to move it to {state.address}. Approve only if that was you — we then send a link to{" "}
                {state.address} to finish.
              </>
            ) : (
              <>Confirm {state.address} as the address you sign in with. Every session signs out once it changes.</>
            )}
          </Card.Description>
        ) : null}
      </Card.Header>
      <Card.Content class='flex flex-col gap-6'>
        <ConfirmAnswer {...answer} />
      </Card.Content>
    </Card>
  );
};
