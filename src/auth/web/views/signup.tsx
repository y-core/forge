/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Button } from "../../../ui/core/button";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Input } from "../../../ui/core/input";
import { Link } from "../../../ui/core/link";
import { Turnstile } from "../../../ui/core/turnstile";
import { AUTH_OTP_DIGITS } from "../../config";
import { AUTH_COPY } from "../content";
import { AuthFormErrors } from "./form-errors";
import { AuthJourneyAppName } from "./journey";
import { AuthViewFrame } from "./layout";
import type { SignupViewProps } from "./types";

/** The id on the sign-up view's root, which its form swaps the re-rendered view into. @public */
export const AUTH_SIGNUP_ID = "auth-signup";

/** The sign-up page — one address field, whatever factors the deployment offers. @public */
export const SignupView: FC<SignupViewProps> = ({
  submitPath,
  signinPath,
  csrfToken,
  csrfHeader,
  csrfField,
  email,
  fieldError,
  error,
  addsSecondFactor,
  codeDigits,
  turnstile,
  appName,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) => (
  <AuthViewFrame
    id={AUTH_SIGNUP_ID}
    class={cls}
    level={level}
    topBar={topBar}
    heading={
      appName === undefined ? (
        AUTH_COPY.signup.heading(undefined)
      ) : (
        <>
          {AUTH_COPY.signup.headingFor[0]} <AuthJourneyAppName appName={appName} /> {AUTH_COPY.signup.headingFor[1]}
        </>
      )
    }
    description={AUTH_COPY.signup.description(addsSecondFactor, codeDigits ?? AUTH_OTP_DIGITS)}
    links={<Link href={signinPath}>{AUTH_COPY.signup.signin}</Link>}>
    <AuthFormErrors title={AUTH_COPY.signup.failed} error={error} fields={[{ name: "email", message: fieldError }]} icon={AppIcon} />
    <Form
      action={submitPath}
      csrfToken={csrfToken}
      csrfHeader={csrfHeader}
      csrfField={csrfField}
      {...createHxAttrs({ post: submitPath, target: `#${AUTH_SIGNUP_ID}`, swap: "outerHTML" })}
      class='flex flex-col gap-6'>
      <FormField invalid={fieldError !== undefined}>
        <FormField.Label name='email'>{AUTH_COPY.emailLabel}</FormField.Label>
        <Input type='email' value={email} autocomplete='email' autofocus required field={{ name: "email", error: fieldError, description: true }} />
        <FormField.Description name='email'>{AUTH_COPY.signup.emailDescription}</FormField.Description>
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
        {AUTH_COPY.signup.submit}
      </Button>
    </Form>
  </AuthViewFrame>
);
