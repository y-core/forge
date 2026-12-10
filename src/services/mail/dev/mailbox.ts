import { Route } from "@remix-run/fetch-router/routes";

import type { Forge } from "../../../app/forge-app";
import type { AppContext } from "../../../context/types";
import { getAppContext } from "../../../context/types";
import { timingSafeEqual } from "../../../crypto/primitives/timing";
import { isDevBuildArmed, whenArmed } from "../../../relax/armed";
import { readMailAddress } from "../message";
import type { MailMessage, MailResult, MailTransport } from "../types";
import type { DevMailbox, DevMailboxMessage, DevMailboxOptions, DevMailboxRouteOptions } from "./types";

const DEFAULT_CAPACITY = 50;
const DEFAULT_PATH = "/__dev/mail";
const BEARER_CREDENTIALS = /^Bearer +(\S+)$/i;

function bearsToken<Bindings>(c: AppContext<Bindings>, readToken: DevMailboxRouteOptions<Bindings>["token"]): boolean {
  const expected = readToken(c);
  const presented = BEARER_CREDENTIALS.exec(c.request.headers.get("authorization") ?? "")?.[1];
  if (!expected || presented === undefined) return false;
  return timingSafeEqual(presented, expected);
}

/** Builds the dev mailbox: a ring of the last `capacity` messages an armed build sent, newest first, recording nothing unarmed. @public */
export function createDevMailbox(options: DevMailboxOptions = {}): DevMailbox {
  return createDevMailboxWith(options, isDevBuildArmed);
}

/** `createDevMailbox` with the arming check passed in. @internal */
export function createDevMailboxWith(options: DevMailboxOptions, isArmed: () => boolean): DevMailbox {
  const capacity = options.capacity ?? DEFAULT_CAPACITY;
  if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError(`dev mailbox capacity must be an integer of at least 1, got ${capacity}`);
  const now = options.now ?? Date.now;
  const messages: DevMailboxMessage[] = [];

  const record = (message: MailMessage): void => {
    messages.unshift({
      to: message.to.map(readMailAddress),
      subject: message.subject,
      text: message.text ?? null,
      sentAt: new Date(now()).toISOString(),
    });
    if (messages.length > capacity) messages.length = capacity;
  };

  const recording = (inner: MailTransport): MailTransport => ({
    provider: inner.provider,
    async send(message, sendOptions): Promise<MailResult> {
      const result = await inner.send(message, sendOptions);
      if (result.ok) record(message);
      return result;
    },
  });

  return {
    transport: whenArmed(isArmed, recording, (inner: MailTransport) => inner),
    list(address) {
      if (address === undefined) return [...messages];
      const wanted = address.toLowerCase();
      return messages.filter((message) => message.to.some((to) => to.toLowerCase() === wanted));
    },
  };
}

/** Maps `GET` on the mailbox's path, answering its messages as JSON, filtered by `?to=`, to a request bearing the token, in an armed build only. @public */
export function registerDevMailbox<Bindings extends object>(
  app: Forge<Bindings>,
  mailbox: DevMailbox,
  options: DevMailboxRouteOptions<Bindings>,
): void {
  registerDevMailboxWith(app, mailbox, options, isDevBuildArmed);
}

/** `registerDevMailbox` with the arming check passed in. @internal */
export function registerDevMailboxWith<Bindings extends object>(
  app: Forge<Bindings>,
  mailbox: DevMailbox,
  options: DevMailboxRouteOptions<Bindings>,
  isArmed: () => boolean,
): void {
  if (!isArmed()) return;
  app.map(new Route("GET", options.path ?? DEFAULT_PATH), (context) => {
    const c = getAppContext<Bindings>(context);
    if (!bearsToken(c, options.token)) return app.notFound(c, c.config);
    return Response.json({ messages: mailbox.list(c.url.searchParams.get("to") ?? undefined) }, { headers: { "cache-control": "no-store" } });
  });
}
