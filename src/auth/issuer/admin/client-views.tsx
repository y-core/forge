/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC, JSXNode } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Badge } from "../../../ui/core/badge";
import { Button } from "../../../ui/core/button";
import { Card } from "../../../ui/core/card";
import { EmptyState } from "../../../ui/core/empty-state";
import { FormField } from "../../../ui/core/field-layout";
import { Form } from "../../../ui/core/form";
import { Input } from "../../../ui/core/input";
import { Link } from "../../../ui/core/link";
import { Pagination } from "../../../ui/core/pagination";
import { Separator } from "../../../ui/core/separator";
import { Table } from "../../../ui/core/table";
import { Textarea } from "../../../ui/core/textarea";
import type { AuthClient } from "../types";
import type {
  AuthIssuerAdminIcon,
  AuthIssuerClientNewViewProps,
  AuthIssuerClientSecretViewProps,
  AuthIssuerClientsViewProps,
  AuthIssuerClientViewProps,
  AuthIssuerFieldError,
} from "./types";

const CODE_BLOCK = "rounded-field border-field border-border px-3 py-2 font-mono text-sm text-foreground select-all break-all";

const RETIRE_REASON_ID = "issuer-retire-reason";

const RETIRE_REASON = "Only the current secret works, so there is nothing to retire.";

const ROTATE_REASON_ID = "issuer-rotate-reason";

const ROTATE_REASON = "A new secret now would stop the previous one working. Retire it first, once every deployment holds the current one.";

/** The status badge, named in words so the state never rests on its color. @internal */
export const ClientStatusBadge: FC<{ readonly client: AuthClient }> = ({ client }) => (
  <Badge tone={client.disabledAt === null ? "success" : "warning"} data-ref='issuer-client-status'>
    {client.disabledAt === null ? "Enabled" : "Disabled"}
  </Badge>
);

interface ClientFieldProps {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly fieldError: AuthIssuerFieldError | null;
  readonly icon: AuthIssuerAdminIcon;
  readonly control: (error: string | undefined) => JSXNode;
}

const ClientField: FC<ClientFieldProps> = ({ name, label, description, fieldError, icon: AppIcon, control }) => {
  const error = fieldError?.field === name ? fieldError.message : undefined;
  return (
    <FormField invalid={error !== undefined}>
      <FormField.Label name={name}>{label}</FormField.Label>
      {control(error)}
      <FormField.Description name={name}>{description}</FormField.Description>
      {error === undefined ? null : (
        <FormField.Error name={name}>
          <AppIcon name='alert' class='me-2 inline-block size-4' />
          {error}
        </FormField.Error>
      )}
    </FormField>
  );
};

interface UriFieldsProps {
  readonly redirectUris: string;
  readonly postLogoutUris: string;
  readonly fieldError: AuthIssuerFieldError | null;
  readonly icon: AuthIssuerAdminIcon;
}

const UriFields: FC<UriFieldsProps> = ({ redirectUris, postLogoutUris, fieldError, icon }) => (
  <>
    <ClientField
      name='redirect_uris'
      label='Sign-in return addresses'
      description='Where the app receives a sign-in, one https address per line. Each is matched character for character.'
      fieldError={fieldError}
      icon={icon}
      control={(error) => <Textarea value={redirectUris} spellcheck={false} required field={{ name: "redirect_uris", error, description: true }} />}
    />
    <ClientField
      name='post_logout_uris'
      label='Sign-out return addresses'
      description='Where the app may send someone after signing out, one https address per line. Leave it empty for none.'
      fieldError={fieldError}
      icon={icon}
      control={(error) => <Textarea value={postLogoutUris} spellcheck={false} field={{ name: "post_logout_uris", error, description: true }} />}
    />
  </>
);

/** The registered apps, by slug, with each one's status and the way to register another. @internal */
export const AuthIssuerClientsView: FC<AuthIssuerClientsViewProps> = ({ clients, nextCursor, routes, icon: AppIcon }) => {
  const newPath = routes.clients.new.href();
  const nextPath = nextCursor === null ? null : routes.clients.list.href({}, { searchParams: { after: nextCursor } });
  return (
    <div class='mx-auto flex w-full max-w-4xl flex-col gap-6'>
      <div class='flex items-center justify-between gap-4'>
        <h1 class='text-xl font-semibold text-foreground'>Apps</h1>
        {clients.length === 0 ? null : (
          <Button asChild>
            <a href={newPath} data-ref='issuer-client-new'>
              Register an app
            </a>
          </Button>
        )}
      </div>
      {clients.length === 0 ? (
        <EmptyState>
          <EmptyState.Title level={2}>No apps registered yet</EmptyState.Title>
          <EmptyState.Description>An app appears here once it is registered, and can then send people here to sign in.</EmptyState.Description>
          <EmptyState.Actions>
            <Button asChild>
              <a href={newPath} data-ref='issuer-client-new'>
                Register an app
              </a>
            </Button>
          </EmptyState.Actions>
        </EmptyState>
      ) : (
        <Table label='Apps'>
          <Table.Header>
            <Table.Row>
              <Table.Head>Name</Table.Head>
              <Table.Head>Slug</Table.Head>
              <Table.Head>Status</Table.Head>
              <Table.Head>
                <span class='sr-only'>Manage</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {clients.map((client) => (
              <Table.Row key={client.id} data-ref='issuer-client-row'>
                <Table.Cell>{client.name}</Table.Cell>
                <Table.Cell class='font-mono'>{client.slug}</Table.Cell>
                <Table.Cell>
                  <ClientStatusBadge client={client} />
                </Table.Cell>
                <Table.Cell>
                  <Link href={routes.clients.show.href({ id: client.id })} decoration='hover' data-ref='issuer-client-manage'>
                    Manage
                  </Link>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      )}
      {nextPath === null ? null : (
        <Pagination label='App pages' class='self-end'>
          <Pagination.Next icon={AppIcon} label='Next page' href={nextPath} data-ref='issuer-client-next' />
        </Pagination>
      )}
    </div>
  );
};

/** The registration form: name, slug and the address lists. @internal */
export const AuthIssuerClientNewView: FC<AuthIssuerClientNewViewProps> = ({ values, fieldError, csrfToken, csrfHeader, routes, icon }) => (
  <Card class='mx-auto w-full max-w-2xl'>
    <Card.Header>
      <Card.Title>
        <h1 class='text-xl'>Register an app</h1>
      </Card.Title>
      <Card.Description>
        The app gets an id and a secret to call this service with. The secret is shown once, right after this form.
      </Card.Description>
    </Card.Header>
    <Card.Content>
      <Form action={routes.clients.create.href()} csrfToken={csrfToken} csrfHeader={csrfHeader} class='flex flex-col gap-6'>
        <ClientField
          name='name'
          label='Name'
          description='What people see when this service asks them to sign in to the app.'
          fieldError={fieldError}
          icon={icon}
          control={(error) => <Input type='text' value={values.name} required field={{ name: "name", error, description: true }} />}
        />
        <ClientField
          name='slug'
          label='Slug'
          description='Lowercase letters, digits and dashes. It names the app in addresses and logs, and cannot change.'
          fieldError={fieldError}
          icon={icon}
          control={(error) => (
            <Input type='text' value={values.slug} spellcheck={false} required field={{ name: "slug", error, description: true }} />
          )}
        />
        <UriFields redirectUris={values.redirectUris} postLogoutUris={values.postLogoutUris} fieldError={fieldError} icon={icon} />
        <Button type='submit' class='self-start' data-ref='issuer-client-create'>
          Register the app
        </Button>
      </Form>
    </Card.Content>
    <Card.Footer>
      <Link href={routes.clients.list.href()}>Back to apps</Link>
    </Card.Footer>
  </Card>
);

/** The client id and a fresh secret, shown on this response and never again. @internal */
export const AuthIssuerClientSecretView: FC<AuthIssuerClientSecretViewProps> = ({ client, secret, rotated, routes, icon: AppIcon }) => (
  <Card class='mx-auto w-full max-w-2xl'>
    <Card.Header>
      <Card.Title>
        <h1 class='text-xl'>{rotated ? `A new secret for ${client.name}` : `${client.name} is registered`}</h1>
      </Card.Title>
      <Card.Description>The app calls this service with its client id and this secret.</Card.Description>
    </Card.Header>
    <Card.Content class='flex flex-col gap-6'>
      <Alert tone='warning'>
        <AppIcon name='key' class='size-4' />
        <Alert.Title>Copy the secret now</Alert.Title>
        <Alert.Description>
          {rotated
            ? "It is not shown again. The previous secret keeps working until you retire it, so deploy this one first."
            : "It is not shown again. Store it where the app's deployment reads its secrets."}
        </Alert.Description>
      </Alert>
      <dl class='flex flex-col gap-3'>
        <div class='flex flex-col gap-1'>
          <dt class='text-sm font-medium text-foreground'>Client id</dt>
          <dd class={CODE_BLOCK} data-ref='issuer-client-id'>
            {client.id}
          </dd>
        </div>
        <div class='flex flex-col gap-1'>
          <dt class='text-sm font-medium text-foreground'>Client secret</dt>
          <dd class={CODE_BLOCK} data-ref='issuer-client-secret'>
            {secret}
          </dd>
        </div>
      </dl>
    </Card.Content>
    <Card.Footer>
      <Link href={routes.clients.show.href({ id: client.id })} data-ref='issuer-client-continue'>
        Continue to {client.name}
      </Link>
    </Card.Footer>
  </Card>
);

/** One app's addresses, its secret slots and its status, each its own form. @internal */
export const AuthIssuerClientView: FC<AuthIssuerClientViewProps> = ({ client, uris, fieldError, tokens, csrfHeader, routes, icon }) => {
  const id = client.id;
  const enabled = client.disabledAt === null;
  const retirable = client.previousSecretHash !== null;
  return (
    <Card class='mx-auto w-full max-w-2xl'>
      <Card.Header>
        <Card.Title>
          <h1 class='text-xl'>{client.name}</h1>
        </Card.Title>
        <Card.Description>
          Slug <span class='font-mono'>{client.slug}</span> · Client id <span class='font-mono break-all'>{id}</span>
        </Card.Description>
        <Card.Action>
          <ClientStatusBadge client={client} />
        </Card.Action>
      </Card.Header>
      <Card.Content class='flex flex-col gap-6'>
        <section class='flex flex-col gap-4'>
          <h2 class='text-base font-semibold text-foreground'>Addresses</h2>
          <Form action={routes.clients.uris.href({ id })} csrfToken={tokens.uris} csrfHeader={csrfHeader} class='flex flex-col gap-6'>
            <UriFields redirectUris={uris.redirectUris} postLogoutUris={uris.postLogoutUris} fieldError={fieldError} icon={icon} />
            <Button type='submit' class='self-start' data-ref='issuer-uris-submit'>
              Save the addresses
            </Button>
          </Form>
        </section>
        <Separator />
        <section class='flex flex-col gap-4'>
          <h2 class='text-base font-semibold text-foreground'>Secret</h2>
          <p class='max-w-prose text-sm text-pretty text-muted-foreground' data-ref='issuer-secret-slots'>
            {retirable
              ? "The previous secret still works alongside the current one. Retire it once every deployment holds the current one."
              : "Only the current secret works. A new one leaves the current one working until you retire it."}
          </p>
          <div class='flex flex-wrap items-start gap-3'>
            <Form action={routes.clients.rotate.href({ id })} csrfToken={tokens.rotate} csrfHeader={csrfHeader} class='flex flex-col gap-2'>
              <Button
                type='submit'
                tone='neutral'
                appearance='outline'
                disabled={retirable}
                aria-describedby={retirable ? ROTATE_REASON_ID : undefined}
                data-ref='issuer-rotate-submit'>
                Issue a new secret
              </Button>
              {retirable ? (
                <p id={ROTATE_REASON_ID} class='text-sm text-muted-foreground'>
                  {ROTATE_REASON}
                </p>
              ) : null}
            </Form>
            <Form action={routes.clients.retire.href({ id })} csrfToken={tokens.retire} csrfHeader={csrfHeader} class='flex flex-col gap-2'>
              <Button
                type='submit'
                tone='neutral'
                appearance='outline'
                disabled={!retirable}
                aria-describedby={retirable ? undefined : RETIRE_REASON_ID}
                data-ref='issuer-retire-submit'>
                Retire the previous secret
              </Button>
              {retirable ? null : (
                <p id={RETIRE_REASON_ID} class='text-sm text-muted-foreground'>
                  {RETIRE_REASON}
                </p>
              )}
            </Form>
          </div>
        </section>
        <Separator />
        <section class='flex flex-col gap-4'>
          <h2 class='text-base font-semibold text-foreground'>Status</h2>
          <p class='max-w-prose text-sm text-pretty text-muted-foreground'>
            {enabled
              ? "Disabling the app stops it signing anyone in, and every session it holds stops working at once."
              : "The app signs nobody in while it is disabled. Enabling it lets people with access sign in again."}
          </p>
          <Form action={routes.clients.status.href({ id })} csrfToken={tokens.status} csrfHeader={csrfHeader}>
            <input type='hidden' name='status' value={enabled ? "disabled" : "enabled"} />
            <Button
              type='submit'
              tone={enabled ? "destructive" : "neutral"}
              appearance={enabled ? "solid" : "outline"}
              data-ref='issuer-status-submit'>
              {enabled ? "Disable this app" : "Enable this app"}
            </Button>
          </Form>
        </section>
      </Card.Content>
      <Card.Footer class='flex gap-6'>
        <Link href={routes.clients.members.href({ id })} data-ref='issuer-client-members'>
          Who has access
        </Link>
        <Link href={routes.clients.list.href()}>Back to apps</Link>
      </Card.Footer>
    </Card>
  );
};
