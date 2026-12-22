/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Input } from "../../../ui/core/input";
import { Link } from "../../../ui/core/link";
import { Turnstile } from "../../../ui/core/turnstile";
import { AUTH_COPY } from "../content";
import { AuthFormErrors } from "./form-errors";
import { AuthViewFrame } from "./layout";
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
  csrfField,
  email,
  fieldError,
  turnstile,
  error,
  sentTo,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) => (
  <AuthViewFrame
    id={AUTH_EMAIL_CHANGE_ID}
    class={cls}
    level={level}
    topBar={topBar}
    heading={AUTH_COPY.emailChange.heading}
    description={AUTH_COPY.emailChange.description(currentEmail)}
    links={<Link href={accountPath}>{AUTH_COPY.emailChange.back}</Link>}>
    {sentTo === undefined ? (
      <>
        <AuthFormErrors title={AUTH_COPY.emailChange.failed} error={error} fields={[{ name: "email", message: fieldError }]} icon={AppIcon} />
        <Form
          action={submitPath}
          csrfToken={csrfToken}
          csrfHeader={csrfHeader}
          csrfField={csrfField}
          {...createHxAttrs({ post: submitPath, target: `#${AUTH_EMAIL_CHANGE_ID}`, swap: "outerHTML" })}
          class='flex flex-col gap-6'>
          <FormField invalid={fieldError !== undefined}>
            <FormField.Label name='email'>{AUTH_COPY.emailChange.emailLabel}</FormField.Label>
            <Input
              type='email'
              value={email}
              autocomplete='email'
              autofocus
              required
              field={{ name: "email", error: fieldError, description: true }}
            />
            <FormField.Description name='email'>{AUTH_COPY.emailChange.emailDescription}</FormField.Description>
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
          <Button type='submit' class='w-full'>
            {AUTH_COPY.emailChange.submit}
          </Button>
        </Form>
      </>
    ) : (
      <Alert tone='success' data-ref='email-change-sent'>
        <AppIcon name='mail' class='size-4' />
        <Alert.Title>{AUTH_COPY.emailChange.sentTitle}</Alert.Title>
        <Alert.Description>{AUTH_COPY.emailChange.sentDescription(sentTo, currentEmail)}</Alert.Description>
      </Alert>
    )}
  </AuthViewFrame>
);

const ConfirmAnswer: FC<Omit<EmailChangeConfirmViewProps, "class" | "level" | "signinPath" | "accountPath">> = ({
  state,
  submitPath,
  csrfToken,
  csrfHeader,
  csrfField,
  icon: AppIcon,
}) => {
  switch (state.status) {
    case "confirming":
      return (
        <Form action={submitPath} csrfToken={csrfToken} csrfHeader={csrfHeader} csrfField={csrfField} class='flex flex-col gap-6'>
          <input type='hidden' name='token' value={state.token} />
          <Button type='submit' class='w-full'>
            {state.stage === "approve" ? AUTH_COPY.emailChangeConfirm.approve : AUTH_COPY.emailChangeConfirm.confirm}
          </Button>
        </Form>
      );
    case "forwarded":
      return (
        <Alert tone='success' data-ref='email-change-forwarded'>
          <AppIcon name='mail' class='size-4' />
          <Alert.Title>{AUTH_COPY.emailChangeConfirm.forwardedTitle}</Alert.Title>
          <Alert.Description>{AUTH_COPY.emailChangeConfirm.forwardedDescription(state.sentTo)}</Alert.Description>
        </Alert>
      );
    case "moved":
      return (
        <Alert tone='success' data-ref='email-change-moved'>
          <AppIcon name='mail' class='size-4' />
          <Alert.Title>{AUTH_COPY.emailChangeConfirm.movedTitle}</Alert.Title>
          <Alert.Description>{AUTH_COPY.emailChangeConfirm.movedDescription(state.address)}</Alert.Description>
        </Alert>
      );
    case "replaced":
      return (
        <Alert tone='destructive' data-ref='email-change-refused'>
          <AppIcon name='alert' class='size-4' />
          <Alert.Title>{AUTH_COPY.emailChangeConfirm.replacedTitle}</Alert.Title>
          <Alert.Description>{AUTH_COPY.emailChangeConfirm.replacedDescription}</Alert.Description>
        </Alert>
      );
    case "unusable":
      return (
        <Alert tone='destructive' data-ref='email-change-refused'>
          <AppIcon name='alert' class='size-4' />
          <Alert.Title>{AUTH_COPY.emailChangeConfirm.unusableTitle}</Alert.Title>
          <Alert.Description>{AUTH_COPY.emailChangeConfirm.unusableDescription}</Alert.Description>
        </Alert>
      );
  }
};

function confirmDescription(state: EmailChangeConfirmState): string | undefined {
  if (state.status !== "confirming") return undefined;
  return state.stage === "approve"
    ? AUTH_COPY.emailChangeConfirm.approveDescription(state.address)
    : AUTH_COPY.emailChangeConfirm.confirmDescription(state.address);
}

/** The page an email-change link opens: the form that answers it, what answering it did, or why it cannot be used, each with a way off it. @public */
export const EmailChangeConfirmView: FC<EmailChangeConfirmViewProps> = ({ class: cls, level, topBar, signinPath, accountPath, ...answer }) => {
  const { state } = answer;
  const leadsToSignin = state.status === "moved" || state.status === "replaced" || state.status === "unusable";
  return (
    <AuthViewFrame
      class={cls}
      level={level}
      topBar={topBar}
      heading={AUTH_COPY.emailChangeConfirm.heading(state)}
      description={confirmDescription(state)}
      links={
        leadsToSignin ? (
          <Link href={signinPath}>{AUTH_COPY.goToSignin}</Link>
        ) : (
          <Link href={accountPath}>{AUTH_COPY.emailChangeConfirm.toAccount}</Link>
        )
      }>
      <ConfirmAnswer {...answer} />
    </AuthViewFrame>
  );
};
