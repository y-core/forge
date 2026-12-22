/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Button } from "../../../ui/core/button";
import { Form } from "../../../ui/core/form";
import { AUTH_COPY } from "../content";
import { AuthViewFrame } from "./layout";
import type { AuthSignoutProps, SignoutConfirmViewProps } from "./types";

/** The control that ends a session, placed wherever a host wants it — a navbar panel, a card footer. @public */
export const AuthSignout: FC<AuthSignoutProps> = ({
  action,
  csrfToken,
  csrfHeader,
  csrfField,
  label,
  tone,
  appearance,
  size,
  menuitem,
  class: cls,
}) => (
  <Form action={action} csrfToken={csrfToken} csrfHeader={csrfHeader} csrfField={csrfField}>
    <Button
      type='submit'
      role={menuitem === true ? "menuitem" : undefined}
      tone={tone ?? "neutral"}
      appearance={appearance ?? "outline"}
      size={size}
      class={cls}
      data-ref='signout'>
      {label ?? AUTH_COPY.signout.submit}
    </Button>
  </Form>
);

/** The page a sign-out its token could not authorize lands on, with a freshly minted one. @public */
export const SignoutConfirmView: FC<SignoutConfirmViewProps> = ({ submitPath, csrfToken, csrfHeader, csrfField, class: cls, level, topBar }) => (
  <AuthViewFrame class={cls} level={level} topBar={topBar} heading={AUTH_COPY.signout.heading} description={AUTH_COPY.signout.description}>
    <AuthSignout
      action={submitPath}
      csrfToken={csrfToken}
      csrfHeader={csrfHeader}
      csrfField={csrfField}
      tone='primary'
      appearance='solid'
      class='w-full'
    />
  </AuthViewFrame>
);
