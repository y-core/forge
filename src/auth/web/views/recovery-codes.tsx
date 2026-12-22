/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Button } from "../../../ui/core/button";
import { CheckboxGroup } from "../../../ui/core/checkbox-group";
import { CopyButton } from "../../../ui/core/copy-button";
import { DownloadButton } from "../../../ui/core/download-button";
import { deriveFieldId } from "../../../ui/core/field";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Input } from "../../../ui/core/input";
import { PrintButton } from "../../../ui/core/print-button";
import type { ForgeIcon } from "../../../ui/core/types";
import { cn } from "../../../ui/core/utils/cn";
import { AUTH_COPY } from "../content";
import { AuthFormErrors } from "./form-errors";
import { AuthJourneyLine } from "./journey";
import { AuthSetupProgress, AuthViewFrame } from "./layout";
import type { RecoveryCodesViewProps } from "./types";

const SAVED_FIELD = "saved";

// A cap below the 235 characters that leave `-recovery-codes` inside the 250 DownloadButton allows before `.txt`.
const FILENAME_STEM_MAX = 200;

const codeGrid = cn("grid gap-2 rounded-field border-field border-border p-4 font-mono text-sm tracking-wide text-foreground");

/** The single field a recovery code is typed into on the verify page. @internal */
export const RecoveryCodeField: FC<{ fieldError: string | undefined; icon: ForgeIcon<"alert"> }> = ({ fieldError, icon: AppIcon }) => (
  <FormField invalid={fieldError !== undefined}>
    <FormField.Label name='code'>{AUTH_COPY.recoveryCodes.codeLabel}</FormField.Label>
    <Input type='text' autocomplete='off' spellcheck={false} required field={{ name: "code", error: fieldError, description: true }} />
    <FormField.Description name='code'>{AUTH_COPY.recoveryCodes.codeDescription}</FormField.Description>
    {fieldError === undefined ? null : (
      <FormField.Error name='code'>
        <AppIcon name='alert' class='me-2 inline-block size-4' />
        {fieldError}
      </FormField.Error>
    )}
  </FormField>
);

/** The name a set is saved under, after the auth host, so a file among others says whose codes it holds. @internal */
export function recoveryCodesFilename(host: string | undefined): string {
  const stem = (host ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .slice(0, FILENAME_STEM_MAX)
    .replace(/^[.-]+|[.-]+$/g, "");
  return stem === "" ? "recovery-codes.txt" : `${stem}-recovery-codes.txt`;
}

const CodeSet: FC<{ readonly codes: readonly string[]; readonly host: string | undefined }> = ({ codes, host }) => (
  <div class='flex flex-col gap-3'>
    <ul data-ref='recovery-codes' class={codeGrid}>
      {codes.map((code) => (
        <li key={code}>{code}</li>
      ))}
    </ul>
    <div class='flex flex-wrap gap-2'>
      <DownloadButton value={`${codes.join("\n")}\n`} filename={recoveryCodesFilename(host)} data-ref='recovery-download'>
        {AUTH_COPY.recoveryCodes.downloadLabel}
      </DownloadButton>
      <CopyButton value={codes.join("\n")} copiedMessage={AUTH_COPY.recoveryCodes.copied} data-ref='recovery-copy'>
        {AUTH_COPY.recoveryCodes.copy}
      </CopyButton>
      <PrintButton data-ref='recovery-print'>{AUTH_COPY.recoveryCodes.print}</PrintButton>
    </div>
  </div>
);

const SavedField: FC<{ readonly replacing: boolean; readonly fieldError: string | undefined; readonly icon: ForgeIcon<"alert"> }> = ({
  replacing,
  fieldError,
  icon: AppIcon,
}) => (
  <CheckboxGroup name={SAVED_FIELD} error={fieldError} description={replacing}>
    <CheckboxGroup.Item name={SAVED_FIELD} value='yes' id={deriveFieldId(SAVED_FIELD)} required invalid={fieldError !== undefined}>
      {AUTH_COPY.recoveryCodes.saved}
    </CheckboxGroup.Item>
    {replacing ? (
      <CheckboxGroup.Description name={SAVED_FIELD} data-ref='recovery-old-codes'>
        {AUTH_COPY.recoveryCodes.oldCodes}
      </CheckboxGroup.Description>
    ) : null}
    {fieldError === undefined ? null : (
      <CheckboxGroup.Error name={SAVED_FIELD}>
        <AppIcon name='alert' class='me-2 inline-block size-4' />
        {fieldError}
      </CheckboxGroup.Error>
    )}
  </CheckboxGroup>
);

/** The recovery-code page: the codes left, or a new set shown once with its download, copy and print until the user confirms they saved it. @public */
export const RecoveryCodesView: FC<RecoveryCodesViewProps> = ({
  remaining,
  onboarding,
  generatePath,
  generateToken,
  issued,
  stagedCode,
  confirmPath,
  confirmToken,
  csrfHeader,
  csrfField,
  fieldError,
  error,
  host,
  appName,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) => {
  const saving = stagedCode !== undefined;
  const frame = {
    class: cls,
    level,
    topBar,
    heading: AUTH_COPY.recoveryCodes.heading({ remaining, stagedCode }),
    progress: (
      <>
        <AuthJourneyLine appName={appName} />
        <AuthSetupProgress onboarding={onboarding} current='recovery-code' />
      </>
    ),
  };
  const generate = (
    <Form action={generatePath} csrfToken={generateToken} csrfHeader={csrfHeader} csrfField={csrfField} data-ref='recovery-generate'>
      <Button type='submit' class='w-full' tone={saving ? "neutral" : "primary"} appearance={saving ? "ghost" : "solid"}>
        {remaining === null && !saving ? AUTH_COPY.recoveryCodes.generate : AUTH_COPY.recoveryCodes.regenerate}
      </Button>
    </Form>
  );
  if (!saving) {
    return (
      <AuthViewFrame
        {...frame}
        description={
          remaining === null ? (
            <span data-ref='recovery-about'>{AUTH_COPY.recoveryCodes.about}</span>
          ) : (
            <span data-ref='recovery-remaining'>{AUTH_COPY.recoveryCodes.remaining(remaining)}</span>
          )
        }>
        <AuthFormErrors title={AUTH_COPY.recoveryCodes.failed} error={error} fields={[]} icon={AppIcon} />
        {generate}
      </AuthViewFrame>
    );
  }
  return (
    <AuthViewFrame {...frame} description={<span data-ref='recovery-keep-safe'>{AUTH_COPY.recoveryCodes.keepSafe}</span>}>
      <AuthFormErrors title={AUTH_COPY.recoveryCodes.failed} error={error} fields={[{ name: SAVED_FIELD, message: fieldError }]} icon={AppIcon} />
      {issued === undefined ? null : <CodeSet codes={issued} host={host} />}
      <Form
        action={confirmPath}
        csrfToken={confirmToken}
        csrfHeader={csrfHeader}
        csrfField={csrfField}
        class='flex flex-col gap-6'
        data-ref='recovery-confirm'>
        <input type='hidden' name='code' value={stagedCode} />
        <SavedField replacing={remaining !== null} fieldError={fieldError} icon={AppIcon} />
        <Button type='submit' class='w-full' data-ref='recovery-continue'>
          {AUTH_COPY.recoveryCodes.submit}
        </Button>
      </Form>
      {issued === undefined ? generate : null}
    </AuthViewFrame>
  );
};
