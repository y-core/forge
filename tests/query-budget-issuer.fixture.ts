import { AUTH_SESSION_IDLE_MS, AUTH_SESSION_MAX_MS } from "../src/auth/config";
import { createAuthClientSessionStore } from "../src/auth/issuer/stores/client-sessions";
import { createAuthClientStore } from "../src/auth/issuer/stores/clients";
import { createAuthCodeStore } from "../src/auth/issuer/stores/codes";
import { createAuthIssuerConsoleStore } from "../src/auth/issuer/stores/console";
import { createAuthClientEventStore, purgeAuthClientEvents } from "../src/auth/issuer/stores/events";
import { createAuthClientGrantStore } from "../src/auth/issuer/stores/grants";
import { createAuthClientInvitationStore, purgeAuthClientInvitations } from "../src/auth/issuer/stores/invitations";
import { createAuthUserTombstoneStore } from "../src/auth/issuer/stores/tombstones";
import type {
  AuthClientEventAction,
  AuthClientEventStore,
  AuthClientGrantStore,
  AuthClientInvitationStore,
  AuthClientSessionStore,
  AuthClientStore,
  AuthClientWriteStamp,
  AuthCodeStore,
  AuthIssuerConsoleStore,
  AuthUserTombstoneStore,
} from "../src/auth/issuer/types";
import { DEFAULT_PAGE_LIMIT } from "../src/auth/stores/rows";
import type { Result } from "../src/result/types";
import { createD1Client } from "../src/storage/db/client";
import { convertUuidToBytes } from "../src/storage/db/uuid";
import type { QueryBudget } from "../src/testing/d1/types";
import {
  capPeaks,
  declareStoreOperations,
  expectAnswer,
  expectEveryId,
  expectFound,
  expectOutcome,
  expectPage,
  expectWritten,
} from "./query-budget-operation.fixture";
import type { MethodMeasure, SeededOperation, SeededRun } from "./query-budget-operation.fixture";
import {
  accountGroups,
  actors,
  AUTH_CODE,
  CLIENT_ROLES,
  clientGroups,
  deepCursor,
  mainChildHash,
  mainClient,
  mainClientEventId,
  mainInvitationId,
  newestTombstone,
  unusedHash,
  NOW,
  otherSessionId,
  ownSession,
  range,
} from "./query-budget-seed.fixture";
import type { SeededClient } from "./query-budget-seed.fixture";

const { subject, admin } = actors;

const LIFETIMES = { absoluteLifetimeMs: AUTH_SESSION_MAX_MS, idleTimeoutMs: AUTH_SESSION_IDLE_MS } as const;

const LISTED = { items: { few: 2, many: DEFAULT_PAGE_LIMIT } } as const;

interface StampedMeasure<Store> {
  readonly variant?: string;
  readonly budget?: QueryBudget;
  run(store: Store, at: SeededRun, stamp: AuthClientWriteStamp): Promise<Result<unknown, unknown>>;
}

function byEitherWriter<Store>({ variant, run, ...measure }: StampedMeasure<Store>): readonly [MethodMeasure<Store>, MethodMeasure<Store>] {
  // A write by the system drops the administrator check from its SQL, and is another query to judge.
  return [
    { ...measure, ...(variant === undefined ? {} : { variant }), run: (store, at) => run(store, at, { at: NOW, adminId: admin.id }) },
    {
      ...measure,
      variant: [variant, "by the system"].filter((part) => part !== undefined).join(", "),
      run: (store, at) => run(store, at, { at: NOW, adminId: null }),
    },
  ];
}

// A write that changed nothing can answer like one that did, but it records no event.
const expectRecorded = <T>(answer: Promise<Result<T, unknown>>, at: SeededRun, client: Pick<SeededClient, "id">, action: AuthClientEventAction) =>
  expectWritten(answer, at, {
    text: "SELECT 1 AS recorded FROM auth_client_events WHERE client_id = ? AND action = ? AND at = ?",
    params: [convertUuidToBytes(client.id), action, NOW],
  });

const EVERY_CLIENT_COLUMN = { fields: "`readClient` puts every column of `auth_clients` in the app it answers." } as const;

const EVERY_GRANT_COLUMN = { fields: "`readClientGrant` puts every column of `auth_client_grants` in the grant it answers." } as const;

const EVERY_INVITATION_COLUMN = {
  fields: "`readInvitation` puts every column of `auth_client_invitations` in the invitation it answers.",
} as const;

const EVERY_CLIENT_EVENT_COLUMN = { fields: "`readClientEvent` puts every column of `auth_client_events` in the event it answers." } as const;

const clientSessionOperations = declareStoreOperations<AuthClientSessionStore>(
  "clientSessions",
  (client) => createAuthClientSessionStore(client, LIFETIMES),
  {
    create: [
      {
        run: (sessions) =>
          sessions.create({ parentId: ownSession(subject, 2).id, clientId: mainClient.id, tokenHash: unusedHash(0), signedInAt: NOW }),
      },
    ],
    resolveForClient: [
      { run: (sessions) => expectFound(sessions.resolveForClient(mainChildHash(subject, 0), mainClient.id, NOW)) },
      {
        variant: "due a touch",
        run: (sessions, at) =>
          expectWritten(expectFound(sessions.resolveForClient(mainChildHash(subject, 1), mainClient.id, NOW)), at, {
            text: `SELECT 1 AS touched FROM auth_client_sessions JOIN auth_sessions ON auth_sessions.id = auth_client_sessions.parent_id
                   WHERE auth_client_sessions.token_hash = ? AND auth_client_sessions.last_seen_at = ? AND auth_sessions.last_seen_at = ?`,
            params: [mainChildHash(subject, 1), NOW, NOW],
          }),
      },
    ],
    remove: [{ run: (sessions) => expectOutcome(sessions.remove(mainChildHash(subject, 0), mainClient.id), true) }],
    removeParent: [
      {
        budget: capPeaks({ read: 249, written: 85 }),
        run: (sessions) => expectOutcome(sessions.removeParent(mainChildHash(subject, 0), mainClient.id, NOW), true),
      },
    ],
  },
);

const NEW_CLIENT_ID = "018f0000-0000-7000-8000-00000000abcd";

const clientPageBudget: QueryBudget = {
  allow: {
    ...EVERY_CLIENT_COLUMN,
    "fields:redirect_uris": "`AuthClient` carries the app's redirect addresses, ten at most, and no list leaves them out.",
    "fields:post_logout_uris": "`AuthClient` carries the app's sign-out addresses, ten at most, and no list leaves them out.",
  },
  ...capPeaks({ read: DEFAULT_PAGE_LIMIT, bytes: 27_007 }),
};

const clientOperations = declareStoreOperations<AuthClientStore>("clients", createAuthClientStore, {
  create: [
    ...byEitherWriter<AuthClientStore>({
      run: (clients, at, stamp) =>
        expectRecorded(
          clients.create(
            {
              id: NEW_CLIENT_ID,
              slug: "new-app",
              name: "New app",
              redirectUris: ["https://new.example.test/callback"],
              postLogoutUris: [],
              secretHash: unusedHash(0),
              access: { policy: "invite" },
            },
            stamp,
          ),
          at,
          { id: NEW_CLIENT_ID },
          "client-created",
        ),
    }),
  ],
  findById: [{ budget: { allow: EVERY_CLIENT_COLUMN }, run: (clients) => expectFound(clients.findById(mainClient.id)) }],
  findBySlug: [{ budget: { allow: EVERY_CLIENT_COLUMN }, run: (clients) => expectFound(clients.findBySlug(mainClient.slug)) }],
  list: [
    { budget: clientPageBudget, run: (clients, { counts }) => expectPage(clients.list(), counts.own) },
    {
      variant: "the next page",
      budget: clientPageBudget,
      run: (clients, { counts }) => expectPage(clients.list({ after: clientGroups.granted(0).slug }), counts.own),
    },
  ],
  setUris: [
    ...byEitherWriter<AuthClientStore>({
      run: (clients, at, stamp) =>
        expectRecorded(
          expectOutcome(clients.setUris(mainClient.id, { redirectUris: ["https://moved.example.test/callback"], postLogoutUris: [] }, stamp), true),
          at,
          mainClient,
          "client-updated",
        ),
    }),
  ],
  rotateSecret: [
    ...byEitherWriter<AuthClientStore>({
      run: (clients, _, stamp) => expectOutcome(clients.rotateSecret(mainClient.id, unusedHash(0), stamp), "changed"),
    }),
  ],
  retirePreviousSecret: [
    ...byEitherWriter<AuthClientStore>({
      run: (clients, at, stamp) =>
        expectRecorded(
          expectOutcome(clients.retirePreviousSecret(clientGroups.flagged(1).id, stamp), true),
          at,
          clientGroups.flagged(1),
          "secret-retired",
        ),
    }),
  ],
  setDisabled: [
    ...byEitherWriter<AuthClientStore>({
      variant: "disabling",
      budget: capPeaks({ read: 808, written: 405 }),
      run: (clients, at, stamp) =>
        expectRecorded(expectOutcome(clients.setDisabled(mainClient.id, true, stamp), true), at, mainClient, "client-disabled"),
    }),
    ...byEitherWriter<AuthClientStore>({
      variant: "enabling",
      run: (clients, at, stamp) =>
        expectRecorded(
          expectOutcome(clients.setDisabled(clientGroups.flagged(0).id, false, stamp), true),
          at,
          clientGroups.flagged(0),
          "client-enabled",
        ),
    }),
  ],
  setAccess: [
    ...byEitherWriter<AuthClientStore>({
      variant: "to open",
      run: (clients, at, stamp) =>
        expectRecorded(
          expectOutcome(clients.setAccess(mainClient.id, { policy: "open", defaultRole: CLIENT_ROLES[1] }, stamp), "written"),
          at,
          mainClient,
          "client-access-changed",
        ),
    }),
    ...byEitherWriter<AuthClientStore>({
      variant: "to invited",
      run: (clients, at, stamp) =>
        expectRecorded(
          expectOutcome(clients.setAccess(mainClient.id, { policy: "invite" }, stamp), "written"),
          at,
          mainClient,
          "client-access-changed",
        ),
    }),
  ],
  setRoles: [
    ...byEitherWriter<AuthClientStore>({
      budget: {
        allow: { sort: "A role that grants and invitations both hold is named once, so the roles held in the one app are sorted together." },
        ...capPeaks({ read: 672 }),
      },
      run: (clients, at, stamp) =>
        expectRecorded(
          expectAnswer(clients.setRoles(mainClient.id, [...CLIENT_ROLES, "viewer"], stamp), ({ status }) => status === "written"),
          at,
          mainClient,
          "client-roles-changed",
        ),
    }),
    ...byEitherWriter<AuthClientStore>({
      variant: "to any role",
      run: (clients, at, stamp) =>
        expectRecorded(
          expectAnswer(clients.setRoles(mainClient.id, [], stamp), ({ status }) => status === "written"),
          at,
          mainClient,
          "client-roles-changed",
        ),
    }),
  ],
});

const mainMember = { userId: subject.id, clientId: mainClient.id } as const;

const invitedMember = { userId: subject.id, clientId: clientGroups.inviting(0).id } as const;

const grantPageBudget: QueryBudget = { allow: EVERY_GRANT_COLUMN, ...capPeaks({ read: DEFAULT_PAGE_LIMIT, bytes: 9_513 }) };

const grantOperations = declareStoreOperations<AuthClientGrantStore>("clientGrants", createAuthClientGrantStore, {
  put: [
    ...byEitherWriter<AuthClientGrantStore>({
      variant: "admitting an invited account",
      budget: capPeaks({ read: 326 }),
      run: (grants, at, stamp) =>
        expectRecorded(
          expectRecorded(expectOutcome(grants.put(invitedMember, CLIENT_ROLES[0], stamp), "written"), at, clientGroups.inviting(0), "grant-added"),
          at,
          clientGroups.inviting(0),
          "invitation-canceled",
        ),
    }),
    ...byEitherWriter<AuthClientGrantStore>({
      variant: "changing a role",
      budget: capPeaks({ read: 428 }),
      run: (grants, at, stamp) =>
        expectRecorded(expectOutcome(grants.put(mainMember, CLIENT_ROLES[1], stamp), "written"), at, mainClient, "grant-role-changed"),
    }),
    ...byEitherWriter<AuthClientGrantStore>({
      variant: "inviting an unverified account that holds a grant",
      budget: capPeaks({ read: 587, written: 94 }),
      run: (grants, at, stamp) =>
        expectRecorded(
          expectRecorded(
            expectOutcome(grants.put({ userId: actors.unverified.id, clientId: mainClient.id }, CLIENT_ROLES[0], stamp), "invited"),
            at,
            mainClient,
            "invitation-added",
          ),
          at,
          mainClient,
          "grant-revoked",
        ),
    }),
  ],
  find: [{ budget: { allow: EVERY_GRANT_COLUMN }, run: (grants) => expectFound(grants.find(mainMember)) }],
  grantOpenDefault: [
    {
      budget: { allow: EVERY_GRANT_COLUMN },
      run: (grants, at) => expectRecorded(expectFound(grants.grantOpenDefault(invitedMember, NOW)), at, clientGroups.inviting(0), "grant-auto"),
    },
  ],
  claimInvitation: [
    {
      budget: { allow: EVERY_GRANT_COLUMN },
      run: (grants, at) =>
        expectRecorded(expectFound(grants.claimInvitation(invitedMember, NOW)), at, clientGroups.inviting(0), "invitation-claimed"),
    },
  ],
  listByUser: [
    { budget: grantPageBudget, run: (grants, { counts }) => expectPage(grants.listByUser(subject.id), counts.own + 1) },
    {
      variant: "the next page",
      budget: grantPageBudget,
      run: (grants, { counts }) =>
        expectPage(grants.listByUser(subject.id, { after: clientGroups.granted(deepCursor(counts.own)).id }), counts.own - 1),
    },
  ],
  listByClient: [
    { budget: grantPageBudget, run: (grants, { counts }) => expectPage(grants.listByClient(mainClient.id), counts.own + 2) },
    {
      variant: "the next page",
      budget: grantPageBudget,
      run: (grants, { counts }) =>
        expectPage(grants.listByClient(mainClient.id, { after: accountGroups.others(deepCursor(counts.own)).id }), counts.own - 1),
    },
  ],
  revoke: [
    ...byEitherWriter<AuthClientGrantStore>({
      budget: capPeaks({ read: 569, written: 85 }),
      run: (grants, _, stamp) => expectOutcome(grants.revoke(mainMember, stamp), true),
    }),
  ],
});

const invitationPageBudget: QueryBudget = { allow: EVERY_INVITATION_COLUMN, ...capPeaks({ read: DEFAULT_PAGE_LIMIT, bytes: 14_101 }) };

const invitationOperations = declareStoreOperations<AuthClientInvitationStore>("clientInvitations", createAuthClientInvitationStore, {
  invite: [
    ...byEitherWriter<AuthClientInvitationStore>({
      run: (invitations, at, stamp) =>
        expectRecorded(
          expectOutcome(invitations.invite({ clientId: mainClient.id, email: "new@example.test" }, CLIENT_ROLES[0], stamp), "written"),
          at,
          mainClient,
          "invitation-added",
        ),
    }),
  ],
  listByClient: [
    { budget: invitationPageBudget, run: (invitations, { counts }) => expectPage(invitations.listByClient(mainClient.id, NOW), counts.own) },
    {
      variant: "the next page",
      budget: invitationPageBudget,
      run: (invitations, { counts }) =>
        expectPage(
          invitations.listByClient(mainClient.id, NOW, { after: mainInvitationId(counts.own - 1 - deepCursor(counts.own)) }),
          counts.own - 1,
        ),
    },
  ],
  cancel: [
    ...byEitherWriter<AuthClientInvitationStore>({
      run: (invitations, _, stamp) => expectOutcome(invitations.cancel({ clientId: mainClient.id, id: mainInvitationId(0) }, stamp), true),
    }),
  ],
});

const clientEventPageBudget: QueryBudget = { allow: EVERY_CLIENT_EVENT_COLUMN, ...capPeaks({ read: DEFAULT_PAGE_LIMIT, bytes: 10_601 }) };

// The second row read for each event is its app, for the name.
const FLEET_EVENT_PEAKS = { read: 2 * DEFAULT_PAGE_LIMIT, bytes: 13_508 } as const;

const clientEventOperations = declareStoreOperations<AuthClientEventStore>("clientEvents", createAuthClientEventStore, {
  list: [
    {
      budget: {
        allow: {
          ...EVERY_CLIENT_EVENT_COLUMN,
          "scan:auth_client_events": "The newest page walks the primary key backwards and stops when it is full.",
        },
        ...capPeaks(FLEET_EVENT_PEAKS),
      },
      run: (events, { counts }) => expectPage(events.list(), counts.own),
    },
    {
      variant: "the next page",
      budget: { allow: EVERY_CLIENT_EVENT_COLUMN, ...capPeaks(FLEET_EVENT_PEAKS) },
      run: (events, { counts }) => expectPage(events.list({ after: mainClientEventId(counts.own - 1) }), counts.own),
    },
    {
      variant: "by administrators",
      budget: {
        allow: {
          ...EVERY_CLIENT_EVENT_COLUMN,
          "scan:auth_client_events": "The newest page walks `auth_client_events_admin` backwards and stops when it is full.",
        },
        ...capPeaks(FLEET_EVENT_PEAKS),
      },
      run: (events, { counts }) => expectPage(events.list({ byAdmin: true }), counts.own),
    },
    {
      variant: "by administrators, the next page",
      budget: { allow: EVERY_CLIENT_EVENT_COLUMN, ...capPeaks(FLEET_EVENT_PEAKS) },
      run: (events, { counts }) => expectPage(events.list({ byAdmin: true, after: mainClientEventId(counts.own - 1) }), counts.own / 2),
    },
  ],
  listByClient: [
    { budget: clientEventPageBudget, run: (events, { counts }) => expectPage(events.listByClient(mainClient.id), counts.own) },
    {
      variant: "the next page",
      budget: clientEventPageBudget,
      run: (events, { counts }) =>
        expectPage(events.listByClient(mainClient.id, { after: mainClientEventId(counts.own - 1 - deepCursor(counts.own)) }), counts.own - 1),
    },
  ],
});

const tombstonePageBudget: QueryBudget = capPeaks({ read: DEFAULT_PAGE_LIMIT, bytes: 7_962 });

const tombstoneOperations = declareStoreOperations<AuthUserTombstoneStore>("tombstones", createAuthUserTombstoneStore, {
  listAfter: [
    {
      budget: capPeaks({ read: DEFAULT_PAGE_LIMIT, bytes: 5_055 }),
      run: (tombstones, { counts }) => expectPage(tombstones.listAfter(counts.lapsed), counts.own),
    },
  ],
  list: [
    {
      budget: {
        ...tombstonePageBudget,
        allow: { "scan:auth_user_tombstones": "The newest page walks `seq` backwards and stops when it is full." },
      },
      run: (tombstones, { counts }) => expectPage(tombstones.list(), counts.own),
    },
    {
      variant: "the next page",
      budget: tombstonePageBudget,
      run: (tombstones, { counts }) => expectPage(tombstones.list({ after: newestTombstone(counts) - deepCursor(counts.own) }), counts.own),
    },
    {
      variant: "by administrators",
      budget: {
        ...tombstonePageBudget,
        allow: { "scan:auth_user_tombstones": "The newest page walks `auth_user_tombstones_admin` backwards and stops when it is full." },
      },
      run: (tombstones, { counts }) => expectPage(tombstones.list({ byAdmin: true }), counts.own / 2),
    },
    {
      variant: "by administrators, the next page",
      budget: tombstonePageBudget,
      run: (tombstones, { counts }) =>
        expectPage(tombstones.list({ byAdmin: true, after: newestTombstone(counts) - deepCursor(counts.own) }), counts.own / 2),
    },
  ],
  locate: [{ run: (tombstones) => expectAnswer(tombstones.locate(1), ({ deletedAt }) => deletedAt !== null) }],
});

const consoleOperations = declareStoreOperations<AuthIssuerConsoleStore>("console", (client) => createAuthIssuerConsoleStore(client, LIFETIMES), {
  readOverview: [
    {
      budget: {
        allow: {
          "scan:auth_users":
            "The overview shows how many accounts and administrators there are, and SQLite keeps no count, so it reads an index of each.",
          "scan:auth_clients": "The overview shows how many apps there are and which are disabled or hold an old secret, so it reads every app.",
          "scan:auth_factors": "`auth_factors_failed` holds only the factors with a wrong guess counted, and the locked are counted from it.",
          "scan:auth_otp_budget":
            "`auth_otp_budget_failed` holds only the accounts with a wrong emailed code counted, and the locked are counted from it.",
          sort: "An account can be locked for its app and its emailed code at once, so the locked are told apart before they are counted.",
          unbounded: "The overview names every app that is disabled or holds an old secret, and nothing caps how many do.",
        },
        ...capPeaks({ read: 3665, bytes: 9_803 }),
      },
      run: (issuer, { counts }) =>
        expectAnswer(
          issuer.readOverview(NOW),
          (overview) =>
            overview.flaggedApps.length === counts.own && Object.values(overview).every((count) => typeof count !== "number" || count > 0),
        ),
    },
  ],
  listSessions: [
    {
      budget: {
        allow: { "scan:auth_sessions": "The newest page walks the session ids backwards and stops when it is full." },
        ...capPeaks({ read: 100, bytes: 10_293 }),
      },
      run: (issuer, { counts }) => expectPage(issuer.listSessions(NOW), counts.others),
    },
    {
      variant: "the next page",
      budget: capPeaks({ read: 400, bytes: 10_332 }),
      run: (issuer, { counts }) => expectPage(issuer.listSessions(NOW, { after: otherSessionId(deepCursor(counts.own)) }), counts.own),
    },
    {
      variant: "of one app",
      budget: capPeaks({ read: 551, bytes: 10_363 }),
      run: (issuer, { counts }) => expectPage(issuer.listSessions(NOW, { clientId: mainClient.id }), counts.own * 5),
    },
    {
      variant: "of one app, the next page",
      budget: capPeaks({ read: 871, bytes: 10_309 }),
      run: (issuer, { counts }) =>
        expectPage(issuer.listSessions(NOW, { clientId: mainClient.id, after: ownSession(actors.passkeyOnly, 0).id }), counts.own),
    },
  ],
  countClients: [
    {
      ...LISTED,
      budget: {
        allow: { sort: "A session signed in to an app twice counts once, and the `LIMIT` inside stops at 1001 sessions an app." },
        ...capPeaks({ read: 3022, bytes: 7_233 }),
      },
      run: (issuer, { items }) => {
        const ids = [mainClient, clientGroups.inviting(0), ...range(items, clientGroups.granted)].slice(0, items).map(({ id }) => id);
        return expectAnswer(issuer.countClients(NOW, ids), (held) => ids.every((id) => (held.get(id)?.members ?? 0) > 0));
      },
    },
  ],
  listAccess: [
    {
      ...LISTED,
      budget: {
        allow: {
          sort: "The apps are named in the order of their slugs, and the grants are read by account.",
          unbounded: "The page shows every app each account it lists may use, so the rows are bounded by the accounts and their grants.",
        },
        ...capPeaks({ read: 687, bytes: 21_572 }),
      },
      run: (issuer, { items }) => {
        const ids = [subject, ...range(items - 1, accountGroups.others)].slice(0, items).map(({ id }) => id);
        return expectEveryId(issuer.listAccess(ids), ids);
      },
    },
  ],
  listSessionApps: [
    {
      ...LISTED,
      budget: {
        allow: {
          sort: "Each app is named once a session and in the order of its slug, and the sign-ins are read by session.",
          unbounded: "The page shows every app each session it lists is signed in to, so the rows are bounded by the sessions and their apps.",
        },
        ...capPeaks({ read: 540, bytes: 14_280 }),
      },
      run: (issuer, { items }) => {
        const ids = [ownSession(subject, 0).id, ...range(items - 1, otherSessionId)];
        return expectEveryId(issuer.listSessionApps(ids), ids);
      },
    },
  ],
});

const codeOperations = declareStoreOperations<AuthCodeStore>("codes", createAuthCodeStore, {
  put: [
    {
      run: (codes) =>
        codes.put("new-code", {
          clientId: mainClient.id,
          userId: subject.id,
          sessionId: ownSession(subject, 0).id,
          redirectUri: "https://main.example.test/callback",
          codeChallenge: "challenge",
        }),
    },
  ],
  take: [{ run: (codes) => expectFound(codes.take(AUTH_CODE)) }],
});

const purgeBudget: QueryBudget = {
  allow: {
    "round-trips": "The purge sends one more pass for each 1000 lapsed rows, eight at most.",
    repeat: "Each pass deletes at most 1000 rows, so that no one statement holds the database for the whole backlog.",
    unbounded: "`RETURNING` answers one key per deleted row, and the `LIMIT` inside the delete holds a pass to 1000 of them.",
  },
  ...capPeaks({ read: 5501, written: 1100, bytes: 15_963 }),
};

const purgeOperations: readonly SeededOperation[] = [
  {
    name: "purgeAuthClientEvents",
    budget: purgeBudget,
    run: ({ db, counts }) =>
      expectAnswer(purgeAuthClientEvents(createD1Client(db), NOW), ({ deleted, complete }) => complete && deleted === counts.lapsedIssuer),
  },
  {
    name: "purgeAuthClientInvitations",
    budget: purgeBudget,
    run: ({ db, counts }) =>
      expectAnswer(purgeAuthClientInvitations(createD1Client(db), NOW), ({ deleted, complete }) => complete && deleted === counts.lapsedIssuer),
  },
];

/** Every method of every store `src/auth/issuer/stores` creates, and its two purges. */
export const issuerOperations: readonly SeededOperation[] = [
  ...clientSessionOperations,
  ...clientOperations,
  ...grantOperations,
  ...invitationOperations,
  ...clientEventOperations,
  ...tombstoneOperations,
  ...consoleOperations,
  ...codeOperations,
  ...purgeOperations,
];
