/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC, JSXNode } from "../../../render/jsx/types";
import { Button } from "../../../ui/core/button";
import { EmptyState } from "../../../ui/core/empty-state";
import { Form } from "../../../ui/core/form";
import { Link } from "../../../ui/core/link";
import { Pagination } from "../../../ui/core/pagination";
import { Stat } from "../../../ui/core/stat";
import { Table } from "../../../ui/core/table";
import type { AdminUserFilter } from "../../types";
import { AUTH_COPY, EVENT_LABEL, FACTOR_LABEL } from "../../web/content";
import { AuthFilterLinks } from "../../web/views/filter-links";
import { AuthMoment, AuthTimestamp } from "../../web/views/timestamp";
import { CLIENT_EVENT_LABELS, formatLiveSessionCount } from "./client-views";
import type {
  AuthIssuerActivityAccount,
  AuthIssuerActivityAction,
  AuthIssuerActivityEntry,
  AuthIssuerActivityLog,
  AuthIssuerActivityViewProps,
  AuthIssuerOverviewViewProps,
  AuthIssuerSessionRow,
  AuthIssuerSessionsViewProps,
} from "./types";

const ACTION_LABELS: Readonly<Record<AuthIssuerActivityAction, string>> = {
  ...EVENT_LABEL,
  ...CLIENT_EVENT_LABELS,
  "account-deleted": "Account deleted",
};

const LOGS: readonly { readonly log: AuthIssuerActivityLog; readonly label: string; readonly description: string }[] = [
  { log: "accounts", label: "Accounts", description: "Sign-ins and changes to accounts that still exist, newest first." },
  { log: "apps", label: "Apps", description: "Changes to apps and to who may use them, newest first." },
  { log: "deletions", label: "Deletions", description: "Accounts that were deleted, newest first. Their addresses are not kept." },
];

type EntryPaths = Pick<AuthIssuerActivityViewProps, "paths" | "routes">;

const ActivityAccount: FC<{ readonly account: AuthIssuerActivityAccount; readonly gone: string; readonly paths: EntryPaths["paths"] }> = ({
  account,
  gone,
  paths,
}) =>
  account.email === null ? (
    <span class='flex flex-col'>
      <span>{gone}</span>
      <span class='font-mono text-muted-foreground'>{account.id}</span>
    </span>
  ) : (
    <Link href={paths.users.edit({ id: account.id })} decoration='hover'>
      {account.email}
    </Link>
  );

const ActivityTable: FC<EntryPaths & { readonly entries: readonly AuthIssuerActivityEntry[]; readonly apps: boolean }> = ({
  entries,
  apps,
  paths,
  routes,
}) => (
  <Table label='Activity' size='sm' class='text-sm'>
    <Table.Header>
      <Table.Row>
        <Table.Head scope='col'>Event</Table.Head>
        {apps ? <Table.Head scope='col'>App</Table.Head> : null}
        <Table.Head scope='col'>Account</Table.Head>
        <Table.Head scope='col'>Administrator</Table.Head>
        <Table.Head scope='col'>When</Table.Head>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {entries.map(({ id, at, action, factorKind, app, account, admin }) => (
        <Table.Row key={id} data-ref='issuer-activity-row'>
          <Table.Cell data-ref='issuer-activity-action'>
            {ACTION_LABELS[action]}
            {factorKind === null ? null : <span class='text-muted-foreground'> · {FACTOR_LABEL[factorKind]}</span>}
          </Table.Cell>
          {apps ? (
            <Table.Cell data-ref='issuer-activity-app'>
              {app === null ? (
                "None"
              ) : (
                <Link href={routes.clients.show.href({ id: app.id })} decoration='hover'>
                  {app.name}
                </Link>
              )}
            </Table.Cell>
          ) : null}
          <Table.Cell data-ref='issuer-activity-account'>
            {account === null ? "None" : <ActivityAccount account={account} gone='Removed account' paths={paths} />}
          </Table.Cell>
          <Table.Cell data-ref='issuer-activity-admin'>
            {admin === null ? "None" : <ActivityAccount account={admin} gone='Removed administrator' paths={paths} />}
          </Table.Cell>
          <Table.Cell>
            <AuthMoment at={at} data-ref='issuer-activity-at' />
          </Table.Cell>
        </Table.Row>
      ))}
    </Table.Body>
  </Table>
);

interface CountProps {
  readonly name: string;
  readonly label: string;
  readonly value: number | string;
  readonly href: string;
  readonly link: string;
}

const Count: FC<CountProps> = ({ name, label, value, href, link }) => (
  <Stat>
    <Stat.Label>{label}</Stat.Label>
    <Stat.Value data-ref={`issuer-count-${name}`}>{value}</Stat.Value>
    <Stat.Actions>
      <Link href={href} class='text-sm' data-ref={`issuer-count-${name}-link`}>
        {link}
      </Link>
    </Stat.Actions>
  </Stat>
);

interface AttentionItem {
  readonly key: string;
  readonly text: string;
  readonly href: string;
  readonly link: string;
}

function filteredUsers(
  { filtersUsers, paths }: Pick<AuthIssuerOverviewViewProps, "filtersUsers" | "paths">,
  filter: AdminUserFilter,
  link: string,
) {
  return filtersUsers ? { href: paths.users.list({}, { searchParams: { filter } }), link } : { href: paths.users.list(), link: "See users" };
}

function listAttention(props: Pick<AuthIssuerOverviewViewProps, "overview" | "filtersUsers" | "paths" | "routes">): readonly AttentionItem[] {
  const { overview, paths, routes } = props;
  const { lockedUsers, admins, flaggedApps } = overview;
  const items: AttentionItem[] = [];
  if (lockedUsers > 0) {
    const text =
      lockedUsers === 1 ? "1 account is locked after too many wrong codes." : `${lockedUsers} accounts are locked after too many wrong codes.`;
    items.push({ key: "locked", text, ...filteredUsers(props, "locked", "Locked accounts") });
  }
  if (admins <= 1) {
    const text = "Only one administrator can sign in. If they lose access, no one can manage this service.";
    items.push({ key: "admins", text, href: paths.users.list(), link: "Choose another administrator" });
  }
  for (const { id, name, previousSecretLive, disabled } of flaggedApps) {
    const app = { href: routes.clients.show.href({ id }), link: `Manage ${name}` };
    if (previousSecretLive) items.push({ key: `secret-${id}`, text: `The previous secret of ${name} still works. Retire it once unused.`, ...app });
    if (disabled) items.push({ key: `disabled-${id}`, text: `${name} is disabled, so no one can sign in to it.`, ...app });
  }
  return items;
}

const Section: FC<{ readonly id: string; readonly heading: string; readonly children?: JSXNode }> = ({ id, heading, children }) => (
  <section aria-labelledby={id} class='flex flex-col gap-4'>
    <h2 id={id} class='text-base font-semibold text-foreground'>
      {heading}
    </h2>
    {children}
  </section>
);

/** The deployment's counts, what needs an administrator, and the latest changes administrators made, each linking to its page. @internal */
export const AuthIssuerOverviewView: FC<AuthIssuerOverviewViewProps> = ({ overview, latest, filtersUsers, paths, routes }) => {
  const attention = listAttention({ overview, filtersUsers, paths, routes });
  return (
    <div class='mx-auto flex w-full max-w-4xl flex-col gap-10'>
      <h1 class='text-xl font-semibold text-foreground'>Overview</h1>
      <div class='grid grid-cols-2 gap-4 md:grid-cols-5'>
        <Count name='users' label='Users' value={overview.users} href={paths.users.list()} link='See users' />
        <Count
          name='admins'
          label='Administrators'
          value={overview.admins}
          {...filteredUsers({ filtersUsers, paths }, "admins", "See administrators")}
        />
        <Count name='apps' label='Apps' value={overview.apps} href={routes.clients.list.href()} link='See apps' />
        <Count
          name='sessions'
          label='Live sessions'
          value={formatLiveSessionCount(overview.liveSessions)}
          href={routes.sessions.href()}
          link='See sessions'
        />
        <Count
          name='invitations'
          label='Pending invitations'
          value={overview.pendingInvitations}
          href={routes.clients.list.href()}
          link='Choose an app'
        />
      </div>
      <Section id='issuer-attention' heading='Needs attention'>
        {attention.length === 0 ? (
          <EmptyState data-ref='issuer-attention-none'>
            <EmptyState.Title>Nothing needs attention</EmptyState.Title>
            <EmptyState.Description>Locked accounts, disabled apps and secrets left to retire appear here.</EmptyState.Description>
          </EmptyState>
        ) : (
          <ul class='flex flex-col gap-3 text-sm'>
            {attention.map(({ key, text, href, link }) => (
              <li key={key} data-ref='issuer-attention' class='flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1'>
                <span>{text}</span>
                <Link href={href}>{link}</Link>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section id='issuer-latest' heading='Latest administrator actions'>
        {latest.length === 0 ? (
          <EmptyState data-ref='issuer-latest-none'>
            <EmptyState.Title>No administrator actions on record</EmptyState.Title>
            <EmptyState.Description>Changes administrators make to accounts and apps appear here until their records lapse.</EmptyState.Description>
          </EmptyState>
        ) : (
          <ActivityTable entries={latest} apps paths={paths} routes={routes} />
        )}
        <Link href={routes.activity.href({}, { searchParams: { by: "admin" } })} class='self-start text-sm' data-ref='issuer-activity-all'>
          See all activity
        </Link>
      </Section>
    </div>
  );
};

type SessionRowProps = Pick<AuthIssuerSessionsViewProps, "ownSessionsPath" | "csrfHeader" | "csrfField" | "paths"> & {
  readonly row: AuthIssuerSessionRow;
};

const SessionRow: FC<SessionRowProps> = ({ row: { session, apps, revoke }, ownSessionsPath, csrfHeader, csrfField, paths }) => (
  <Table.Row data-ref='issuer-session-row'>
    <Table.Cell>
      <Link href={paths.users.edit({ id: session.userId })} decoration='hover' data-ref='issuer-session-user'>
        {session.email}
      </Link>
    </Table.Cell>
    <Table.Cell data-ref='issuer-session-device'>{session.device ?? AUTH_COPY.sessions.unknownDevice}</Table.Cell>
    <Table.Cell>
      <AuthTimestamp at={session.lastSeenAt} />
    </Table.Cell>
    <Table.Cell data-ref='issuer-session-apps'>{apps.length === 0 ? "None" : apps.join(", ")}</Table.Cell>
    <Table.Cell class='text-end'>
      {revoke === null ? (
        <Link href={ownSessionsPath} data-ref='issuer-session-own'>
          Your own sessions
        </Link>
      ) : (
        <Form action={revoke.path} csrfToken={revoke.csrfToken} csrfHeader={csrfHeader} csrfField={csrfField}>
          <input type='hidden' name='session' value={session.id} />
          <Button type='submit' tone='neutral' appearance='ghost' size='sm' data-ref='issuer-session-revoke'>
            End session
          </Button>
        </Form>
      )}
    </Table.Cell>
  </Table.Row>
);

/** Every live browser session, newest sign-in first, with the apps under each and the form ending it. @internal */
export const AuthIssuerSessionsView: FC<AuthIssuerSessionsViewProps> = ({ rows, apps, app, nextCursor, routes, icon: AppIcon, ...shared }) => {
  const pathOf = (searchParams: Record<string, string>) => routes.sessions.href({}, { searchParams });
  const narrowed: Record<string, string> = app === null ? {} : { app: app.id };
  const links = [
    { key: "every", label: "All apps", href: routes.sessions.href() },
    ...apps.map((each) => ({ key: each.id, label: each.name, href: pathOf({ app: each.id }) })),
  ];
  return (
    <div class='mx-auto flex w-full max-w-4xl flex-col gap-6'>
      <div class='flex flex-col gap-1'>
        <h1 class='text-xl font-semibold text-foreground'>Sessions</h1>
        <p class='max-w-prose text-sm text-pretty text-muted-foreground'>
          Each row is one signed-in browser. Ending it signs that browser out of this service and of every app, whichever app you filter by.
        </p>
      </div>
      {apps.length === 0 ? null : (
        <AuthFilterLinks label='Signed in to' links={links} current={app?.id ?? "every"} dataRef='issuer-session-filter' />
      )}
      {rows.length === 0 ? (
        <EmptyState>
          <EmptyState.Title level={2}>{app === null ? "No live sessions" : `No one is signed in to ${app.name}`}</EmptyState.Title>
          <EmptyState.Description>A session appears here while its browser is signed in.</EmptyState.Description>
        </EmptyState>
      ) : (
        <Table label='Live sessions' size='sm' class='text-sm'>
          <Table.Header>
            <Table.Row>
              <Table.Head scope='col'>User</Table.Head>
              <Table.Head scope='col'>Device</Table.Head>
              <Table.Head scope='col'>Last active</Table.Head>
              <Table.Head scope='col'>Apps</Table.Head>
              <Table.Head scope='col'>
                <span class='sr-only'>Action</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((row) => (
              <SessionRow key={row.session.id} row={row} {...shared} />
            ))}
          </Table.Body>
        </Table>
      )}
      {nextCursor === null ? null : (
        <Pagination label='Session pages' class='self-end'>
          <Pagination.Next icon={AppIcon} label='Older sessions' href={pathOf({ ...narrowed, after: nextCursor })} data-ref='issuer-session-next' />
        </Pagination>
      )}
    </div>
  );
};

/** One log of activity across the deployment, with links to the others and to administrators' actions alone. @internal */
export const AuthIssuerActivityView: FC<AuthIssuerActivityViewProps> = ({ log, byAdmin, entries, nextCursor, paths, routes, icon: AppIcon }) => {
  const pathOf = (shown: AuthIssuerActivityLog, admin: boolean, after?: string) =>
    routes.activity.href({}, { searchParams: { log: shown, ...(admin ? { by: "admin" } : {}), ...(after === undefined ? {} : { after }) } });
  return (
    <div class='mx-auto flex w-full max-w-4xl flex-col gap-6'>
      <div class='flex flex-col gap-1'>
        <h1 class='text-xl font-semibold text-foreground'>Activity</h1>
        <p class='text-sm text-muted-foreground'>{LOGS.find((each) => each.log === log)?.description}</p>
      </div>
      <AuthFilterLinks
        label='Log'
        links={LOGS.map((each) => ({ key: each.log, label: each.label, href: pathOf(each.log, byAdmin) }))}
        current={log}
        dataRef='issuer-activity-log'
      />
      <AuthFilterLinks
        label='Made by'
        links={[
          { key: "anyone", label: "Anyone", href: pathOf(log, false) },
          { key: "admin", label: "Administrators only", href: pathOf(log, true) },
        ]}
        current={byAdmin ? "admin" : "anyone"}
        dataRef='issuer-activity-by'
      />
      {entries.length === 0 ? (
        <EmptyState>
          <EmptyState.Title level={2}>Nothing recorded</EmptyState.Title>
          <EmptyState.Description>
            {byAdmin
              ? "No administrator has done anything of this kind, or its record has lapsed."
              : "Nothing of this kind has happened yet, or its record has lapsed."}
          </EmptyState.Description>
        </EmptyState>
      ) : (
        <ActivityTable entries={entries} apps={log === "apps"} paths={paths} routes={routes} />
      )}
      {nextCursor === null ? null : (
        <Pagination label='Activity pages' class='self-end'>
          <Pagination.Next icon={AppIcon} label='Older activity' href={pathOf(log, byAdmin, nextCursor)} data-ref='issuer-activity-next' />
        </Pagination>
      )}
    </div>
  );
};
