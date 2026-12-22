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
import { ClientStatusBadge, FormRefusal, RefusalAlert } from "./client-views";
import type { AuthIssuerAdminIcon, AuthIssuerFieldError, AuthIssuerMembersViewProps, AuthIssuerUserGrantsViewProps } from "./types";

const MEMBER_EMAIL_ID = "field-email";

const MEMBER_FIELDS: readonly string[] = ["email", "role"];

interface MemberFieldProps {
  readonly name: "email" | "role";
  readonly label: string;
  readonly value: string;
  readonly fieldError: AuthIssuerFieldError | null;
  readonly icon: AuthIssuerAdminIcon;
}

const MemberField: FC<MemberFieldProps> = ({ name, label, value, fieldError, icon: AppIcon }) => {
  const error = fieldError?.field === name ? fieldError.message : undefined;
  return (
    <FormField invalid={error !== undefined} class='max-w-sm flex-1'>
      <FormField.Label name={name}>{label}</FormField.Label>
      <Input type={name === "email" ? "email" : "text"} value={value} spellcheck={false} required field={{ name, error }} />
      {error === undefined ? null : (
        <FormField.Error name={name}>
          <AppIcon name='alert' class='me-2 inline-block size-4' />
          {error}
        </FormField.Error>
      )}
    </FormField>
  );
};

/** The accounts holding a grant for one app, each with its role, and the form granting another. @internal */
export const AuthIssuerMembersView: FC<AuthIssuerMembersViewProps> = ({
  client,
  members,
  nextCursor,
  email,
  grantRole,
  fieldError,
  csrfToken,
  csrfHeader,
  csrfField,
  routes,
  icon,
}) => {
  const id = client.id;
  const nextPath = nextCursor === null ? null : routes.clients.members.href({ id }, { searchParams: { after: nextCursor } });
  return (
    <div class='mx-auto flex w-full max-w-4xl flex-col gap-6'>
      <div class='flex items-center justify-between gap-4'>
        <h1 class='text-xl font-semibold text-foreground'>Who has access to {client.name}</h1>
        <ClientStatusBadge client={client} />
      </div>
      <FormRefusal fieldError={fieldError} fields={MEMBER_FIELDS} icon={icon} />
      <Form
        action={routes.clients.addMember.href({ id })}
        csrfToken={csrfToken}
        csrfHeader={csrfHeader}
        csrfField={csrfField}
        class='flex flex-wrap items-start gap-2'
        data-ref='issuer-member-add'>
        <MemberField name='email' label='Email address' value={email} fieldError={fieldError} icon={icon} />
        <MemberField name='role' label='Role' value={grantRole} fieldError={fieldError} icon={icon} />
        <Button type='submit' class='mt-6' data-ref='issuer-member-submit'>
          Grant access
        </Button>
      </Form>
      {members.length === 0 ? (
        <EmptyState>
          <EmptyState.Title level={2}>No one has access yet</EmptyState.Title>
          <EmptyState.Description>Grant someone access by their address, and they can then sign in to {client.name}.</EmptyState.Description>
          <EmptyState.Actions>
            <Button asChild tone='neutral' appearance='outline'>
              <a href={`#${MEMBER_EMAIL_ID}`}>Enter an address</a>
            </Button>
          </EmptyState.Actions>
        </EmptyState>
      ) : (
        <Table label={`Who has access to ${client.name}`}>
          <Table.Header>
            <Table.Row>
              <Table.Head>Email address</Table.Head>
              <Table.Head>Role</Table.Head>
              <Table.Head>
                <span class='sr-only'>Manage</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {members.map(({ grant, email: address }) => (
              <Table.Row key={grant.userId} data-ref='issuer-member-row'>
                <Table.Cell>{address ?? "Deleted account"}</Table.Cell>
                <Table.Cell class='font-mono'>{grant.role}</Table.Cell>
                <Table.Cell>
                  <Link href={routes.grants.show.href({ id: grant.userId })} decoration='hover' data-ref='issuer-member-manage'>
                    Manage access
                  </Link>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      )}
      <div class='flex items-center justify-between gap-4'>
        <Link href={routes.clients.show.href({ id })}>Back to {client.name}</Link>
        {nextPath === null ? null : (
          <Pagination label='Member pages'>
            <Pagination.Next icon={icon} label='Next page' href={nextPath} data-ref='issuer-member-next' />
          </Pagination>
        )}
      </div>
    </div>
  );
};

/** Every registered app against one account: the role it holds there, or none, with the forms that change it. @internal */
export const AuthIssuerUserGrantsView: FC<AuthIssuerUserGrantsViewProps> = ({
  user,
  rows,
  error,
  putToken,
  revokeToken,
  csrfHeader,
  csrfField,
  routes,
  icon: AppIcon,
}) => {
  const putPath = routes.grants.put.href({ id: user.id });
  const revokePath = routes.grants.revoke.href({ id: user.id });
  return (
    <div class='mx-auto flex w-full max-w-4xl flex-col gap-6'>
      <h1 class='text-xl font-semibold text-foreground'>Access for {user.email}</h1>
      {error === null ? null : <RefusalAlert message={error} dataRef='issuer-grant-refusal' icon={AppIcon} />}
      {rows.length === 0 ? (
        <EmptyState>
          <EmptyState.Title level={2}>No apps registered yet</EmptyState.Title>
          <EmptyState.Description>Access is granted per app, so register one first.</EmptyState.Description>
          <EmptyState.Actions>
            <Button asChild>
              <a href={routes.clients.new.href()}>Register an app</a>
            </Button>
          </EmptyState.Actions>
        </EmptyState>
      ) : (
        <Table label={`Access for ${user.email}`}>
          <Table.Header>
            <Table.Row>
              <Table.Head>App</Table.Head>
              <Table.Head>Access</Table.Head>
              <Table.Head>Role</Table.Head>
              <Table.Head>
                <span class='sr-only'>Revoke</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map(({ client, grant }) => (
              <Table.Row key={client.id} data-ref='issuer-grant-row'>
                <Table.Cell>{client.name}</Table.Cell>
                <Table.Cell>
                  <Badge tone={grant === null ? "neutral" : "success"} data-ref='issuer-grant-state'>
                    {grant === null ? "No access" : "Has access"}
                  </Badge>
                </Table.Cell>
                <Table.Cell>
                  <Form action={putPath} csrfToken={putToken} csrfHeader={csrfHeader} csrfField={csrfField} class='flex items-center gap-2'>
                    <input type='hidden' name='client_id' value={client.id} />
                    <FormField class='w-40'>
                      <FormField.Label name='role' scope={client.slug} class='sr-only'>
                        Role in {client.name}
                      </FormField.Label>
                      <Input type='text' value={grant?.role ?? "member"} spellcheck={false} required field={{ name: "role", scope: client.slug }} />
                    </FormField>
                    <Button type='submit' tone='neutral' appearance='outline' data-ref='issuer-grant-submit'>
                      {grant === null ? "Grant access" : "Change role"}
                    </Button>
                  </Form>
                </Table.Cell>
                <Table.Cell>
                  {grant === null ? null : (
                    <Form action={revokePath} csrfToken={revokeToken} csrfHeader={csrfHeader} csrfField={csrfField}>
                      <input type='hidden' name='client_id' value={client.id} />
                      <Button type='submit' tone='destructive' appearance='outline' data-ref='issuer-grant-revoke'>
                        Revoke
                      </Button>
                    </Form>
                  )}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      )}
    </div>
  );
};
