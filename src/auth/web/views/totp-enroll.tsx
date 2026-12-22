/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { parseOtpauthTotpUri } from "../../../html/otpauth";
import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Badge } from "../../../ui/core/badge";
import { Button } from "../../../ui/core/button";
import { CopyButton } from "../../../ui/core/copy-button";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Link } from "../../../ui/core/link";
import { OtpInput } from "../../../ui/core/otp-input";
import { QrCode } from "../../../ui/core/qr-code";
import type { ForgeIcon, OtpLength } from "../../../ui/core/types";
import { cn } from "../../../ui/core/utils/cn";
import { AUTH_TOTP_DIGITS, AUTH_TOTP_PERIOD_SECONDS } from "../../config";
import { AUTH_COPY } from "../content";
import { AuthFormErrors } from "./form-errors";
import { AuthJourneyLine } from "./journey";
import { AuthSetupProgress, AuthViewFrame } from "./layout";
import { AuthTimestamp } from "./timestamp";
import type { TotpEnrollViewProps } from "./types";

/** The id on the authenticator-app view's root in either state, which its remove form swaps the answer into. @public */
export const AUTH_TOTP_ID = "auth-totp";

const MANDATORY_ID = "totp-mandatory";

const keyBox = cn("min-w-0 flex-1 rounded-field border-field border-border px-3 py-2 font-mono text-sm tracking-wide break-words text-foreground");

/** `key` in groups of four, the way an authenticator app's manual entry shows it. @internal */
export function groupTotpKey(key: string): string {
  return (key.match(/.{1,4}/g) ?? []).join(" ");
}

const PageAlert: FC<{
  readonly refName: string;
  readonly title: string;
  readonly message: string | undefined;
  readonly icon: ForgeIcon<"alert">;
}> = ({ refName, title, message, icon: AppIcon }) =>
  message === undefined ? null : (
    <Alert tone='destructive' data-ref={refName}>
      <AppIcon name='alert' class='size-4' />
      <Alert.Title>{title}</Alert.Title>
      <Alert.Description>{message}</Alert.Description>
    </Alert>
  );

const TotpKey: FC<{ readonly secret: string; readonly uri: string }> = ({ secret, uri }) => {
  const appHref = parseOtpauthTotpUri(uri);
  return (
    <div data-ref='totp-key' class='flex flex-col gap-2'>
      <p class='text-sm font-medium text-foreground'>{AUTH_COPY.totp.keyLabel}</p>
      <div class='flex items-start gap-2'>
        <code data-ref='totp-secret' class={keyBox}>
          {groupTotpKey(secret)}
        </code>
        <CopyButton value={secret} copiedMessage={AUTH_COPY.totp.keyCopied} data-ref='totp-copy'>
          {AUTH_COPY.totp.copyKey}
        </CopyButton>
      </div>
      {appHref === null ? null : (
        <Link href={appHref} decoration='hover' class='self-start text-sm' data-ref='totp-open-app'>
          {AUTH_COPY.totp.openApp}
        </Link>
      )}
    </div>
  );
};

const TotpCodeField: FC<{
  readonly digits: OtpLength;
  readonly period: number;
  readonly fieldError: string | undefined;
  readonly icon: ForgeIcon<"alert">;
}> = ({ digits, period, fieldError, icon: AppIcon }) => (
  <FormField invalid={fieldError !== undefined}>
    <FormField.Label name='code'>{AUTH_COPY.totp.codeLabel(digits)}</FormField.Label>
    <OtpInput length={digits} invalid={fieldError !== undefined} field={{ name: "code", error: fieldError, description: true }} />
    <FormField.Description name='code'>{AUTH_COPY.totp.codeDescription(period)}</FormField.Description>
    {fieldError === undefined ? null : (
      <FormField.Error name='code'>
        <AppIcon name='alert' class='me-2 inline-block size-4' />
        {fieldError}
      </FormField.Error>
    )}
  </FormField>
);

/** The authenticator-app page: the once-only QR code and key and their confirmation, or the settled enrollment. @public */
export const TotpEnrollView: FC<TotpEnrollViewProps> = ({
  state,
  onboarding,
  enrollPath,
  removePath,
  replacePath,
  csrfToken,
  csrfHeader,
  csrfField,
  mandatory,
  codeDigits,
  codePeriodSeconds,
  fieldError,
  error,
  appName,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) => {
  const frame = {
    id: AUTH_TOTP_ID,
    class: cls,
    level,
    topBar,
    progress: <AuthJourneyLine appName={appName} />,
    heading: AUTH_COPY.totp.heading(state),
  };
  const setupProgress = (
    <>
      <AuthJourneyLine appName={appName} />
      <AuthSetupProgress onboarding={onboarding} current='totp-app' />
    </>
  );
  if (state.status === "unstarted") {
    return (
      <AuthViewFrame
        {...frame}
        progress={setupProgress}
        description={
          state.mode === "replace" ? (
            <span data-ref='totp-replacing'>{AUTH_COPY.totp.replacing}</span>
          ) : (
            <span data-ref='totp-unstarted'>{AUTH_COPY.totp.about}</span>
          )
        }>
        <PageAlert refName='totp-error' title={AUTH_COPY.totp.changedTitle} message={error} icon={AppIcon} />
        <PageAlert refName='totp-restart' title={AUTH_COPY.totp.restartTitle} message={fieldError} icon={AppIcon} />
        <Form action={state.beginPath} csrfToken={csrfToken} csrfHeader={csrfHeader} csrfField={csrfField}>
          <Button type='submit' class='w-full' data-ref='totp-begin'>
            {state.mode === "replace" ? AUTH_COPY.totp.beginReplace : AUTH_COPY.totp.begin}
          </Button>
        </Form>
      </AuthViewFrame>
    );
  }
  if (state.status === "enrolled") {
    return (
      <AuthViewFrame {...frame} description={<span data-ref='totp-about'>{AUTH_COPY.totp.about}</span>}>
        <span class='flex items-center gap-2'>
          <Badge tone='success' data-ref='totp-status'>
            {AUTH_COPY.totp.enrolled}
          </Badge>
          <span data-ref='totp-enrolled' class='text-sm text-muted-foreground'>
            {AUTH_COPY.totp.confirmed} <AuthTimestamp at={state.enrolledAt} />
          </span>
        </span>
        <PageAlert refName='totp-error' title={AUTH_COPY.totp.removeFailed} message={error} icon={AppIcon} />
        {replacePath === undefined ? null : (
          <Link href={replacePath} decoration='hover' class='self-start' data-ref='totp-replace'>
            {AUTH_COPY.totp.replace}
          </Link>
        )}
        {removePath === undefined ? null : (
          <Form
            csrfToken={csrfToken}
            csrfHeader={csrfHeader}
            csrfField={csrfField}
            class='flex flex-col items-start gap-2'
            {...createHxAttrs({ post: removePath, target: `#${AUTH_TOTP_ID}`, swap: "outerHTML" })}>
            {mandatory ? (
              <span id={MANDATORY_ID} data-ref='totp-mandatory' class='text-sm text-muted-foreground'>
                {AUTH_COPY.totp.mandatory}
                {replacePath === undefined ? null : (
                  <>
                    {" "}
                    <Link href={replacePath} data-ref='totp-mandatory-replace'>
                      {AUTH_COPY.totp.replaceInstead}
                    </Link>
                  </>
                )}
              </span>
            ) : null}
            <Button
              type='submit'
              tone='destructive'
              appearance='outline'
              data-ref='totp-remove'
              disabled={mandatory}
              aria-describedby={mandatory ? MANDATORY_ID : undefined}>
              {AUTH_COPY.totp.remove}
            </Button>
          </Form>
        )}
      </AuthViewFrame>
    );
  }
  const digits = codeDigits ?? AUTH_TOTP_DIGITS;
  return (
    <AuthViewFrame
      {...frame}
      progress={setupProgress}
      description={
        state.status === "replacing" ? (
          <span data-ref='totp-replacing'>{AUTH_COPY.totp.scanReplacing}</span>
        ) : (
          <span data-ref='totp-replaces'>{AUTH_COPY.totp.scan}</span>
        )
      }>
      <AuthFormErrors title={AUTH_COPY.totp.changedTitle} error={error} fields={[{ name: "code", message: fieldError }]} icon={AppIcon} />
      <QrCode value={state.uri} label={AUTH_COPY.totp.qrLabel} class='mx-auto' data-ref='totp-qr' />
      <TotpKey secret={state.secret} uri={state.uri} />
      <Form action={enrollPath} csrfToken={csrfToken} csrfHeader={csrfHeader} csrfField={csrfField} class='flex flex-col gap-6'>
        <TotpCodeField digits={digits} period={codePeriodSeconds ?? AUTH_TOTP_PERIOD_SECONDS} fieldError={fieldError} icon={AppIcon} />
        <Button type='submit' class='w-full' data-ref='totp-confirm'>
          {AUTH_COPY.totp.submit}
        </Button>
      </Form>
    </AuthViewFrame>
  );
};
