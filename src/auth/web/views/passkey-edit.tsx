/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Button } from "../../../ui/core/button";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Input } from "../../../ui/core/input";
import { Link } from "../../../ui/core/link";
import { AUTH_COPY } from "../content";
import { AuthFormErrors } from "./form-errors";
import { AuthViewFrame } from "./layout";
import { AuthTimestamp } from "./timestamp";
import type { PasskeyEditViewProps } from "./types";

/** The id on the passkey edit view's root, which its rename form swaps the re-rendered view into. @public */
export const AUTH_PASSKEY_EDIT_ID = "auth-passkey-edit";

/** The rename page for one registered passkey. @public */
export const PasskeyEditView: FC<PasskeyEditViewProps> = ({
  credential,
  renamePath,
  cancelPath,
  csrfToken,
  csrfHeader,
  csrfField,
  fieldError,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) => (
  <AuthViewFrame
    id={AUTH_PASSKEY_EDIT_ID}
    class={cls}
    level={level}
    topBar={topBar}
    heading={<span data-ref='credential-label'>{AUTH_COPY.passkeyEdit.heading({ credential })}</span>}
    description={
      <span data-ref='credential-created'>
        {AUTH_COPY.passkeyEdit.added} <AuthTimestamp at={credential.createdAt} />
      </span>
    }
    links={
      <Link href={cancelPath} data-ref='credential-rename-cancel'>
        {AUTH_COPY.backToPasskeys}
      </Link>
    }>
    <AuthFormErrors title={AUTH_COPY.passkeyEdit.failed} error={undefined} fields={[{ name: "label", message: fieldError }]} icon={AppIcon} />
    <Form
      csrfToken={csrfToken}
      csrfHeader={csrfHeader}
      csrfField={csrfField}
      {...createHxAttrs({ patch: renamePath, target: `#${AUTH_PASSKEY_EDIT_ID}`, swap: "outerHTML" })}
      class='flex flex-col gap-6'>
      <FormField invalid={fieldError !== undefined}>
        <FormField.Label name='label'>{AUTH_COPY.passkeyEdit.nameLabel}</FormField.Label>
        <Input value={credential.label ?? ""} autofocus field={{ name: "label", error: fieldError, description: true }} />
        <FormField.Description name='label'>{AUTH_COPY.passkeyEdit.nameDescription}</FormField.Description>
        {fieldError === undefined ? null : (
          <FormField.Error name='label'>
            <AppIcon name='alert' class='me-2 inline-block size-4' />
            {fieldError}
          </FormField.Error>
        )}
      </FormField>
      <Button type='submit' class='w-full' data-ref='credential-rename-submit'>
        {AUTH_COPY.passkeyEdit.submit}
      </Button>
    </Form>
  </AuthViewFrame>
);
