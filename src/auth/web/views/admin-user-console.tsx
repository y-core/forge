/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { Form } from "../../../ui/core/form";
import { Link } from "../../../ui/core/link";
import { Table } from "../../../ui/core/table";
import { AUTH_COPY, FACTOR_LABEL } from "../content";
import type { AuthConsoleAccess } from "../types";
import { AuthConfirm } from "./confirm";
import { AuthFactorTable } from "./factors";
import { AuthAccountSection } from "./layout";
import { SecurityEventTable } from "./security-events";
import { AuthTimestamp } from "./timestamp";
import type { AdminUserConsole, AuthCsrfHeaderProps, AuthViewChrome } from "./types";

type SectionProps = AuthCsrfHeaderProps & { readonly held: AdminUserConsole; readonly level: NonNullable<AuthViewChrome["level"]> };

/** An account's apps and roles, one line each, saying which app is disabled. @internal */
export const AdminAccessList: FC<{ readonly access: readonly AuthConsoleAccess[] }> = ({ access }) => (
  <ul class='flex flex-col gap-1 text-sm' data-ref='admin-user-access'>
    {access.map((row) => (
      <li key={row.app} data-ref='admin-user-app'>
        {row.app} <span class='text-muted-foreground'>· {row.role}</span>
        {row.disabled ? <span class='text-muted-foreground'> · {AUTH_COPY.admin.userEdit.accessDisabled}</span> : null}
      </li>
    ))}
  </ul>
);

const Empty: FC<{ readonly text: string }> = ({ text }) => <p class='text-sm text-muted-foreground'>{text}</p>;

const AccessSection: FC<SectionProps> = ({ held, level }) => (
  <AuthAccountSection
    id='admin-user-access'
    level={level}
    heading={AUTH_COPY.admin.userEdit.accessHeading}
    action={
      <Link href={held.accessPath} data-ref='admin-user-access-manage'>
        {AUTH_COPY.admin.userEdit.accessManage}
      </Link>
    }>
    {held.access.length === 0 ? <Empty text={AUTH_COPY.admin.userEdit.accessEmpty} /> : <AdminAccessList access={held.access} />}
  </AuthAccountSection>
);

const SessionsTable: FC<SectionProps> = ({ held, csrfHeader, csrfField }) => {
  const copy = AUTH_COPY.admin.userEdit;
  return (
    <Table label={copy.sessionsTable} size='sm' class='text-sm' data-ref='admin-user-sessions'>
      <Table.Header>
        <Table.Row>
          <Table.Head scope='col'>{AUTH_COPY.sessions.device}</Table.Head>
          <Table.Head scope='col'>{AUTH_COPY.sessions.lastActive}</Table.Head>
          <Table.Head scope='col'>{copy.sessionApps}</Table.Head>
          {held.revoke === null ? null : (
            <Table.Head scope='col'>
              <span class='sr-only'>{AUTH_COPY.sessions.action}</span>
            </Table.Head>
          )}
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {held.sessions.map(({ session, apps }) => (
          <Table.Row key={session.id} data-ref='admin-user-session'>
            <Table.Cell data-ref='admin-user-session-device'>{session.device ?? AUTH_COPY.sessions.unknownDevice}</Table.Cell>
            <Table.Cell>
              <AuthTimestamp at={session.lastSeenAt} />
            </Table.Cell>
            <Table.Cell data-ref='admin-user-session-apps'>{apps.length === 0 ? copy.sessionNoApps : apps.join(", ")}</Table.Cell>
            {held.revoke === null ? null : (
              <Table.Cell class='text-end'>
                <Form action={held.revoke.onePath} csrfToken={held.revoke.oneToken} csrfHeader={csrfHeader} csrfField={csrfField}>
                  <input type='hidden' name='session' value={session.id} />
                  <Button type='submit' tone='neutral' appearance='ghost' size='sm' data-ref='admin-user-session-revoke'>
                    {copy.sessionRevoke}
                  </Button>
                </Form>
              </Table.Cell>
            )}
          </Table.Row>
        ))}
      </Table.Body>
    </Table>
  );
};

const SessionsSection: FC<SectionProps> = (props) => {
  const { held, level, csrfHeader, csrfField } = props;
  const copy = AUTH_COPY.admin.userEdit;
  return (
    <AuthAccountSection
      id='admin-user-sessions'
      level={level}
      heading={copy.sessionsHeading}
      description={copy.sessionsNote}
      action={
        held.revoke === null ? (
          <Link href={held.ownSessionsPath} data-ref='admin-user-own-sessions'>
            {copy.sessionsOwn}
          </Link>
        ) : undefined
      }>
      {held.sessions.length === 0 ? <Empty text={copy.sessionsEmpty} /> : <SessionsTable {...props} />}
      {held.revoke === null || held.sessions.length === 0 ? null : (
        <AuthConfirm
          id='admin-user-sessions-confirm'
          name='admin-user-sessions-revoke'
          title={copy.sessionsRevoke}
          description={copy.sessionsConfirm}
          submit={copy.sessionsRevoke}
          action={held.revoke.allPath}
          csrfToken={held.revoke.allToken}
          csrfHeader={csrfHeader}
          csrfField={csrfField}
        />
      )}
    </AuthAccountSection>
  );
};

const MethodsSection: FC<SectionProps> = ({ held, level }) => {
  const copy = AUTH_COPY.admin.userEdit;
  return (
    <AuthAccountSection
      id='admin-user-methods'
      level={level}
      heading={copy.methodsHeading}
      action={
        held.revoke === null ? (
          <Link href={held.ownFactorsPath} data-ref='admin-user-own-methods'>
            {copy.methodsOwn}
          </Link>
        ) : (
          <Link href={held.factorsPath} data-ref='admin-user-methods-manage'>
            {copy.methodsManage}
          </Link>
        )
      }>
      {held.locks.length === 0 ? null : (
        <Alert tone='warning' data-ref='admin-user-locked'>
          <Alert.Description>{copy.locked(held.locks.map((kind) => FACTOR_LABEL[kind]).join(", "))}</Alert.Description>
        </Alert>
      )}
      <AuthFactorTable factors={held.factors} manage={undefined} level={level} />
    </AuthAccountSection>
  );
};

/** What only the console shows of one account: its apps, live sessions, sign-in methods with their locks, and recent activity. @internal */
export const AdminUserConsoleSections: FC<SectionProps> = (props) => {
  const { held, level } = props;
  const copy = AUTH_COPY.admin.userEdit;
  return (
    <>
      <AccessSection {...props} />
      <SessionsSection {...props} />
      <MethodsSection {...props} />
      <AuthAccountSection id='admin-user-activity' level={level} heading={copy.activityHeading}>
        {held.events.length === 0 ? <Empty text={copy.activityEmpty} /> : <SecurityEventTable rows={held.events} />}
      </AuthAccountSection>
    </>
  );
};
