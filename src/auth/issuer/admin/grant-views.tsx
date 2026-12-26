/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Badge } from "../../../ui/core/badge";
import { Button } from "../../../ui/core/button";
import { EmptyState } from "../../../ui/core/empty-state";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Input } from "../../../ui/core/input";
import { Link } from "../../../ui/core/link";
import { Pagination } from "../../../ui/core/pagination";
import { Table } from "../../../ui/core/table";
import { AuthTimestamp } from "../../web/views/timestamp";
import { AUTH_CLIENT_INVITATION_TTL_MS } from "../stores/invitations";
import { ClientStatusBadge, FormRefusal, RefusalAlert, RoleControl } from "./client-views";
import type {
  AuthIssuerAdminIcon,
  AuthIssuerFieldError,
  AuthIssuerMembersViewProps,
  AuthIssuerPendingInvitation,
  AuthIssuerUserGrantsViewProps,
} from "./types";

const MEMBER_EMAIL_ID = "field-email";

const INVITATION_DAYS = AUTH_CLIENT_INVITATION_TTL_MS / (24 * 60 * 60 * 1000);

const NO_ROLE = "Choose a role";

const MEMBER_FIELDS: readonly string[] = ["email", "role"];

interface MemberFieldProps {
  readonly name: "email" | "role";
  readonly label: string;
  readonly value: string;
  readonly roles?: readonly string[] | undefined;
  readonly fieldError: AuthIssuerFieldError | null;
  readonly icon: AuthIssuerAdminIcon;
  readonly class: string;
}

const MemberField: FC<MemberFieldProps> = ({ name, label, value, roles = [], fieldError, icon: AppIcon, class: cls }) => {
  const error = fieldError?.field === name ? fieldError.message : undefined;
  return (
    <FormField invalid={error !== undefined} class={cls}>
      <FormField.Label name={name}>{label}</FormField.Label>
      {name === "email" ? (
        <Input type='email' value={value} spellcheck={false} required field={{ name, error }} />
      ) : (
        <RoleControl value={value} roles={roles} none={NO_ROLE} field={{ name, error }} icon={AppIcon} />
      )}
      {error === undefined ? null : (
        <FormField.Error name={name}>
          <AppIcon name='alert' class='me-2 inline-block size-4' />
          {error}
        </FormField.Error>
      )}
    </FormField>
  );
};

function describeInviter({ invitation, adminEmail }: AuthIssuerPendingInvitation): string {
  if (adminEmail !== null) return adminEmail;
  return invitation.adminId === null ? "the system" : "a removed administrator";
}

const InvitedAlert: FC<{ readonly invitedTo: string }> = ({ invitedTo }) => (
  <Alert tone='info' data-ref='issuer-invited'>
    <Alert.Title>Invited to {invitedTo}</Alert.Title>
    <Alert.Description>
      That account has not verified its email address yet. It gets access when the person signs in to {invitedTo} with that address. A new
      invitation lasts {INVITATION_DAYS} days, and one already pending in the same role keeps its end date.
    </Alert.Description>
  </Alert>
);

type PendingInvitationsProps = Pick<
  AuthIssuerMembersViewProps,
  "client" | "invitations" | "invitationsCursor" | "cancelToken" | "csrfHeader" | "csrfField" | "routes" | "icon"
>;

const PendingInvitations: FC<PendingInvitationsProps> = ({
  client: { id, name },
  invitations,
  invitationsCursor,
  cancelToken,
  csrfHeader,
  csrfField,
  routes,
  icon,
}) => (
  <section aria-labelledby='issuer-invitations' class='flex flex-col gap-4' data-ref='issuer-invitations'>
    <h2 id='issuer-invitations' class='text-base font-semibold text-foreground'>
      Pending invitations
    </h2>
    <Table label={`Pending invitations to ${name}`}>
      <Table.Header>
        <Table.Row>
          <Table.Head>Email address</Table.Head>
          <Table.Head>Role</Table.Head>
          <Table.Head>Invited by</Table.Head>
          <Table.Head>Expires</Table.Head>
          <Table.Head>
            <span class='sr-only'>Cancel</span>
          </Table.Head>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {invitations.map((pending) => (
          <Table.Row key={pending.invitation.id} data-ref='issuer-invitation-row'>
            <Table.Cell>{pending.invitation.email}</Table.Cell>
            <Table.Cell class='font-mono'>{pending.invitation.role}</Table.Cell>
            <Table.Cell>{describeInviter(pending)}</Table.Cell>
            <Table.Cell>
              <AuthTimestamp at={pending.invitation.expiresAt} />
            </Table.Cell>
            <Table.Cell>
              <Form action={routes.clients.cancelInvitation.href({ id })} csrfToken={cancelToken} csrfHeader={csrfHeader} csrfField={csrfField}>
                <input type='hidden' name='invitation_id' value={pending.invitation.id} />
                <Button
                  type='submit'
                  tone='destructive'
                  appearance='outline'
                  aria-label={`Cancel the invitation to ${pending.invitation.email}`}
                  data-ref='issuer-invitation-cancel'>
                  Cancel
                </Button>
              </Form>
            </Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table>
    {invitationsCursor === null ? null : (
      <Pagination label='Invitation pages' class='self-end'>
        <Pagination.Next
          icon={icon}
          label='Older invitations'
          href={routes.clients.members.href({ id }, { searchParams: { invited: invitationsCursor } })}
          data-ref='issuer-invitation-next'
        />
      </Pagination>
    )}
  </section>
);

/** The accounts holding a grant for one app, each with its role, the invitations still pending, and the form granting access to an account or inviting an address without one. @internal */
export const AuthIssuerMembersView: FC<AuthIssuerMembersViewProps> = ({
  client,
  members,
  nextCursor,
  invitations,
  invitationsCursor,
  email,
  grantRole,
  fieldError,
  invitedTo,
  csrfToken,
  cancelToken,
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
      {invitedTo === null ? null : <InvitedAlert invitedTo={invitedTo} />}
      <FormRefusal fieldError={fieldError} fields={MEMBER_FIELDS} icon={icon} />
      <Form
        action={routes.clients.addMember.href({ id })}
        csrfToken={csrfToken}
        csrfHeader={csrfHeader}
        csrfField={csrfField}
        class='flex flex-col gap-3'
        data-ref='issuer-member-add'>
        <div class='flex flex-col gap-6 sm:flex-row sm:items-start sm:gap-2'>
          <MemberField name='email' label='Email address' value={email} fieldError={fieldError} icon={icon} class='sm:flex-1' />
          <MemberField name='role' label='Role' value={grantRole} roles={client.roles} fieldError={fieldError} icon={icon} class='sm:w-48' />
          <div class='flex flex-col items-start gap-3'>
            <FormField.Title aria-hidden='true' class='hidden sm:flex'>
              &nbsp;
            </FormField.Title>
            <Button type='submit' data-ref='issuer-member-submit'>
              Grant access
            </Button>
          </div>
        </div>
        <p class='max-w-prose text-sm text-pretty text-muted-foreground' data-ref='issuer-member-note'>
          A verified address gets access now. An address with no account, or not verified yet, is invited for {INVITATION_DAYS} days: the person
          gets access when they first sign in to {client.name} with that address. No email is sent, so tell them yourself.
        </p>
      </Form>
      {members.length === 0 ? (
        <EmptyState>
          <EmptyState.Title level={2}>No one has access yet</EmptyState.Title>
          <EmptyState.Description>Enter their address above to give them access to {client.name}.</EmptyState.Description>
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
      {invitations.length === 0 ? null : (
        <PendingInvitations
          client={client}
          invitations={invitations}
          invitationsCursor={invitationsCursor}
          cancelToken={cancelToken}
          csrfHeader={csrfHeader}
          csrfField={csrfField}
          routes={routes}
          icon={icon}
        />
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
  invitedTo,
  putToken,
  revokeToken,
  csrfHeader,
  csrfField,
  paths,
  routes,
  icon: AppIcon,
}) => {
  const putPath = routes.grants.put.href({ id: user.id });
  const revokePath = routes.grants.revoke.href({ id: user.id });
  return (
    <div class='mx-auto flex w-full max-w-4xl flex-col gap-6'>
      <h1 class='text-xl font-semibold text-foreground'>Access for {user.email}</h1>
      {invitedTo === null ? null : <InvitedAlert invitedTo={invitedTo} />}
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
                      <RoleControl
                        value={grant?.role ?? "member"}
                        roles={client.roles}
                        none={NO_ROLE}
                        field={{ name: "role", scope: client.slug }}
                        icon={AppIcon}
                      />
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
      <Link href={paths.users.edit({ id: user.id })} class='self-start'>
        Back to {user.email}
      </Link>
    </div>
  );
};
