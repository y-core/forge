/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { FormField } from "../../../ui/core/field-layout";
import { Input } from "../../../ui/core/input";
import { Link } from "../../../ui/core/link";
import {
  PASSKEY,
  PASSKEY_CSRF_HEADER_ATTR,
  PASSKEY_MODE_ATTR,
  PASSKEY_OPTIONS_PATH_ATTR,
  PASSKEY_OPTIONS_TOKEN_ATTR,
  PASSKEY_REDIRECT_ATTR,
  PASSKEY_SCOPE,
  PASSKEY_VERIFY_PATH_ATTR,
  PASSKEY_VERIFY_TOKEN_ATTR,
} from "../../passkey-contract";
import { AUTH_COPY } from "../content";
import { AuthJourneyLine } from "./journey";
import { AuthViewFrame } from "./layout";
import { AuthSignout } from "./signout";
import type { AuthPasskeyContract, PasskeyEnrollViewProps } from "./types";

// Hand-rendered rather than wrapped in `Resumable` — `UI_CLIENT_RUNTIME.md` §2a.
/** The passkey ceremony's scope root, carrying the contract attributes the controller resumes on. @internal */
export const AuthPasskeyScope: FC<{ contract: AuthPasskeyContract; class?: string | undefined }> = ({ contract, class: cls, children }) => (
  <div
    data-scope={PASSKEY_SCOPE}
    {...{ [PASSKEY_MODE_ATTR]: contract.mode }}
    {...{ [PASSKEY_OPTIONS_PATH_ATTR]: contract.optionsPath }}
    {...{ [PASSKEY_VERIFY_PATH_ATTR]: contract.verifyPath }}
    {...{ [PASSKEY_OPTIONS_TOKEN_ATTR]: contract.optionsToken }}
    {...{ [PASSKEY_VERIFY_TOKEN_ATTR]: contract.verifyToken }}
    {...(contract.csrfHeader === undefined ? {} : { [PASSKEY_CSRF_HEADER_ATTR]: contract.csrfHeader })}
    {...(contract.redirect === undefined ? {} : { [PASSKEY_REDIRECT_ATTR]: contract.redirect })}
    class={cls}>
    {children}
  </div>
);

// No `aria-live` here: the controller speaks the outcome through `announce()` and the page's one
// `<Announcer />`, so a live region of its own would be heard twice. This line is the visible half only.
/** The progress line and the no-WebAuthn fallback every ceremony renders, whichever page hosts it. @internal */
export const AuthPasskeyStatus: FC<{ unsupported: string }> = ({ unsupported }) => (
  <>
    <p data-ref={PASSKEY.status} class='max-w-prose text-sm text-pretty text-muted-foreground' />
    <p data-ref={PASSKEY.unsupported} hidden class='max-w-prose text-sm text-pretty text-muted-foreground'>
      {unsupported}
    </p>
  </>
);

/** The passkey enrollment page, whether the factor policy owes one or the visitor chose to add another. @public */
export const PasskeyEnrollView: FC<PasskeyEnrollViewProps> = ({
  contract,
  exit,
  csrfHeader,
  csrfField,
  email,
  error,
  appName,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) => (
  <AuthViewFrame
    class={cls}
    level={level}
    topBar={topBar}
    progress={<AuthJourneyLine appName={appName} />}
    heading={AUTH_COPY.passkeyEnroll.heading}
    description={AUTH_COPY.passkeyEnroll.description(exit.kind === "signout", email)}
    links={
      exit.kind === "signout" ? (
        <div class='flex flex-wrap items-baseline justify-center gap-1 text-pretty text-muted-foreground'>
          <span>{AUTH_COPY.passkeyEnroll.notNow}</span>
          <AuthSignout action={exit.path} csrfToken={exit.csrfToken} csrfHeader={csrfHeader} csrfField={csrfField} appearance='ghost' size='sm' />
          <span>{AUTH_COPY.passkeyEnroll.finishLater}</span>
        </div>
      ) : (
        <Link href={exit.path}>{AUTH_COPY.backToPasskeys}</Link>
      )
    }>
    {error === undefined ? null : (
      <Alert tone='destructive'>
        <AppIcon name='alert' class='size-4' />
        <Alert.Title>{AUTH_COPY.passkeyEnroll.failed}</Alert.Title>
        <Alert.Description>{error}</Alert.Description>
      </Alert>
    )}
    <AuthPasskeyScope contract={contract} class='flex flex-col gap-3'>
      <FormField>
        <FormField.Label name='nickname'>{AUTH_COPY.passkeyEnroll.nameLabel}</FormField.Label>
        <Input data-ref={PASSKEY.nickname} field={{ name: "nickname", description: true }} autocomplete='off' />
        <FormField.Description name='nickname'>{AUTH_COPY.passkeyEnroll.nameDescription}</FormField.Description>
      </FormField>
      <Button type='button' data-ref={PASSKEY.trigger} class='w-full'>
        <AppIcon name='key' class='size-4' />
        {AUTH_COPY.passkeyEnroll.submit}
      </Button>
      <AuthPasskeyStatus unsupported={AUTH_COPY.passkeyEnroll.unsupported} />
    </AuthPasskeyScope>
  </AuthViewFrame>
);
