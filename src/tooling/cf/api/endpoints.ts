import { CliError } from "../../cli/errors";
import type { CfTokenPermission } from "./types";

/** The accounts a token reaches — GET lists each with its `id` and `name`. @internal */
export const ACCOUNTS_PATH = "/accounts";

/** The user's account memberships — GET lists each with the account it grants; an account-scoped token is refused it. @internal */
export const MEMBERSHIPS_PATH = "/memberships";

/** What a D1 database id may be: the UUID wrangler and the REST API address a database by. @internal */
export const D1_DATABASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DOT_SEGMENT = new Set(["", ".", ".."]);

function encodePathSegment(value: string, what = "a path segment"): string {
  if (DOT_SEGMENT.has(value))
    throw new CliError("invalid-args", `${JSON.stringify(value)} is not ${what} this tool addresses — it is empty, . or ..`);
  return encodeURIComponent(value);
}

const acct = (accountId: string) => `/accounts/${encodePathSegment(accountId, "an account id")}`;

/** Worker script settings — GET returns metadata and bindings; PATCH takes a multipart body. @internal */
export const workerSettings = (accountId: string, scriptName: string) =>
  `${acct(accountId)}/workers/scripts/${encodePathSegment(scriptName)}/settings`;

/** The account's Worker scripts — GET lists each with its `id` (the script name) and `tag`. @internal */
export const workerScripts = (accountId: string) => `${acct(accountId)}/workers/scripts`;

/** A Worker's Workers Builds settings, addressed by script tag — GET reads them; PATCH merges into them. @internal */
export const workerBuildSettings = (accountId: string, tag: string) => `${acct(accountId)}/builds/workers/${encodePathSegment(tag)}`;

/** A Worker's Workers Builds Previews — GET lists each with its branch and whether pushes build it. @internal */
export const workerPreviews = (accountId: string, tag: string) => `${workerBuildSettings(accountId, tag)}/previews`;

/** One Workers Builds Preview — GET returns the build settings it currently uses. @internal */
export const workerPreview = (accountId: string, tag: string, previewId: string) =>
  `${workerPreviews(accountId, tag)}/${encodePathSegment(previewId)}`;

/** One Worker script — PUT uploads it as a multipart body of `metadata` and its modules. @internal */
export const workerScript = (accountId: string, scriptName: string) => `${acct(accountId)}/workers/scripts/${encodePathSegment(scriptName)}`;

/** A Worker's deployments, newest first — GET lists each with its `created_on` and the versions it splits traffic across. @internal */
export const workerDeployments = (accountId: string, scriptName: string) => `${workerScript(accountId, scriptName)}/deployments`;

/** One version of a Worker — GET returns its bindings, a plain-text var with its text and a secret by name only. @internal */
export const workerVersion = (accountId: string, scriptName: string, versionId: string) =>
  `${workerScript(accountId, scriptName)}/versions/${encodePathSegment(versionId)}`;

/** Worker secrets — GET lists `{ name, type }`, never a value. @internal */
export const workerSecrets = (accountId: string, scriptName: string) => `${workerScript(accountId, scriptName)}/secrets`;

/** A Worker's secrets in bulk — PATCH merges a `{ secrets }` map in one version, `null` deleting a name. @internal */
export const workerSecretsBulk = (accountId: string, scriptName: string) => `${workerScript(accountId, scriptName)}/secrets-bulk`;

/** A Worker's `workers.dev` route — POST turns it and its preview URLs on or off. @internal */
export const workerSubdomain = (accountId: string, scriptName: string) => `${workerScript(accountId, scriptName)}/subdomain`;

/** The account's Hyperdrive configs — GET lists them. @internal */
export const hyperdriveConfigsPath = (accountId: string) => `${acct(accountId)}/hyperdrive/configs`;
/** The account's Vectorize indexes — GET lists them. @internal */
export const vectorizeIndexesPath = (accountId: string) => `${acct(accountId)}/vectorize/v2/indexes`;
/** The account's Workers for Platforms dispatch namespaces — GET lists them. @internal */
export const dispatchNamespacesPath = (accountId: string) => `${acct(accountId)}/workers/dispatch/namespaces`;
/** The account's mTLS certificates — GET lists them. @internal */
export const mtlsCertificatesPath = (accountId: string) => `${acct(accountId)}/mtls_certificates`;
/** The account's Pipelines streams — GET lists them. @internal */
export const pipelineStreamsPath = (accountId: string) => `${acct(accountId)}/pipelines/v1/streams`;
/** The account's workflows — GET lists them. @internal */
export const workflowsPath = (accountId: string) => `${acct(accountId)}/workflows`;
/** The account's Email Routing destination addresses — GET lists them. @internal */
export const emailAddressesPath = (accountId: string) => `${acct(accountId)}/email/routing/addresses`;

/** The account's D1 databases — GET lists them; POST creates one. @internal */
export const d1Path = (accountId: string) => `${acct(accountId)}/d1/database`;

/** One D1 database by UUID — the base of its query, export and time_travel operations. @internal */
export const d1DatabasePath = (accountId: string, databaseId: string) => `${d1Path(accountId)}/${encodePathSegment(databaseId)}`;

/** The account's KV namespaces — GET lists them; POST creates one. @internal */
export const kvNamespacesPath = (accountId: string) => `${acct(accountId)}/storage/kv/namespaces`;

/** One KV namespace by id — DELETE removes it. @internal */
export const kvNamespacePath = (accountId: string, namespaceId: string) => `${kvNamespacesPath(accountId)}/${encodePathSegment(namespaceId)}`;

/** The account's queues — GET lists them; POST creates one. @internal */
export const queuesPath = (accountId: string) => `${acct(accountId)}/queues`;

/** One queue by id — DELETE removes it. @internal */
export const queuePath = (accountId: string, queueId: string) => `${queuesPath(accountId)}/${encodePathSegment(queueId)}`;

/** The account's R2 buckets — GET lists them; POST creates one. @internal */
export const r2BucketsPath = (accountId: string) => `${acct(accountId)}/r2/buckets`;

/** One R2 bucket by name — DELETE removes it. @internal */
export const r2BucketPath = (accountId: string, bucket: string) => `${r2BucketsPath(accountId)}/${encodePathSegment(bucket)}`;

/** One R2 bucket's object lifecycle rules — GET reads them; PUT replaces the whole list. @internal */
export const r2LifecyclePath = (accountId: string, bucket: string) => `${r2BucketPath(accountId, bucket)}/lifecycle`;

/** One R2 bucket's objects — GET lists them a page at a time, by prefix and cursor. @internal */
export const r2ObjectsPath = (accountId: string, bucket: string) => `${r2BucketPath(accountId, bucket)}/objects`;

/** One R2 object, each `/`-separated segment of its key encoded and an empty, `.` or `..` one refused — GET streams its body; PUT replaces it. @internal */
export function r2ObjectPath(accountId: string, bucket: string, key: string): string {
  const segments = key.split("/");
  if (segments.some((segment) => DOT_SEGMENT.has(segment))) {
    throw new CliError("invalid-args", `${key} is not an object key this tool addresses — a key holds no empty, . or .. segment`);
  }
  return `${r2ObjectsPath(accountId, bucket)}/${segments.map((segment) => encodePathSegment(segment)).join("/")}`;
}

const zone = (zoneId: string) => `/zones/${encodePathSegment(zoneId)}`;

/** The phase entry point ruleset for a zone — GET reads the latest version, PUT replaces it. @internal */
export const zoneRulesetEntrypoint = (zoneId: string, phase: string) => `${zone(zoneId)}/rulesets/phases/${encodePathSegment(phase)}/entrypoint`;

/** The zone phases this tool writes. @internal */
export const ZONE_PHASES = { redirect: "http_request_dynamic_redirect", firewall: "http_request_firewall_custom" } as const;

/** The Cloudflare error codes each failure class is recognized by. @internal */
export const CF_ERROR_CODES = {
  /** The addressed object does not exist, or the path could not be routed to it. */
  notFound: [7000, 7003, 10009] as const,
  /** Credentials are missing, malformed, or lack the scope for this call. */
  auth: [9106, 9107, 9109, 10000] as const,
  workerMissing: [10007] as const,
  /** A secret write refused because the Worker's latest version is not the one fully deployed: a gradual deployment (10214) or an undeployed upload (10215). */
  versionNotDeployed: [10214, 10215] as const,
  /** The token cannot list memberships, so its accounts are read from `/accounts` alone. */
  membershipsInaccessible: [9106, 10000] as const,
} as const;

/** The API-token permission a Worker's settings and secrets need. @internal */
export const WORKER_PERMISSION: CfTokenPermission = { name: "Workers Scripts", grants: "Read to report, Edit to change" };

/** The API-token permission the Workers Builds API needs, which the dashboard labels "Workers Builds Configuration". @internal */
export const WORKERS_CI_PERMISSION: CfTokenPermission = {
  name: "Workers CI",
  grants: "Read to report, Write to change, on a user-scoped token — an account-scoped one is refused as invalid",
};

/** The API-token permission a read of the account's Hyperdrive configs needs. @internal */
export const HYPERDRIVE_PERMISSION: CfTokenPermission = { name: "Hyperdrive", grants: "Read to report" };
/** The API-token permission a read of the account's Vectorize indexes needs. @internal */
export const VECTORIZE_PERMISSION: CfTokenPermission = { name: "Vectorize", grants: "Read to report" };
/** The API-token permission a read of the account's mTLS certificates needs. @internal */
export const MTLS_PERMISSION: CfTokenPermission = {
  name: "SSL and Certificates",
  grants: "Read to report, granted on the account rather than a zone",
};
/** The API-token permission a read of the account's Pipelines streams needs. @internal */
export const PIPELINES_PERMISSION: CfTokenPermission = { name: "Pipelines", grants: "Read to report" };
/** The API-token permission a read of the account's Email Routing addresses needs. @internal */
export const EMAIL_ADDRESSES_PERMISSION: CfTokenPermission = { name: "Email Routing Addresses", grants: "Read to report" };
/** The API-token permission listing, creating and pruning KV namespaces needs. @internal */
export const KV_STORAGE_PERMISSION: CfTokenPermission = { name: "Workers KV Storage", grants: "Read to report, Edit to create or prune" };
/** The API-token permission listing, creating and pruning D1 databases needs. @internal */
export const D1_PERMISSION: CfTokenPermission = { name: "D1", grants: "Read to report, Edit to create or prune" };
/** The API-token permission listing, creating and pruning R2 buckets needs. @internal */
export const R2_STORAGE_PERMISSION: CfTokenPermission = { name: "Workers R2 Storage", grants: "Read to report, Edit to create or prune" };
/** The API-token permission listing, creating and pruning queues needs. @internal */
export const QUEUES_PERMISSION: CfTokenPermission = { name: "Queues", grants: "Read to report, Edit to create or prune" };

/** The API-token permission an R2 object read or write needs, as the dashboard names it. @internal */
export const R2_PERMISSION = `Account → ${R2_STORAGE_PERMISSION.name} → Edit`;

/** The API-token permission a read of a Worker's secret names needs, as the dashboard names it. @internal */
export const WORKERS_SCRIPTS_READ_PERMISSION = `Account → ${WORKER_PERMISSION.name} → Read`;

/** The API-token permission a write of a Worker's secrets needs, as the dashboard names it. @internal */
export const WORKERS_SCRIPTS_EDIT_PERMISSION = `Account → ${WORKER_PERMISSION.name} → Edit`;

/** The account-level permission both zone phases need, which zone-level scopes alone do not cover, as the dashboard names it. @internal */
export const ACCOUNT_RULESETS_PERMISSION = "Account → Account Rulesets → Edit";

/** The zone permission each zone phase needs beside {@link ACCOUNT_RULESETS_PERMISSION}, as the dashboard names it. @internal */
export const ZONE_PHASE_PERMISSIONS: Readonly<Record<(typeof ZONE_PHASES)[keyof typeof ZONE_PHASES], string>> = {
  [ZONE_PHASES.firewall]: "Zone → Zone WAF → Edit",
  [ZONE_PHASES.redirect]: "Zone → Dynamic Redirect → Edit",
};

/** The zone permission that reads the zone, though not its rulesets, as the dashboard names it. @internal */
export const ZONE_READ_PERMISSION = "Zone → Zone → Read";

/** Every API-token permission the zone rules need, as the dashboard names them. @internal */
export const ZONE_RULES_PERMISSION = [ACCOUNT_RULESETS_PERMISSION, ...Object.values(ZONE_PHASE_PERMISSIONS), ZONE_READ_PERMISSION].join(", ");

/** The API-token permission a D1 write needs, as the dashboard names it. @internal */
export const D1_WRITE_PERMISSION = `Account → ${D1_PERMISSION.name} → Edit`;
