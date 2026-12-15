/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Badge } from "../../../ui/core/badge";
import { Button } from "../../../ui/core/button";
import { EmptyState } from "../../../ui/core/empty-state";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Input } from "../../../ui/core/input";
import { Link } from "../../../ui/core/link";
import { Pagination } from "../../../ui/core/pagination";
import { Table } from "../../../ui/core/table";
import { cn } from "../../../ui/core/utils/cn";
import { AUTH_COPY } from "../content";
import { nestedHeadingLevel } from "./heading";
import { AuthTimestamp } from "./timestamp";
import type { AdminUsersViewProps } from "./types";

/** The administrative user listing, with its search form and its forward cursor. @public */
export const AdminUsersView: FC<AdminUsersViewProps> = ({ users, query, nextCursor, paths, icon: AppIcon, class: cls, level }) => {
  const Heading = `h${level ?? 1}` as "h1";
  const copy = AUTH_COPY.admin.users;
  const searched = query !== "";
  const listPath = paths.users.list();
  const nextSearch = query === "" ? { after: nextCursor } : { q: query, after: nextCursor };
  const nextPath = nextCursor === null ? null : paths.users.list({}, { searchParams: nextSearch });

  return (
    <div class={cn("mx-auto flex w-full max-w-4xl flex-col gap-6", cls)}>
      <Heading class='text-xl font-semibold text-foreground'>{AUTH_COPY.admin.usersHeading}</Heading>
      <Form method='get' action={listPath} class='flex items-end gap-2' data-ref='admin-user-search'>
        <FormField class='max-w-sm flex-1'>
          <FormField.Label name='q'>{copy.searchLabel}</FormField.Label>
          <Input type='search' value={query} field={{ name: "q" }} />
        </FormField>
        <Button type='submit'>{copy.search}</Button>
      </Form>
      {users.length === 0 ? (
        <EmptyState>
          <EmptyState.Title level={nestedHeadingLevel(level ?? 1)}>{copy.emptyTitle(searched)}</EmptyState.Title>
          <EmptyState.Description>{copy.emptyDescription(searched)}</EmptyState.Description>
          <EmptyState.Actions>
            <Button asChild tone='neutral' appearance='outline'>
              <a href={listPath} data-ref='admin-user-clear'>
                {copy.showAll}
              </a>
            </Button>
          </EmptyState.Actions>
        </EmptyState>
      ) : (
        <Table label={copy.table}>
          <Table.Header>
            <Table.Row>
              <Table.Head>{copy.email}</Table.Head>
              <Table.Head>{copy.role}</Table.Head>
              <Table.Head>{copy.status}</Table.Head>
              <Table.Head>{copy.verified}</Table.Head>
              <Table.Head>{copy.created}</Table.Head>
              <Table.Head>
                <span class='sr-only'>{copy.manage}</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {users.map((user) => (
              <Table.Row key={user.id} data-ref='admin-user-row'>
                <Table.Cell data-ref='admin-user-email'>{user.email}</Table.Cell>
                <Table.Cell>
                  <Badge tone={user.isAdmin ? "info" : "neutral"} data-ref='admin-user-role'>
                    {AUTH_COPY.admin.role(user.isAdmin)}
                  </Badge>
                </Table.Cell>
                <Table.Cell>
                  <Badge tone={user.deactivatedAt === null ? "success" : "warning"} data-ref='admin-user-status'>
                    {AUTH_COPY.admin.status(user.deactivatedAt === null)}
                  </Badge>
                </Table.Cell>
                <Table.Cell>
                  {user.emailVerifiedAt === null ? (
                    <Badge tone='warning' data-ref='admin-user-verified'>
                      {copy.unverified}
                    </Badge>
                  ) : (
                    <AuthTimestamp at={user.emailVerifiedAt} data-ref='admin-user-verified' />
                  )}
                </Table.Cell>
                <Table.Cell>
                  <AuthTimestamp at={user.createdAt} />
                </Table.Cell>
                <Table.Cell>
                  <Link href={paths.users.edit({ id: user.id })} decoration='hover' data-ref='admin-user-manage'>
                    {copy.manage}
                  </Link>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      )}
      {nextPath === null ? null : (
        <Pagination label={copy.pages} class='self-end'>
          <Pagination.Next icon={AppIcon} label={copy.next} href={nextPath} data-ref='admin-user-next' />
        </Pagination>
      )}
    </div>
  );
};
