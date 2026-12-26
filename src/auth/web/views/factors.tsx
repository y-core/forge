/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { EmptyState } from "../../../ui/core/empty-state";
import { Form } from "../../../ui/core/form";
import { Link } from "../../../ui/core/link";
import { Separator } from "../../../ui/core/separator";
import { Status } from "../../../ui/core/status";
import { Table } from "../../../ui/core/table";
import { cn } from "../../../ui/core/utils/cn";
import type { AuthFactorKind } from "../../types";
import { AUTH_COPY, FACTOR_LABEL } from "../content";
import { AuthConfirm } from "./confirm";
import { nestedHeadingLevel } from "./heading";
import { AuthContinue } from "./journey";
import { AuthAccountSection, AuthViewFrame } from "./layout";
import { AuthTimestamp } from "./timestamp";
import type { AuthFactorRow, AuthFactorsResetForm, AuthFactorsTriggerProps, AuthFactorsViewProps, AuthViewChrome } from "./types";

/** The factors panel's root, which the administrator's reset and clear-locks forms swap their answer over. @public */
export const AUTH_FACTORS_ID = "auth-factors";

const PANEL_SWAP = { target: `#${AUTH_FACTORS_ID}`, swap: "outerHTML" } as const;

// htmx asks for the whole page when it selects, so a full page's `<main>` comes back as the `<main>` and a nested panel's section as the section.
const PAGE_SWAP = { ...PANEL_SWAP, select: `#${AUTH_FACTORS_ID}` } as const;

type PanelSwap = typeof PANEL_SWAP | typeof PAGE_SWAP;

const STATE_TONE: Readonly<Record<AuthFactorRow["state"], "success" | "warning" | "neutral">> = {
  always: "success",
  enrolled: "success",
  pending: "warning",
  none: "neutral",
};

/** The control that fetches the panel, replacing itself with what comes back. @public */
export const AuthFactorsTrigger: FC<AuthFactorsTriggerProps> = ({ loadPath, label, class: cls }) => (
  <Button asChild tone='neutral' appearance='outline' size='sm' class={cn("self-start", cls)}>
    <a href={loadPath} data-ref='factors-trigger' {...createHxAttrs({ get: loadPath, swap: "outerHTML" })}>
      {label ?? AUTH_COPY.factors.trigger}
    </a>
  </Button>
);

function factorManagePath(kind: AuthFactorKind, manage: AuthFactorsViewProps["manage"]): string | undefined {
  if (manage === undefined) return undefined;
  if (kind === "passkey") return manage.passkeys();
  if (kind === "totp-app") return manage.totp();
  if (kind === "recovery-code") return manage.recoveryCodes();
  return undefined;
}

const FactorWhen: FC<{ row: AuthFactorRow }> = ({ row }) => {
  if (row.lastUsedAt !== null)
    return (
      <>
        {AUTH_COPY.factors.lastUsed} <AuthTimestamp at={row.lastUsedAt} />
      </>
    );
  if (row.at === null) return null;
  return (
    <>
      {row.state === "pending" ? AUTH_COPY.factors.started : AUTH_COPY.factors.added} <AuthTimestamp at={row.at} />
    </>
  );
};

const AuthFactorRowView: FC<{ row: AuthFactorRow; manage: string | undefined }> = ({ row, manage }) => {
  const status = { tone: STATE_TONE[row.state], label: AUTH_COPY.factors.status[row.state] };
  return (
    <Table.Row data-ref='factor'>
      <Table.Cell>
        <span class='flex flex-col'>
          <span data-ref='factor-name' class='text-sm font-medium text-foreground'>
            {FACTOR_LABEL[row.kind]}
          </span>
          {row.lastUsedAt === null && row.at === null ? null : (
            <span data-ref='factor-at' class='text-sm text-muted-foreground'>
              <FactorWhen row={row} />
            </span>
          )}
        </span>
      </Table.Cell>
      <Table.Cell>
        <span data-ref='factor-state' class='flex items-center gap-2'>
          <Status label={status.label} tone={status.tone} size='sm' aria-hidden='true' />
          <span>{status.label}</span>
        </span>
      </Table.Cell>
      <Table.Cell class='text-end'>
        {manage === undefined ? null : (
          <Button asChild appearance='ghost' tone='neutral' size='sm'>
            <a href={manage} data-ref='factor-manage'>
              {row.state === "none" ? AUTH_COPY.factors.setUp : AUTH_COPY.factors.manage}
            </a>
          </Button>
        )}
      </Table.Cell>
    </Table.Row>
  );
};

const AdminActions: FC<{
  readonly reset: AuthFactorsResetForm | undefined;
  readonly clearLocks: AuthFactorsResetForm | undefined;
  readonly swap: PanelSwap;
}> = ({ reset, clearLocks, swap }) => (
  <>
    {clearLocks === undefined ? null : (
      <Form
        action={clearLocks.path}
        csrfToken={clearLocks.csrfToken}
        csrfHeader={clearLocks.csrfHeader}
        csrfField={clearLocks.csrfField}
        {...createHxAttrs({ post: clearLocks.path, ...swap })}
        class='flex flex-col gap-2'>
        <Button type='submit' tone='neutral' class='self-start' data-ref='factors-clear-locks'>
          {AUTH_COPY.factors.clearLocks}
        </Button>
      </Form>
    )}
    {clearLocks === undefined || reset === undefined ? null : <Separator />}
    {reset === undefined ? null : (
      <AuthConfirm
        id='auth-factors-reset'
        title={AUTH_COPY.factors.reset}
        description={AUTH_COPY.factors.resetConfirm}
        submit={AUTH_COPY.factors.reset}
        action={reset.path}
        csrfToken={reset.csrfToken}
        csrfHeader={reset.csrfHeader}
        csrfField={reset.csrfField}
        hx={createHxAttrs({ post: reset.path, ...swap })}
        name='factors-reset'
      />
    )}
  </>
);

/** The offered factors as a table of method, status and action, or the empty state where the deployment offers none. @internal */
export const AuthFactorTable: FC<Pick<AuthFactorsViewProps, "factors" | "manage"> & { readonly level: NonNullable<AuthViewChrome["level"]> }> = ({
  factors,
  manage,
  level,
}) =>
  factors.length === 0 ? (
    <EmptyState>
      <EmptyState.Title level={level}>{AUTH_COPY.factors.emptyTitle}</EmptyState.Title>
      <EmptyState.Description>{AUTH_COPY.factors.emptyDescription}</EmptyState.Description>
    </EmptyState>
  ) : (
    <Table label={AUTH_COPY.factors.heading} data-ref='factor-table'>
      <Table.Header>
        <Table.Row>
          <Table.Head scope='col'>{AUTH_COPY.factors.method}</Table.Head>
          <Table.Head scope='col'>{AUTH_COPY.factors.state}</Table.Head>
          <Table.Head scope='col'>
            <span class='sr-only'>{AUTH_COPY.factors.action}</span>
          </Table.Head>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {factors.map((row) => (
          <AuthFactorRowView key={row.kind} row={row} manage={factorManagePath(row.kind, manage)} />
        ))}
      </Table.Body>
    </Table>
  );

/** One account's sign-in methods as one table of method, status and action, identical whoever is reading them. @public */
export const AuthFactorsView: FC<AuthFactorsViewProps> = ({
  factors,
  manage,
  recovered,
  onward,
  replaceAppPath,
  reset,
  clearLocks,
  error,
  icon: AppIcon,
  class: cls,
  level,
  topBar,
  bare,
}) => {
  const section = nestedHeadingLevel(level ?? 1);
  return (
    <AuthViewFrame
      id={AUTH_FACTORS_ID}
      class={cn(bare === true ? "mx-auto w-full max-w-2xl" : undefined, cls)}
      level={level}
      topBar={topBar}
      bare={bare}
      heading={AUTH_COPY.factors.heading}
      description={AUTH_COPY.factors.description}
      links={
        manage === undefined ? undefined : (
          <Link href={manage.sessions()} data-ref='factors-sessions'>
            {AUTH_COPY.factors.sessions}
          </Link>
        )
      }>
      {error === undefined ? null : (
        <Alert tone='destructive' data-ref='factors-refusal'>
          <Alert.Title>{AUTH_COPY.factors.refusedTitle}</Alert.Title>
          <Alert.Description>{error}</Alert.Description>
        </Alert>
      )}
      {recovered === undefined ? null : (
        <Alert tone='info' data-ref='factors-recovered'>
          <AppIcon name='key' class='size-4' />
          <Alert.Title>{AUTH_COPY.factors.recoveredTitle}</Alert.Title>
          <Alert.Description>
            {AUTH_COPY.factors.recoveredLeft(recovered)} {AUTH_COPY.factors.recoveredReplace}
            {replaceAppPath === undefined ? null : (
              <>
                {" "}
                {AUTH_COPY.factors.recoveredApp}{" "}
                <Link href={replaceAppPath} data-ref='factors-replace-app'>
                  {AUTH_COPY.factors.recoveredAppLink}
                </Link>
                .
              </>
            )}
          </Alert.Description>
        </Alert>
      )}
      {onward === undefined ? null : <AuthContinue onward={onward} class='w-full' />}
      <AuthFactorTable factors={factors} manage={manage} level={section} />
      {reset === undefined && clearLocks === undefined ? null : (
        <AuthAccountSection id='auth-factors-admin' level={section} heading={AUTH_COPY.factors.admin}>
          <AdminActions reset={reset} clearLocks={clearLocks} swap={(level ?? 1) === 1 ? PAGE_SWAP : PANEL_SWAP} />
        </AuthAccountSection>
      )}
    </AuthViewFrame>
  );
};
