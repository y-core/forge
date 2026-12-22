/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { Form } from "../../../ui/core/form";
import { Link } from "../../../ui/core/link";
import { AUTH_COPY } from "../content";
import { AuthViewFrame } from "./layout";
import type { UnlockViewProps } from "./types";

/** The page an emailed-code unlock link opens: one button that spends it, or the refusal when it cannot be used. @public */
export const UnlockView: FC<UnlockViewProps> = ({
  submitPath,
  signinPath,
  csrfToken,
  csrfHeader,
  csrfField,
  token,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) =>
  token === null ? (
    <AuthViewFrame
      class={cls}
      level={level}
      topBar={topBar}
      heading={AUTH_COPY.unlock.heading}
      links={<Link href={signinPath}>{AUTH_COPY.goToSignin}</Link>}>
      <Alert tone='destructive' data-ref='unlock-refused'>
        <AppIcon name='alert' class='size-4' />
        <Alert.Title>{AUTH_COPY.unlock.refusedTitle}</Alert.Title>
        <Alert.Description>{AUTH_COPY.unlock.refusedDescription}</Alert.Description>
      </Alert>
    </AuthViewFrame>
  ) : (
    <AuthViewFrame class={cls} level={level} topBar={topBar} heading={AUTH_COPY.unlock.heading} description={AUTH_COPY.unlock.description}>
      <Form action={submitPath} csrfToken={csrfToken} csrfHeader={csrfHeader} csrfField={csrfField} class='flex flex-col gap-6'>
        <input type='hidden' name='token' value={token} />
        <Button type='submit' class='w-full' data-ref='unlock'>
          {AUTH_COPY.unlock.submit}
        </Button>
      </Form>
    </AuthViewFrame>
  );
