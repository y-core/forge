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
import type { AdminUserFilter } from "../../types";
import { AUTH_COPY } from "../content";
import { ADMIN_USER_FILTERS } from "../schemas";
import type { AuthConsoleAccess } from "../types";
import { AdminAccessList } from "./admin-user-console";
import { AuthFilterLinks } from "./filter-links";
import { nestedHeadingLevel } from "./heading";
import { AuthTimestamp } from "./timestamp";
import type { AdminUsersViewProps } from "./types";

const UserAccess: FC<{ readonly access: readonly AuthConsoleAccess[] }> = ({ access }) =>
  access.length === 0 ? <span class='text-sm text-muted-foreground'>{AUTH_COPY.admin.users.noAccess}</span> : <AdminAccessList access={access} />;

const UserFilters: FC<{ readonly paths: AdminUsersViewProps["paths"]; readonly current: AdminUserFilter | "everyone" | null }> = ({
  paths,
  current,
}) => {
  const copy = AUTH_COPY.admin.users;
  const links = [
    { key: "everyone", label: copy.everyone, href: paths.users.list() },
    ...ADMIN_USER_FILTERS.map((key) => ({ key, label: copy.filter[key], href: paths.users.list({}, { searchParams: { filter: key } }) })),
  ];
  return <AuthFilterLinks label={copy.filters} links={links} current={current} dataRef='admin-user-filter' />;
};

/** The administrative user listing, with its search form and its forward cursor, and under the admin console its filters and each account's apps. @public */
export const AdminUsersView: FC<AdminUsersViewProps> = ({ users, query, nextCursor, console: held, paths, icon: AppIcon, class: cls, level }) => {
  const Heading = `h${level ?? 1}` as "h1";
  const copy = AUTH_COPY.admin.users;
  const searched = query !== "";
  const listPath = paths.users.list();
  const filter = held?.filter ?? null;
  const narrowed = { ...(query === "" ? {} : { q: query }), ...(filter === null ? {} : { filter }) };
  const nextPath = nextCursor === null ? null : paths.users.list({}, { searchParams: { ...narrowed, after: nextCursor } });
  const emptyTitle = filter === null ? copy.emptyTitle(searched) : copy.filteredTitle;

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
      {held === undefined ? null : <UserFilters paths={paths} current={searched ? null : (filter ?? "everyone")} />}
      {users.length === 0 ? (
        <EmptyState>
          <EmptyState.Title level={nestedHeadingLevel(level ?? 1)}>{emptyTitle}</EmptyState.Title>
          {filter === null ? <EmptyState.Description>{copy.emptyDescription(searched)}</EmptyState.Description> : null}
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
              {held === undefined ? null : <Table.Head>{copy.access}</Table.Head>}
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
                {held === undefined ? null : (
                  <Table.Cell>
                    <UserAccess access={held.access.get(user.id) ?? []} />
                  </Table.Cell>
                )}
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
