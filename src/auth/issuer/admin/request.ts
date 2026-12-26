import { getAppContext } from "../../../context/types";
import type { AppContext, RequestHandler } from "../../../context/types";
import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { v } from "../../../validation/validation";
import { AUTH_UUID_SHAPE } from "../../config";
import type { AuthStoreError } from "../../errors";
import { MAX_PAGE_LIMIT } from "../../stores/rows";
import type { AuthStoreResult } from "../../types";
import { declaresAuthField, readAuthSubmission } from "../../web/actions";
import { authNow, authServices, notFound, unavailable } from "../../web/options";
import { createAuthRedirect } from "../../web/redirect";
import { forbidden, resolveAdmittedViewer } from "../../web/resolve";
import type { AuthIdentity } from "../../web/types";
import type { AuthClient, AuthClientWriteStamp } from "../types";
import { AUTH_ISSUER_FIELD_REFUSALS, AUTH_ISSUER_FORM_REFUSAL } from "./schemas";
import type { AuthIssuerAdminOptions, AuthIssuerAdminStores, AuthIssuerClientSummary, AuthIssuerRefusedSubmission } from "./types";

/** How many rows one listing page holds. @internal */
export const AUTH_ISSUER_PAGE_SIZE = 25;

// Judged in the handler as well as by the group's `requireAdmin`, as `createAdminUserActions` does:
// a page mounted without the contribution must refuse rather than hand an app's secret to anyone.
/** The administrator this request was admitted as, or the answer refusing it. @internal */
export function resolveAdmittedAdmin<Bindings>(
  c: AppContext<Bindings>,
  options: AuthIssuerAdminOptions<Bindings>,
): AuthIdentity | Response | Promise<Response> {
  const viewer = resolveAdmittedViewer(c);
  if (viewer === null) return createAuthRedirect(c, options.auth.paths.auth.signin());
  return viewer.isAdmin ? viewer : forbidden(c);
}

/** What a refused client, grant or invitation write answers: the 403 of an administrator who no longer is one, or 503. @internal */
export function refusedIssuerWrite<Bindings>(c: AppContext<Bindings>, error: AuthStoreError): Response | Promise<Response> {
  return error.code === "forbidden" ? forbidden(c) : unavailable();
}

/** Runs `handle` for an admitted administrator, and answers anyone else as `resolveAdmittedAdmin` does. @internal */
export function withAdmittedAdmin<Bindings>(
  options: AuthIssuerAdminOptions<Bindings>,
  handle: (c: AppContext<Bindings>, admin: AuthIdentity) => Promise<Response>,
): RequestHandler {
  return async (context) => {
    const c = getAppContext<Bindings>(context);
    const admin = await resolveAdmittedAdmin(c, options);
    return admin instanceof Response ? admin : handle(c, admin);
  };
}

/** Runs `handle` for an admitted administrator against the app the route names, answering 404 for none and 503 for a store that cannot say. @internal */
export function withAdmittedClient<Bindings>(
  options: AuthIssuerAdminOptions<Bindings>,
  handle: (c: AppContext<Bindings>, client: AuthClient, admin: AuthIdentity) => Promise<Response>,
): RequestHandler {
  return withAdmittedAdmin(options, async (c, admin) => {
    const found = await (await options.stores(c)).clients.findById(readRouteId(c));
    if (!found.ok) return unavailable();
    return found.data === null ? notFound() : handle(c, found.data, admin);
  });
}

/** Every registered app, read a page at a time. @internal */
export async function listEveryClient(stores: Pick<AuthIssuerAdminStores, "clients">): Promise<AuthStoreResult<readonly AuthClient[]>> {
  const every: AuthClient[] = [];
  for (;;) {
    const after = every.at(-1)?.slug;
    const listed = await stores.clients.list(after === undefined ? { limit: MAX_PAGE_LIMIT } : { limit: MAX_PAGE_LIMIT, after });
    if (!listed.ok) return listed;
    every.push(...listed.data);
    if (listed.data.length < MAX_PAGE_LIMIT) return ok(every);
  }
}

/** What a view is shown of `client`, holding back its secret hashes and addresses. @internal */
export function summarizeIssuerClient(client: AuthClient): AuthIssuerClientSummary {
  const { id, slug, name, disabledAt, access, roles, createdAt, updatedAt } = client;
  return { id, slug, name, disabledAt, access, roles, createdAt, updatedAt };
}

/** The refusal of a role `client` does not list, naming what it lists. @internal */
export function describeUnlistedRole(client: Pick<AuthClient, "name" | "roles">): string {
  return `${client.name} does not list that role. It lists ${client.roles.join(", ")}.`;
}

/** The `:id` the route matched, or `""`, which no store holds. @internal */
export function readRouteId<Bindings>(c: AppContext<Bindings>): string {
  return c.params.id ?? "";
}

/** The listing cursor `?after=`, or the parameter `name` where given, holds, `undefined` for the first page, or `null` when it is no UUID and so a crafted parameter. @internal */
export function readCursor<Bindings>(c: AppContext<Bindings>, name = "after"): string | undefined | null {
  const after = c.url.searchParams.get(name);
  if (after === null) return undefined;
  return AUTH_UUID_SHAPE.test(after) ? after : null;
}

/** The cursor to the next page: the last row's key when the page came back full. @internal */
export function deriveNextCursor(keys: readonly string[]): string | null {
  return keys.length === AUTH_ISSUER_PAGE_SIZE ? (keys[keys.length - 1] ?? null) : null;
}

/** The stamp an admin page's client write carries: now, and the administrator making it. @internal */
export function stampOf<Bindings>(options: AuthIssuerAdminOptions<Bindings>, admin: AuthIdentity): AuthClientWriteStamp {
  return { at: authNow(options.auth), adminId: admin.userId };
}

/** Each account's email by id, `null` for an account that is gone, or `null` in place of the map when the read fails. @internal */
export async function viewAccountEmails<Bindings>(
  c: AppContext<Bindings>,
  options: AuthIssuerAdminOptions<Bindings>,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string | null> | null> {
  if (ids.length === 0) return new Map();
  const services = await authServices(c, options.auth);
  const viewed = await services.admin.viewMany(ids);
  return viewed.ok ? new Map(ids.map((id) => [id, viewed.data.get(id)?.email ?? null])) : null;
}

/** Reads a form submission against `schema`, answering an oversized body in auth's words, a field `schema` does not declare as a form-level refusal, and any other refusal in the admin pages' own. @internal */
export async function readIssuerSubmission<schema extends v.GenericSchema, Bindings>(
  c: AppContext<Bindings>,
  schema: schema,
): Promise<Result<v.InferOutput<schema>, AuthIssuerRefusedSubmission>> {
  const parsed = await readAuthSubmission(c, schema);
  if (parsed.ok) return parsed;
  const { cause, field, values, status } = parsed.error;
  if (cause === "too-large") return err({ fieldError: { field, message: parsed.error.message }, values, status });
  if (!declaresAuthField(schema, field)) return err({ fieldError: { field: "", message: AUTH_ISSUER_FORM_REFUSAL }, values, status });
  const message = Object.hasOwn(AUTH_ISSUER_FIELD_REFUSALS, field)
    ? (AUTH_ISSUER_FIELD_REFUSALS[field] ?? AUTH_ISSUER_FORM_REFUSAL)
    : AUTH_ISSUER_FORM_REFUSAL;
  return err({ fieldError: { field, message }, values, status });
}
