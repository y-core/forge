import { resolve } from "node:path";

import { AUTH_CLIENT_INVITATION_TTL_MS } from "../../auth/issuer/stores/invitations";
import { SECRETS_MODULE_DEFAULT } from "../cf/secrets/fixtures";
import { addCommand, createCommand } from "../cli/command";
import { confirm } from "../cli/confirm";
import { CliError } from "../cli/errors";
import { readSecretInput } from "../cli/secret-input";
import type { CliContext, CommandBase } from "../cli/types";
import { describeDbLocation, resolveConfirmPrinter, SHARED_DB_FLAGS, TESTS_DB_FLAG, withDbRun } from "../db/context";
import type { DbContextOverrides, DbRunContext, SharedDbFlags } from "../db/types";
import { escapeControls } from "../term/ansi";
import {
  addClient,
  addTestsClient,
  DEFAULT_CLIENT_SECRET_NAME,
  disableClient,
  grantClientRole,
  retirePreviousSecret,
  rotateClient,
  updateClient,
} from "./client";
import type { AuthCommandDeps, ClientRegistration, ClientReport, ClientSecretDelivery } from "./types";
import { addTestsUser } from "./user";

const INVITATION_DAYS = AUTH_CLIENT_INVITATION_TTL_MS / (24 * 60 * 60 * 1000);

const DELIVERY_FLAGS = {
  app: {
    type: "string" as const,
    description: "The relying app's root, whose wrangler config and secrets declaration the client secret is set through",
  },
  "app-env": {
    type: "string" as const,
    description:
      "With --target remote, set the secret on the deployed Worker of this app environment instead of the app's top-level Worker. Named with --env, the auth host's environment, or not at all",
  },
  "secret-name": {
    type: "string" as const,
    description: `The provided secret the app reads its client secret from. Defaults to ${DEFAULT_CLIENT_SECRET_NAME}`,
  },
};

type DeliveryFlags = { app?: string | undefined; "app-env"?: string | undefined; "secret-name"?: string | undefined };

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

function assertPairedEnvironments(hostEnv: string | null, appEnv: string | undefined): void {
  if (hostEnv !== null && appEnv === undefined) {
    refuse(
      `--env ${hostEnv} registers the client on the auth host's ${hostEnv} database, and without --app-env its secret would be set on the app's top-level Worker; name the app's environment with --app-env, or drop --env for both top levels`,
    );
  }
  if (hostEnv === null && appEnv !== undefined) {
    refuse(
      `--app-env ${appEnv} sets the secret on the app's ${appEnv} Worker, and without --env the client is registered on the auth host's top-level database; name the auth host's environment with --env, or drop --app-env for both top levels`,
    );
  }
}

function resolveDelivery(flags: DeliveryFlags, run: DbRunContext): ClientSecretDelivery {
  const place = run.config.target.place;
  if (place !== "local" && place !== "remote") {
    refuse(`a client is registered on the auth host's local or remote database; ${place} has no app secret to pair it with`);
  }
  if (flags.app === undefined) refuse("name the relying app's root with --app, where its client secret is set");
  const appEnv = flags["app-env"];
  if (appEnv !== undefined && place !== "remote") refuse("--app-env names a deployed Worker, so it needs --target remote");
  if (place === "remote") assertPairedEnvironments(run.config.env, appEnv);
  return {
    appRoot: resolve(flags.app),
    remote: place === "remote",
    appEnv: flags["app-env"],
    secretName: flags["secret-name"] ?? DEFAULT_CLIENT_SECRET_NAME,
  };
}

function describeClient(client: ClientReport): string[] {
  return [
    `client ${client.slug} (${client.name})${client.disabled ? ", disabled" : ""}`,
    `  client id: ${client.id}`,
    `  redirect URIs: ${client.redirectUris.join(", ")}`,
    `  post-logout URIs: ${client.postLogoutUris.length === 0 ? "none" : client.postLogoutUris.join(", ")}`,
    client.access.policy === "open" ? `  access: open, granting ${client.access.defaultRole} on first sign-in` : "  access: invite only",
    `  roles: ${client.roles.length === 0 ? "any" : client.roles.join(", ")}`,
  ].map(escapeControls);
}

function configureLines(client: ClientReport, delivery: ClientSecretDelivery): string[] {
  return [
    "configure the app, in its createAuthRelying options:",
    `  clientId: "${client.id}"`,
    `  clientSecret: (env) => env.${delivery.secretName}`,
    "  an AUTH service binding to the auth host's back-channel entrypoint",
  ];
}

function printOutcome(run: DbRunContext, json: Record<string, unknown>, lines: readonly string[]): void {
  run.print(run.json ? JSON.stringify({ target: run.config.target.place, database: run.home.database, ...json }) : lines.join("\n"));
}

function assertTestsDelivery(flags: DeliveryFlags & { id?: string | undefined; tests?: boolean | undefined }): void {
  if (!flags.tests) {
    if (flags.id !== undefined) refuse("--id fixes a client id only for a test fixture; pass --tests, or drop --id");
    return;
  }
  const named = (["app", "app-env", "secret-name"] as const).filter((flag) => flags[flag] !== undefined);
  if (named.length > 0) {
    refuse(`--tests registers a client whose secret is piped in and set nowhere; drop ${named.map((flag) => `--${flag}`).join(", ")}`);
  }
}

async function runTestsAdd(run: DbRunContext, registration: ClientRegistration, deps: AuthCommandDeps): Promise<void> {
  const secret = await readSecretInput({ prompt: "Client secret: ", ...deps });
  const client = await addTestsClient(run, registration, secret);
  printOutcome(run, { added: client }, [`added ${client.slug} on ${describeDbLocation(run)}`, ...describeClient(client)]);
}

function createAddCommand(overrides: DbContextOverrides, deps: AuthCommandDeps): CommandBase {
  return createCommand({
    name: "add",
    description:
      "Register a client on the auth host's database and set its fresh secret on the app through `forge cf secret set`, never printing it. Prints the client id to configure. With --tests, register it on the tests state under --id and a secret piped in on stdin, set nowhere",
    args: { kind: "exact", count: 1 },
    flags: {
      ...SHARED_DB_FLAGS,
      ...TESTS_DB_FLAG,
      ...DELIVERY_FLAGS,
      id: { type: "string" as const, description: "With --tests: the client id to register under, a UUID. Defaults to a fresh one" },
      name: { type: "string" as const, required: true as const, description: "The app's name, as the access-denied view shows it" },
      "redirect-uri": {
        type: "string" as const,
        multiple: true as const,
        description: "An exact https URI the auth host sends a code to; repeatable, at least one",
      },
      "post-logout-uri": {
        type: "string" as const,
        multiple: true as const,
        description: "An exact https URI the auth host returns to after sign-out; repeatable",
      },
      policy: {
        type: "string" as const,
        default: "invite",
        description: "Who may sign in: invite, only accounts granted access, or open, any account, granted --default-role on first sign-in",
      },
      "default-role": {
        type: "string" as const,
        description: "The role an open client grants an account the first time it signs in; required with --policy open",
      },
      role: {
        type: "string" as const,
        multiple: true as const,
        description: "A role the app knows; repeatable. With none, any role can be granted",
      },
    },
    run: (args, flags, ctx?: CliContext) => {
      assertTestsDelivery(flags);
      return withDbRun(flags as SharedDbFlags, ctx, overrides, async (run) => {
        const registration: ClientRegistration = {
          id: flags.id,
          slug: args[0] ?? "",
          name: flags.name,
          redirectUris: flags["redirect-uri"],
          postLogoutUris: flags["post-logout-uri"],
          policy: flags.policy,
          defaultRole: flags["default-role"],
          roles: flags.role,
        };
        if (flags.tests) return runTestsAdd(run, registration, deps);
        const delivery = resolveDelivery(flags, run);
        const { client, delivered } = await addClient(run, registration, delivery);
        printOutcome(run, { added: client, secret: delivery.secretName }, [
          `added ${client.slug} on ${describeDbLocation(run)}`,
          ...describeClient(client),
          delivered,
          ...configureLines(client, delivery),
        ]);
      });
    },
  });
}

function readUpdatedRoles(roles: readonly string[], any: boolean | undefined): readonly string[] | undefined {
  if (any && roles.length > 0) refuse("--any-role empties the list of roles; drop it, or drop --role");
  return any || roles.length > 0 ? roles : undefined;
}

function createUpdateCommand(overrides: DbContextOverrides): CommandBase {
  return createCommand({
    name: "update",
    description:
      "Replace a client's redirect and post-logout URIs, who may sign in and the roles it knows, whichever are named, keeping its id and secret. --redirect-uri and --post-logout-uri name the whole new lists, as add takes them; --policy, with --default-role for open, replaces its access; --role names the whole new list of roles, and --any-role empties it",
    args: { kind: "exact", count: 1 },
    flags: {
      ...SHARED_DB_FLAGS,
      ...TESTS_DB_FLAG,
      "redirect-uri": {
        type: "string" as const,
        multiple: true as const,
        description: "An exact https URI the auth host sends a code to; repeatable, at least one",
      },
      "post-logout-uri": {
        type: "string" as const,
        multiple: true as const,
        description: "An exact https URI the auth host returns to after sign-out; repeatable",
      },
      policy: {
        type: "string" as const,
        description: "Who may sign in: invite, only accounts granted access, or open, any account, granted --default-role on first sign-in",
      },
      "default-role": {
        type: "string" as const,
        description: "The role an open client grants an account the first time it signs in; required with --policy open",
      },
      role: { type: "string" as const, multiple: true as const, description: "A role the app knows; repeatable, naming the whole new list" },
      "any-role": { type: "boolean" as const, description: "Empty the list of roles, so any role can be granted" },
    },
    run: (args, flags, ctx?: CliContext) =>
      withDbRun(flags as SharedDbFlags, ctx, overrides, async (run) => {
        const redirectUris = flags["redirect-uri"];
        const postLogoutUris = flags["post-logout-uri"];
        const named = redirectUris.length > 0 || postLogoutUris.length > 0;
        const client = await updateClient(run, {
          slug: args[0] ?? "",
          uris: named ? { redirectUris, postLogoutUris } : undefined,
          policy: flags.policy,
          defaultRole: flags["default-role"],
          roles: readUpdatedRoles(flags.role, flags["any-role"]),
        });
        printOutcome(run, { updated: client }, [`updated ${client.slug} on ${describeDbLocation(run)}`, ...describeClient(client)]);
      }),
  });
}

function createRotateCommand(overrides: DbContextOverrides): CommandBase {
  return createCommand({
    name: "rotate",
    description:
      "Give a client a fresh secret, set on the app, while its previous secret stays valid until --retire-previous. With --retire-previous, stop accepting the previous secret instead, asking first",
    args: { kind: "exact", count: 1 },
    flags: {
      ...SHARED_DB_FLAGS,
      ...DELIVERY_FLAGS,
      "retire-previous": {
        type: "boolean" as const,
        description: "Stop accepting the previous secret, once every deployment of the app holds the current one; sets no new secret",
      },
    },
    run: (args, flags, ctx?: CliContext) =>
      withDbRun(flags as SharedDbFlags, ctx, overrides, async (run) => {
        const slug = args[0] ?? "";
        if (flags["retire-previous"]) {
          await confirm({
            verb: "retire",
            what: `${slug}'s previous secret on ${describeDbLocation(run)}`,
            consequence: "A deployment of the app still holding it is refused by the auth host from then on.",
            yes: run.yes,
            print: resolveConfirmPrinter(run),
            cancelMessage: "Retire canceled; both secrets stay valid.",
          });
          const client = await retirePreviousSecret(run, slug);
          printOutcome(run, { retired: client }, [`${slug} accepts only its current secret now`, ...describeClient(client)]);
          return;
        }
        const delivery = resolveDelivery(flags, run);
        const { client, delivered } = await rotateClient(run, slug, delivery);
        printOutcome(run, { rotated: client, secret: delivery.secretName }, [
          `rotated ${slug} on ${describeDbLocation(run)}; its previous secret stays valid`,
          ...describeClient(client),
          delivered,
          `once every deployment of the app holds the new secret: forge auth client rotate ${slug} --retire-previous`,
        ]);
      }),
  });
}

function createDisableCommand(overrides: DbContextOverrides): CommandBase {
  return createCommand({
    name: "disable",
    description: "Stamp a client disabled, so the auth host refuses it at /authorize and on the back channel. Asks first",
    args: { kind: "exact", count: 1 },
    flags: SHARED_DB_FLAGS,
    run: (args, flags, ctx?: CliContext) =>
      withDbRun(flags as SharedDbFlags, ctx, overrides, async (run) => {
        const slug = args[0] ?? "";
        await confirm({
          verb: "disable",
          what: `${slug} on ${describeDbLocation(run)}`,
          consequence: "The auth host refuses the app's sign-ins and back-channel calls from then on, and no forge verb enables it again.",
          yes: run.yes,
          print: resolveConfirmPrinter(run),
          cancelMessage: "Disable canceled; the client is unchanged.",
        });
        const client = await disableClient(run, slug);
        printOutcome(run, { disabled: client }, [`disabled ${client.slug} on ${describeDbLocation(run)}`, ...describeClient(client)]);
      }),
  });
}

function createGrantCommand(overrides: DbContextOverrides): CommandBase {
  return createCommand({
    name: "grant",
    description: "Admit an account, by email, to a client in a role, or change the role it holds",
    args: { kind: "exact", count: 2 },
    flags: {
      ...SHARED_DB_FLAGS,
      ...TESTS_DB_FLAG,
      role: { type: "string" as const, required: true as const, description: "The role the app reads from the grant" },
    },
    run: (args, flags, ctx?: CliContext) =>
      withDbRun(flags as SharedDbFlags, ctx, overrides, async (run) => {
        const { status, grant } = await grantClientRole(run, { slug: args[0] ?? "", email: args[1] ?? "", role: flags.role });
        const where = `${grant.slug} on ${describeDbLocation(run)}`;
        printOutcome(run, { [status]: grant }, [
          escapeControls(
            status === "granted"
              ? `granted ${grant.email} the role ${grant.role} on ${where}`
              : `invited ${grant.email} to the role ${grant.role} on ${where}: the account has not verified its address, so it gets access at its first sign-in there. A new invitation lasts ${INVITATION_DAYS} days, and one already pending in the same role keeps its end date`,
          ),
        ]);
      }),
  });
}

function createUserAddCommand(overrides: DbContextOverrides, deps: AuthCommandDeps): CommandBase {
  return createCommand({
    name: "add",
    description:
      "Create a verified account on the tests state, an admin with --admin, with a confirmed authenticator app whose base32 secret is piped in on stdin with --totp. Only with --tests",
    args: { kind: "exact", count: 1 },
    flags: {
      ...SHARED_DB_FLAGS,
      ...TESTS_DB_FLAG,
      admin: { type: "boolean" as const, description: "Make the account an administrator of the auth host" },
      totp: {
        type: "boolean" as const,
        description: "Enroll a confirmed authenticator app, reading its base32 secret on stdin and sealing it under the fixtures' auth key root",
      },
      secrets: {
        type: "string" as const,
        description: `With --totp: the secrets declaration, relative to the config's directory, whose auth root seals the secret (default ${SECRETS_MODULE_DEFAULT})`,
      },
    },
    run: (args, flags, ctx?: CliContext) => {
      if (!flags.tests) refuse("forge auth user add writes only the tests state: an account made without its email round trip is a fixture");
      return withDbRun(flags as SharedDbFlags, ctx, overrides, async (run) => {
        const totpSecret = flags.totp ? await readSecretInput({ prompt: "Authenticator secret: ", ...deps }) : undefined;
        const added = await addTestsUser(run, { email: args[0] ?? "", admin: Boolean(flags.admin), totpSecret, secretsModule: flags.secrets });
        printOutcome(run, { added }, [
          escapeControls(`added user ${added.email} (${added.id}) on ${describeDbLocation(run)}`),
          ...(added.admin ? ["  admin"] : []),
          ...(added.totp ? ["  authenticator app enrolled"] : []),
        ]);
      });
    },
  });
}

/** The `forge auth` command tree: `client add`, `update`, `grant`, `rotate` and `disable`, and `user add`, against the auth host's database. @internal */
export function createAuthCommands(overrides: DbContextOverrides = {}, deps: AuthCommandDeps = {}): CommandBase {
  const auth = createCommand({
    name: "auth",
    description: "Manage the apps a central auth host signs in, and the accounts a test run signs in with",
  });
  const client = createCommand({
    name: "client",
    description: "Register, update, grant on, rotate and disable a relying app's client on the auth host's database, run from the auth host's root",
  });
  addCommand(client, createAddCommand(overrides, deps));
  addCommand(client, createUpdateCommand(overrides));
  addCommand(client, createGrantCommand(overrides));
  addCommand(client, createRotateCommand(overrides));
  addCommand(client, createDisableCommand(overrides));
  addCommand(auth, client);
  const user = createCommand({ name: "user", description: "Create the accounts an integration run signs in with, on the tests state" });
  addCommand(user, createUserAddCommand(overrides, deps));
  addCommand(auth, user);
  return auth;
}
