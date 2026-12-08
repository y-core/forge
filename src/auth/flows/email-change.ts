import { base64urlDecodeCanonicalOrNull, base64urlEncode } from "../../crypto/primitives/base64";
import { utf8Decode, utf8Encode } from "../../crypto/primitives/bytes";
import { createLogger } from "../../logging/logger";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { AUTH_EMAIL_CHANGE_COOLDOWN_MS, AUTH_NOTIFY_TIMEOUT_MS } from "../config";
import { summarizeAuthFailure } from "../errors";
import { deriveAuthNonceKey, authNonceTtlSeconds, decodeAuthToken, encodeAuthToken } from "../keys/token";
import { authLimit } from "../limits";
import { normalizeEmail } from "../stores/email";
import { deliverAuthSecurityNotice } from "./security-notices";
import type { AuthEmailChangeConfirm, AuthEmailChangeReason, AuthEmailChangeStage, AuthIssueOutcome } from "./types";
import type { AuthEmailChangeFlow, AuthEmailChangeOptions } from "./types";

const DEFAULT_TTL_MS = 3_600_000;
const MIN_TTL_MS = 60_000;
const MAX_TTL_MS = 86_400_000;
const MIN_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 86_400_000;
const PAYLOAD_SEPARATOR = ".";
const PAYLOAD_FIELDS = 5;

interface EmailChangeLink {
  readonly stage: AuthEmailChangeStage;
  readonly userId: string;
  /** The address key the account held when the request was made. */
  readonly heldKey: string;
  /** The request's stamp, which a newer request overwrites. */
  readonly requestedAt: number;
  readonly address: string;
}

// Each field is base64url, whose alphabet holds no separator, so no value can carry one and shift
// the fields after it.
function writePayload(link: EmailChangeLink): string {
  return [link.stage, link.userId, link.heldKey, String(link.requestedAt), link.address]
    .map((field) => base64urlEncode(utf8Encode(field)))
    .join(PAYLOAD_SEPARATOR);
}

function readPayload(payload: string): EmailChangeLink | undefined {
  const fields: string[] = [];
  for (const encoded of payload.split(PAYLOAD_SEPARATOR)) {
    const bytes = base64urlDecodeCanonicalOrNull(encoded);
    if (bytes === null) return undefined;
    fields.push(utf8Decode(bytes));
  }
  if (fields.length !== PAYLOAD_FIELDS) return undefined;
  const [stage = "", userId = "", heldKey = "", stamp = "", address = ""] = fields;
  if (stage !== "approve" && stage !== "move") return undefined;
  const requestedAt = Number(stamp);
  if (!Number.isSafeInteger(requestedAt) || String(requestedAt) !== stamp) return undefined;
  if (address.length === 0) return undefined;
  return { stage, userId, heldKey, requestedAt, address };
}

/** Builds the email-change flow. It produces no `Response` and touches no `Session` — `auth/web` owns both. @public */
export function createEmailChangeFlow(options: AuthEmailChangeOptions): AuthEmailChangeFlow {
  const ttlMs = authLimit("createEmailChangeFlow", "ttlMs", options.ttlMs, {
    fallback: DEFAULT_TTL_MS,
    min: MIN_TTL_MS,
    max: MAX_TTL_MS,
    unit: "millisecond",
    floor: "the shortest expiration the nonce store accepts, below which the link outlives its own replay guard",
    ceiling: "a change-of-address link that outlives a day is a standing takeover primitive",
  });
  const cooldownMs = authLimit("createEmailChangeFlow", "cooldownMs", options.cooldownMs, {
    fallback: AUTH_EMAIL_CHANGE_COOLDOWN_MS,
    min: MIN_COOLDOWN_MS,
    max: MAX_COOLDOWN_MS,
    unit: "millisecond",
    floor: "the cooldown is the only bound on how much mail one account can send to an address it names",
    ceiling: "a wait longer than a day keeps a user from correcting a mistyped address",
  });
  const logger = options.logger ?? createLogger("auth/flows");

  function mint(link: EmailChangeLink, at: number): Promise<string> {
    return encodeAuthToken(options.keys, "identity", writePayload(link), ttlMs, { now: at });
  }

  async function deliver(to: string, token: string, expiresAt: number): Promise<AuthIssueOutcome> {
    const sent = await options.notifier.send(
      { to, kind: "email-change", url: options.confirmUrl(token), expiresAt },
      AbortSignal.timeout(AUTH_NOTIFY_TIMEOUT_MS),
    );
    if (sent.ok) return "challenged";
    logger.error("auth.email-change.deliver.failed", { thrown: summarizeAuthFailure(sent.error) });
    return "unavailable";
  }

  async function settled(work: Promise<AuthIssueOutcome>): Promise<AuthIssueOutcome> {
    const outcome = await work.catch((error: unknown) => {
      logger.error("auth.email-change.deliver.failed", { thrown: summarizeAuthFailure(error) });
      return "unavailable" as const;
    });
    await logger.flush();
    return outcome;
  }

  async function forward(link: EmailChangeLink, at: number): Promise<{ sentTo: string; expiresAt: number }> {
    const token = await mint({ ...link, stage: "move" }, at);
    const expiresAt = at + ttlMs;
    options.defer(settled(deliver(link.address, token, expiresAt)));
    return { sentTo: link.address, expiresAt };
  }

  async function move(link: EmailChangeLink, at: number): Promise<Result<AuthEmailChangeConfirm, AuthEmailChangeReason>> {
    const found = await options.users.findById(link.userId);
    if (!found.ok) return err("unavailable");
    if (!found.data) return err("unrecognized");
    if (found.data.deactivatedAt !== null) return err("deactivated");

    const emailKey = normalizeEmail(link.address);
    const changed = await options.users.changeEmail(link.userId, link.address, emailKey, at, {
      emailKey: link.heldKey,
      requestedAt: link.requestedAt,
    });
    // The unique index catching the address in the meantime is the enumeration answer `request`
    // withheld, so it is folded into the same refusal an unknown account gets.
    if (!changed.ok) return err(changed.error.code === "conflict" ? "unrecognized" : "unavailable");
    if (!changed.data) return err("stale");

    deliverAuthSecurityNotice(options, found.data.email, { type: "email-changed", factorKind: null, at });
    return ok({ status: "moved", user: { ...found.data, email: link.address, emailKey, emailVerifiedAt: at, updatedAt: at } });
  }

  async function read(token: string, at: number): Promise<Result<EmailChangeLink, AuthEmailChangeReason>> {
    const decoded = await decodeAuthToken(options.keys, "identity", token, { now: at });
    if (!decoded.ok) return err(decoded.error === "expired" ? "expired" : "unrecognized");
    const payload = readPayload(decoded.data.payload);
    if (!payload) return err("unrecognized");
    return ok(payload);
  }

  return {
    async request(userId, email, at) {
      const found = await options.users.findById(userId);
      if (!found.ok) return err("unavailable");
      if (!found.data) return err("unrecognized");
      if (found.data.deactivatedAt !== null) return err("deactivated");

      const address = email.trim();
      if (normalizeEmail(address) === found.data.emailKey) return err("unchanged");

      const claimed = await options.users.claimEmailChange(userId, at, cooldownMs);
      if (!claimed.ok) return err("unavailable");
      if (!claimed.data) return err("too-soon");

      // The claim stamped the row with `at`, so the link names the request it belongs to.
      const link: EmailChangeLink = { stage: "approve", userId, heldKey: found.data.emailKey, requestedAt: at, address };
      if (found.data.emailVerifiedAt === null) return ok(await forward(link, at));

      // The first link goes to the address the account already holds, so a stolen cookie cannot move
      // the account to the thief's inbox; answering it only forwards a second link to the new one.
      const token = await mint(link, at);
      const expiresAt = at + ttlMs;
      options.defer(settled(deliver(found.data.email, token, expiresAt)));
      return ok({ expiresAt, sentTo: found.data.email });
    },

    async inspect(token, at) {
      const link = await read(token, at);
      if (!link.ok) return link;
      return ok({ stage: link.data.stage, address: link.data.address });
    },

    async confirm(token, at) {
      const link = await read(token, at);
      if (!link.ok) return link;
      const payload = link.data;

      const nonce = await deriveAuthNonceKey(options.keys, token);
      if (!nonce.ok) return err("unrecognized");
      const fresh = await options.nonces.markConsumed(nonce.data, authNonceTtlSeconds(ttlMs));
      if (!fresh.ok) return err("unavailable");
      if (!fresh.data) return err("consumed");

      if (payload.stage === "move") return move(payload, at);

      const found = await options.users.findById(payload.userId);
      if (!found.ok) return err("unavailable");
      if (!found.data) return err("unrecognized");
      if (found.data.deactivatedAt !== null) return err("deactivated");
      if (found.data.emailKey !== payload.heldKey || found.data.emailChangeRequestedAt !== payload.requestedAt) return err("stale");
      return ok({ status: "forwarded", ...(await forward(payload, at)) });
    },
  };
}
