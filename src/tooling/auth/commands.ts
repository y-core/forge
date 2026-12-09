import { resolve } from "node:path";

import { addCommand, createCommand } from "../cli/command";
import { confirm } from "../cli/confirm";
import { CliError } from "../cli/errors";
import type { CliContext, CommandBase } from "../cli/types";
import { resolveConfirmPrinter, SHARED_DB_FLAGS, withDbRun } from "../db/context";
import type { DbContextOverrides, DbRunContext, SharedDbFlags } from "../db/types";
import { escapeControls } from "../term/ansi";
import { addClient, DEFAULT_CLIENT_SECRET_NAME, disableClient, retirePreviousSecret, rotateClient } from "./client";
import type { ClientReport, ClientSecretDelivery } from "./types";

const DELIVERY_FLAGS = {
  app: {
    type: "string" as const,
    description: "The relying app's root, whose wrangler config and secrets declaration the client secret is set through",
  },
  "app-env": {
    type: "string" as const,
    description: "With --target remote, set the secret on the deployed Worker of this app environment instead of the app's top-level Worker",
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

function resolveDelivery(flags: DeliveryFlags, run: DbRunContext): ClientSecretDelivery {
  const place = run.config.target.place;
  if (place !== "local" && place !== "remote") {
    refuse(`a client is registered on the auth host's local or remote database; ${place} has no app secret to pair it with`);
  }
  if (flags.app === undefined) refuse("name the relying app's root with --app, where its client secret is set");
  if (flags["app-env"] !== undefined && place !== "remote") refuse("--app-env names a deployed Worker, so it needs --target remote");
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
  ].map(escapeControls);
}

function configureLines(client: ClientReport, delivery: ClientSecretDelivery): string[] {
  return [
    "configure the app:",
    `  clientId: "${client.id}" in its AuthRelyingOptions`,
    `  clientSecret: (c) => c.env.${delivery.secretName}`,
    "  an AUTH service binding to the auth host's back-channel entrypoint",
  ];
}

function printOutcome(run: DbRunContext, json: Record<string, unknown>, lines: readonly string[]): void {
  run.print(run.json ? JSON.stringify({ target: run.config.target.place, database: run.home.database, ...json }) : lines.join("\n"));
}

function createAddCommand(overrides: DbContextOverrides): CommandBase {
  return createCommand({
    name: "add",
    description:
      "Register a client on the auth host's database and set its fresh secret on the app through `forge cf secret set`, never printing it. Prints the client id to configure",
    args: { kind: "exact", count: 1 },
    flags: {
      ...SHARED_DB_FLAGS,
      ...DELIVERY_FLAGS,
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
    },
    run: (args, flags, ctx?: CliContext) =>
      withDbRun(flags as SharedDbFlags, ctx, overrides, async (run) => {
        const delivery = resolveDelivery(flags, run);
        const registration = {
          slug: args[0] ?? "",
          name: flags.name,
          redirectUris: flags["redirect-uri"],
          postLogoutUris: flags["post-logout-uri"],
        };
        const { client, delivered } = await addClient(run, registration, delivery);
        printOutcome(run, { added: client, secret: delivery.secretName }, [
          `added ${client.slug} on ${run.home.database} (${run.config.target.place})`,
          ...describeClient(client),
          delivered,
          ...configureLines(client, delivery),
        ]);
      }),
  });
}

function createRotateCommand(overrides: DbContextOverrides): CommandBase {
  return createCommand({
    name: "rotate",
    description:
      "Give a client a fresh secret, set on the app, while its previous secret stays valid until --retire-previous. With --retire-previous, stop accepting the previous secret instead. Asks first",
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
            what: `${slug}'s previous secret on ${run.home.database} (${run.config.target.place})`,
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
          `rotated ${slug} on ${run.home.database} (${run.config.target.place}); its previous secret stays valid`,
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
          what: `${slug} on ${run.home.database} (${run.config.target.place})`,
          consequence: "The auth host refuses the app's sign-ins and back-channel calls from then on, and no forge verb enables it again.",
          yes: run.yes,
          print: resolveConfirmPrinter(run),
          cancelMessage: "Disable canceled; the client is unchanged.",
        });
        const client = await disableClient(run, slug);
        printOutcome(run, { disabled: client }, [
          `disabled ${client.slug} on ${run.home.database} (${run.config.target.place})`,
          ...describeClient(client),
        ]);
      }),
  });
}

/** The `forge auth` command tree: `client add`, `client rotate` and `client disable` against the auth host's database. @internal */
export function createAuthCommands(overrides: DbContextOverrides = {}): CommandBase {
  const auth = createCommand({ name: "auth", description: "Manage the apps a central auth host signs in" });
  const client = createCommand({
    name: "client",
    description: "Register, rotate and disable a relying app's client on the auth host's database, run from the auth host's root",
  });
  addCommand(client, createAddCommand(overrides));
  addCommand(client, createRotateCommand(overrides));
  addCommand(client, createDisableCommand(overrides));
  addCommand(auth, client);
  return auth;
}
