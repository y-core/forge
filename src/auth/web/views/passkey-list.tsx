/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { Card } from "../../../ui/core/card";
import { EmptyState } from "../../../ui/core/empty-state";
import { Form } from "../../../ui/core/form";
import { Link } from "../../../ui/core/link";
import { AUTH_COPY } from "../content";
import { nestedHeadingLevel } from "./heading";
import { AuthAccountSection, AuthViewFrame } from "./layout";
import { AuthTimestamp } from "./timestamp";
import type { PasskeyListViewProps, PasskeyRow } from "./types";

/** The id on the passkey list's root, which each row's remove form swaps the re-rendered list into. @public */
export const AUTH_PASSKEY_LIST_ID = "auth-passkey-list";

const mandatoryId = (credentialId: string): string => `passkey-mandatory-${credentialId}`;

type PasskeyCardProps = PasskeyRow &
  Pick<PasskeyListViewProps, "mandatory" | "paths" | "csrfHeader" | "csrfField"> & { readonly level: NonNullable<PasskeyListViewProps["level"]> };

const PasskeyCard: FC<PasskeyCardProps> = ({ credential, csrfToken, mandatory, paths, csrfHeader, csrfField, level }) => {
  const Heading = `h${level}` as "h3";
  return (
    <li data-ref='credential'>
      <Card>
        <Card.Content class='flex flex-col gap-3'>
          <div class='flex flex-col gap-1'>
            <Heading data-ref='credential-label' class='text-sm font-semibold text-foreground'>
              {credential.label ?? AUTH_COPY.passkeyList.unnamed}
            </Heading>
            <span data-ref='credential-created' class='text-sm text-muted-foreground'>
              {AUTH_COPY.passkeyList.added} <AuthTimestamp at={credential.createdAt} />
            </span>
            <span data-ref='credential-used' class='text-sm text-muted-foreground'>
              {credential.lastUsedAt === null ? (
                AUTH_COPY.passkeyList.neverUsed
              ) : (
                <>
                  {AUTH_COPY.passkeyList.lastUsed} <AuthTimestamp at={credential.lastUsedAt} />
                </>
              )}
            </span>
          </div>
          {mandatory ? (
            <p id={mandatoryId(credential.id)} data-ref='credential-mandatory' class='text-sm text-pretty text-muted-foreground'>
              {AUTH_COPY.passkeyList.mandatory}
            </p>
          ) : null}
          <div class='flex items-center gap-2'>
            <Button asChild tone='neutral' appearance='outline' size='sm'>
              <a href={paths.passkeyEdit({ id: credential.id })} data-ref='credential-rename'>
                {AUTH_COPY.passkeyList.rename}
              </a>
            </Button>
            <Form
              csrfToken={csrfToken}
              csrfHeader={csrfHeader}
              csrfField={csrfField}
              {...createHxAttrs({ post: paths.passkeyRemove({ id: credential.id }), target: `#${AUTH_PASSKEY_LIST_ID}`, swap: "outerHTML" })}>
              <Button
                type='submit'
                tone='destructive'
                appearance='outline'
                size='sm'
                data-ref='credential-remove'
                disabled={mandatory}
                aria-describedby={mandatory ? mandatoryId(credential.id) : undefined}>
                {AUTH_COPY.passkeyList.remove}
              </Button>
            </Form>
          </div>
        </Card.Content>
      </Card>
    </li>
  );
};

/** The visitor's registered passkeys, one card each with its rename and remove, under an explanation that stays in view. @public */
export const PasskeyListView: FC<PasskeyListViewProps> = ({
  rows,
  mandatory,
  paths,
  enrollPath,
  backupPrompt,
  error,
  csrfHeader,
  csrfField,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
}) => {
  const section = nestedHeadingLevel(level ?? 1);
  return (
    <AuthViewFrame
      id={AUTH_PASSKEY_LIST_ID}
      class={cls}
      level={level}
      topBar={topBar}
      heading={AUTH_COPY.passkeyList.heading}
      description={<span data-ref='passkey-explanation'>{AUTH_COPY.passkeyList.description}</span>}
      action={
        <Button asChild class='w-full'>
          <a href={enrollPath} data-ref='passkey-enroll'>
            {AUTH_COPY.passkeyList.add}
          </a>
        </Button>
      }>
      {error === undefined ? null : (
        <Alert tone='destructive' data-ref='passkey-error'>
          <AppIcon name='alert' class='size-4' />
          <Alert.Title>{AUTH_COPY.passkeyList.failed}</Alert.Title>
          <Alert.Description>{error}</Alert.Description>
        </Alert>
      )}
      {backupPrompt ? (
        <Alert data-ref='passkey-backup'>
          <Alert.Title>{AUTH_COPY.passkeyList.backupTitle}</Alert.Title>
          <Alert.Description>
            {AUTH_COPY.passkeyList.backupDescription}{" "}
            <Link href={enrollPath} data-ref='passkey-backup-enroll'>
              {AUTH_COPY.passkeyList.backupLink}
            </Link>
            .
          </Alert.Description>
        </Alert>
      ) : null}
      <AuthAccountSection id='auth-passkeys-registered' level={section} heading={AUTH_COPY.passkeyList.section}>
        {rows.length === 0 ? (
          <EmptyState>
            <EmptyState.Title level={nestedHeadingLevel(section)}>{AUTH_COPY.passkeyList.emptyTitle}</EmptyState.Title>
            <EmptyState.Description>{AUTH_COPY.passkeyList.emptyDescription}</EmptyState.Description>
          </EmptyState>
        ) : (
          <ul data-ref='credential-list' class='flex flex-col gap-3'>
            {rows.map((row) => (
              <PasskeyCard
                key={row.credential.id}
                {...row}
                mandatory={mandatory}
                paths={paths}
                csrfHeader={csrfHeader}
                csrfField={csrfField}
                level={nestedHeadingLevel(section)}
              />
            ))}
          </ul>
        )}
      </AuthAccountSection>
    </AuthViewFrame>
  );
};
