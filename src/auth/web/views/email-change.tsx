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
import type { EmailChangeConfirmViewProps, EmailChangeViewProps } from "./types";

/** The id on the email-change view's root, which its form swaps the re-rendered view into. @public */
export const AUTH_EMAIL_CHANGE_ID = "auth-email-change";

// Design Read: a signed-in visitor changing the address they sign in with; the one action is
// requesting it; failure is a rejected address — `destructive` Alert above, the typed address kept.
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

// Design Read: a visitor arriving from a mailed link; the one action is confirming it; failure is a
// refused link, which the caller's own page renders.
/** The email-change confirmation form a mailed link opens, posting the link's token back. @public */
export const EmailChangeConfirmView: FC<EmailChangeConfirmViewProps> = ({
  stage,
  address,
  token,
  submitPath,
  csrfToken,
  csrfHeader,
  class: cls,
  level,
}) => {
  const Heading = `h${level ?? 1}` as "h1";
  const approving = stage === "approve";
  return (
    <Card class={cn("mx-auto w-full max-w-md", cls)}>
      <Card.Header>
        <Card.Title>
          <Heading class='text-xl'>{approving ? "Approve the new email address" : "Confirm your new email address"}</Heading>
        </Card.Title>
        <Card.Description>
          {approving ? (
            <>
              Someone signed in to your account asked to move it to {address}. Approve only if that was you — we then send a link to {address} to
              finish.
            </>
          ) : (
            <>Confirm {address} as the address you sign in with. Every session signs out once it changes.</>
          )}
        </Card.Description>
      </Card.Header>
      <Card.Content>
        <Form action={submitPath} csrfToken={csrfToken} csrfHeader={csrfHeader} class='flex flex-col gap-6'>
          <input type='hidden' name='token' value={token} />
          <Button type='submit'>{approving ? "Approve the change" : "Confirm the new address"}</Button>
        </Form>
      </Card.Content>
    </Card>
  );
};
