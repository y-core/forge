/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Button } from "../../../ui/core/button";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Input } from "../../../ui/core/input";
import { Turnstile } from "../../../ui/core/turnstile";
import { AUTH_COPY } from "../content";
import { AuthFormErrors } from "./form-errors";
import { AuthViewFrame } from "./layout";
import type { ApprovalViewProps } from "./types";

/** The id on the approval prompt's root, which its form swaps the re-rendered prompt into. @public */
export const AUTH_APPROVAL_ID = "auth-approval";

/** The administrator approval prompt: one code field and the challenge `defineApproval` requires, submitted over htmx. @public */
export const ApprovalView: FC<ApprovalViewProps> = ({
  submitPath,
  csrfToken,
  csrfHeader,
  csrfField,
  fieldError,
  turnstile,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) => (
  <AuthViewFrame
    id={AUTH_APPROVAL_ID}
    class={cls}
    level={level}
    topBar={topBar}
    heading={AUTH_COPY.approval.heading}
    description={AUTH_COPY.approval.description}>
    <AuthFormErrors title={AUTH_COPY.approval.failed} error={undefined} fields={[{ name: "code", message: fieldError }]} icon={AppIcon} />
    <Form
      action={submitPath}
      csrfToken={csrfToken}
      csrfHeader={csrfHeader}
      csrfField={csrfField}
      {...createHxAttrs({ post: submitPath, target: `#${AUTH_APPROVAL_ID}`, swap: "outerHTML" })}
      class='flex flex-col gap-6'>
      <FormField invalid={fieldError !== undefined}>
        <FormField.Label name='code'>{AUTH_COPY.approval.codeLabel}</FormField.Label>
        <Input type='password' autocomplete='off' autofocus required data-ref='approval-code' field={{ name: "code", error: fieldError }} />
        {fieldError === undefined ? null : (
          <FormField.Error name='code'>
            <AppIcon name='alert' class='me-2 inline-block size-4' />
            {fieldError}
          </FormField.Error>
        )}
      </FormField>
      {turnstile === undefined ? null : (
        <Turnstile siteKey={turnstile.siteKey} action={turnstile.action} challenge='submit' appearance='interaction-only' />
      )}
      <Button type='submit' class='w-full' data-ref='approval-submit'>
        {AUTH_COPY.approval.submit}
      </Button>
    </Form>
  </AuthViewFrame>
);
