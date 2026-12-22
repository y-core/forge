/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Badge } from "../../../ui/core/badge";
import { Button } from "../../../ui/core/button";
import { Form } from "../../../ui/core/form";
import { Table } from "../../../ui/core/table";
import type { AuthSessionRecord } from "../../types";
import { AUTH_COPY } from "../content";
import { AuthViewFrame } from "./layout";
import { AuthTimestamp } from "./timestamp";
import type { SessionListViewProps } from "./types";

/** The id on the session list's root. @public */
export const AUTH_SESSION_LIST_ID = "auth-session-list";

type SessionRowProps = Pick<SessionListViewProps, "revokePath" | "revokeToken" | "csrfHeader" | "csrfField"> & {
  readonly row: AuthSessionRecord;
  readonly current: boolean;
};

const SessionRow: FC<SessionRowProps> = ({ row, current, revokePath, revokeToken, csrfHeader, csrfField }) => (
  <Table.Row data-ref='session'>
    <Table.Cell>
      <span class='flex flex-col'>
        <span class='flex flex-wrap items-center gap-2'>
          <span data-ref='session-device' class='text-sm font-medium text-foreground'>
            {row.device ?? AUTH_COPY.sessions.unknownDevice}
          </span>
          {current ? (
            <Badge tone='info' data-ref='session-current'>
              {AUTH_COPY.sessions.thisDevice}
            </Badge>
          ) : null}
        </span>
        <span class='text-sm text-muted-foreground'>
          <span data-ref='session-signed-in'>
            {AUTH_COPY.sessions.signedIn} <AuthTimestamp at={row.signedInAt} />
          </span>
          {row.stepUpKind === null ? null : (
            <>
              {" · "}
              <span data-ref='session-step-up'>{AUTH_COPY.sessions.verifiedWith(row.stepUpKind)}</span>
            </>
          )}
        </span>
      </span>
    </Table.Cell>
    <Table.Cell class='text-sm whitespace-nowrap text-muted-foreground'>
      <AuthTimestamp at={row.lastSeenAt} data-ref='session-seen' />
    </Table.Cell>
    <Table.Cell class='text-end'>
      {current ? null : (
        <Form action={revokePath} csrfToken={revokeToken} csrfHeader={csrfHeader} csrfField={csrfField} data-ref='session-revoke'>
          <input type='hidden' name='session' value={row.id} />
          <Button type='submit' tone='neutral' appearance='ghost' size='sm'>
            {AUTH_COPY.sessions.revoke}
          </Button>
        </Form>
      )}
    </Table.Cell>
  </Table.Row>
);

/** Every live session on the account in one table, the current one first and marked "This device", each other one with its own sign-out. @public */
export const SessionListView: FC<SessionListViewProps> = ({
  rows,
  currentId,
  revokePath,
  revokeToken,
  revokeOthersPath,
  revokeOthersToken,
  csrfHeader,
  csrfField,
  class: cls,
  level,
  topBar,
}) => {
  const others = rows.some((row) => row.id !== currentId);
  const ordered = [...rows.filter((row) => row.id === currentId), ...rows.filter((row) => row.id !== currentId)];
  return (
    <AuthViewFrame
      id={AUTH_SESSION_LIST_ID}
      class={cls}
      level={level}
      topBar={topBar}
      heading={AUTH_COPY.sessions.heading}
      description={AUTH_COPY.sessions.description}
      action={
        others ? (
          <Form
            action={revokeOthersPath}
            csrfToken={revokeOthersToken}
            csrfHeader={csrfHeader}
            csrfField={csrfField}
            data-ref='sessions-revoke-others'>
            <Button type='submit' class='w-full'>
              {AUTH_COPY.sessions.revokeOthers}
            </Button>
          </Form>
        ) : undefined
      }>
      <Table label={AUTH_COPY.sessions.table} size='sm' class='text-sm' data-ref='session-table'>
        <Table.Header>
          <Table.Row>
            <Table.Head scope='col'>{AUTH_COPY.sessions.device}</Table.Head>
            <Table.Head scope='col'>{AUTH_COPY.sessions.lastActive}</Table.Head>
            <Table.Head scope='col'>
              <span class='sr-only'>{AUTH_COPY.sessions.action}</span>
            </Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {ordered.map((row) => (
            <SessionRow
              key={row.id}
              row={row}
              current={row.id === currentId}
              revokePath={revokePath}
              revokeToken={revokeToken}
              csrfHeader={csrfHeader}
              csrfField={csrfField}
            />
          ))}
        </Table.Body>
      </Table>
    </AuthViewFrame>
  );
};
