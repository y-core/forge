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
import type { ForgeIcon } from "../../../ui/core/types";
import { AUTH_COPY } from "../content";
import { AuthFormErrors } from "./form-errors";
import { AuthJourneyAppName } from "./journey";
import { AuthViewFrame } from "./layout";
import type { AuthTurnstileWidget, SigninViewProps } from "./types";

/** The id on the sign-in view's root, which its form swaps the re-rendered view into. @public */
export const AUTH_SIGNIN_ID = "auth-signin";

const SigninEmailForm: FC<{
  submitPath: string;
  csrfToken: string;
  csrfHeader?: string | undefined;
  csrfField?: string | undefined;
  email: string | undefined;
  fieldError: string | undefined;
  turnstile: AuthTurnstileWidget | undefined;
  icon: ForgeIcon<"alert">;
}> = ({ submitPath, csrfToken, csrfHeader, csrfField, email, fieldError, turnstile, icon: AppIcon }) => (
  <Form
    action={submitPath}
    csrfToken={csrfToken}
    csrfHeader={csrfHeader}
    csrfField={csrfField}
    {...createHxAttrs({ post: submitPath, target: `#${AUTH_SIGNIN_ID}`, swap: "outerHTML" })}
    class='flex flex-col gap-6'>
    <FormField invalid={fieldError !== undefined}>
      <FormField.Label name='email'>{AUTH_COPY.emailLabel}</FormField.Label>
      <Input type='email' value={email} autocomplete='username' autofocus required field={{ name: "email", error: fieldError }} />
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
      {AUTH_COPY.signin.submit}
    </Button>
  </Form>
);

/** The sign-in page, whose affordance is the emailed code the primary factor asks for. @public */
export const SigninView: FC<SigninViewProps> = ({
  submitPath,
  signupPath,
  csrfToken,
  csrfHeader,
  csrfField,
  email,
  fieldError,
  error,
  turnstile,
  unlocked,
  expired,
  appName,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) => (
  <AuthViewFrame
    id={AUTH_SIGNIN_ID}
    class={cls}
    level={level}
    topBar={topBar}
    heading={
      appName === undefined ? (
        AUTH_COPY.signin.heading(undefined)
      ) : (
        <>
          {AUTH_COPY.signin.headingTo} <AuthJourneyAppName appName={appName} />
        </>
      )
    }
    description={AUTH_COPY.signin.description}
    links={<Link href={signupPath}>{AUTH_COPY.signin.signup}</Link>}>
    {unlocked === true ? (
      <Alert tone='success' data-ref='signin-unlocked'>
        <AppIcon name='mail' class='size-4' />
        <Alert.Title>{AUTH_COPY.signin.unlockedTitle}</Alert.Title>
        <Alert.Description>{AUTH_COPY.signin.unlockedDescription}</Alert.Description>
      </Alert>
    ) : null}
    {expired === true ? (
      <Alert tone='warning' data-ref='signin-expired'>
        <AppIcon name='alert' class='size-4' />
        <Alert.Title>{AUTH_COPY.signin.expiredTitle}</Alert.Title>
        <Alert.Description>{AUTH_COPY.signin.expiredDescription}</Alert.Description>
      </Alert>
    ) : null}
    <AuthFormErrors title={AUTH_COPY.signin.failed} error={error} fields={[{ name: "email", message: fieldError }]} icon={AppIcon} />
    <SigninEmailForm
      submitPath={submitPath}
      csrfToken={csrfToken}
      csrfHeader={csrfHeader}
      csrfField={csrfField}
      email={email}
      fieldError={fieldError}
      turnstile={turnstile}
      icon={AppIcon}
    />
  </AuthViewFrame>
);
