/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Button } from "../../../ui/core/button";
import { EmptyState } from "../../../ui/core/empty-state";
import { Pagination } from "../../../ui/core/pagination";
import { Table } from "../../../ui/core/table";
import type { AuthSecurityEvent } from "../../types";
import { AUTH_COPY, EVENT_LABEL, FACTOR_LABEL } from "../content";
import { nestedHeadingLevel } from "./heading";
import { AuthViewFrame } from "./layout";
import { authMoment } from "./timestamp";
import type { SecurityEventListViewProps } from "./types";

/** The id on the security event list's root. @public */
export const AUTH_SECURITY_EVENT_LIST_ID = "auth-security-event-list";

const SecurityEventRow: FC<{ readonly row: AuthSecurityEvent }> = ({ row }) => {
  const moment = authMoment(row.at);
  const factor = row.factorKind === null ? null : <span data-ref='security-event-factor'>{FACTOR_LABEL[row.factorKind]}</span>;
  const admin = row.adminId === null ? null : <span data-ref='security-event-admin'>{AUTH_COPY.activity.byAdmin}</span>;
  return (
    <Table.Row data-ref='security-event'>
      <Table.Cell>
        <span class='flex flex-col'>
          <span data-ref='security-event-type' class='text-sm font-medium text-foreground'>
            {EVENT_LABEL[row.type]}
          </span>
          {factor === null && admin === null ? null : (
            <span data-ref='security-event-meta' class='text-sm text-muted-foreground'>
              {factor}
              {factor === null || admin === null ? null : " · "}
              {admin}
            </span>
          )}
        </span>
      </Table.Cell>
      <Table.Cell class='text-end align-top'>
        <time data-ref='security-event-at' datetime={moment.datetime} class='flex flex-col text-sm whitespace-nowrap tabular-nums'>
          <span class='text-foreground'>{moment.date}</span>
          <span class='text-muted-foreground'>{AUTH_COPY.activity.time(moment.time)}</span>
        </time>
      </Table.Cell>
    </Table.Row>
  );
};

/** One page of an account's security events as a table of event and time, with links to the older page and back to the newest. @public */
export const SecurityEventListView: FC<SecurityEventListViewProps> = ({ rows, olderPath, newestPath, icon, class: cls, level, topBar }) => {
  const copy = AUTH_COPY.activity;
  return (
    <AuthViewFrame id={AUTH_SECURITY_EVENT_LIST_ID} class={cls} level={level} topBar={topBar} heading={copy.heading} description={copy.description}>
      {rows.length === 0 ? (
        <EmptyState>
          <EmptyState.Title level={nestedHeadingLevel(level ?? 1)}>{copy.emptyTitle}</EmptyState.Title>
          <EmptyState.Description>{copy.emptyDescription}</EmptyState.Description>
        </EmptyState>
      ) : (
        <Table label={copy.table} size='sm' class='text-sm' data-ref='security-event-table'>
          <Table.Header>
            <Table.Row>
              <Table.Head scope='col'>{copy.event}</Table.Head>
              <Table.Head scope='col' class='text-end'>
                {copy.when}
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((row) => (
              <SecurityEventRow key={row.id} row={row} />
            ))}
          </Table.Body>
        </Table>
      )}
      {olderPath === null && newestPath === null ? null : (
        <Pagination label={copy.pages} class='flex justify-end' data-ref='security-event-pages'>
          {newestPath === null ? null : (
            <li>
              <Button asChild tone='neutral' appearance='ghost' size='sm'>
                <a href={newestPath} data-ref='security-event-newest'>
                  {copy.newest}
                </a>
              </Button>
            </li>
          )}
          {olderPath === null ? null : (
            <Pagination.Next icon={icon} label={copy.olderLabel} href={olderPath} data-ref='security-event-older'>
              {copy.older}
            </Pagination.Next>
          )}
        </Pagination>
      )}
    </AuthViewFrame>
  );
};
