import type { CfTokenPermission } from "./types";

/** The accounts a token reaches — GET lists each with its `id` and `name`. */
export const ACCOUNTS_PATH = "/accounts";

/** The user's account memberships — GET lists each with the account it grants; an account-scoped token is refused it. */
export const MEMBERSHIPS_PATH = "/memberships";

const acct = (accountId: string) => `/accounts/${encodeURIComponent(accountId)}`;

/** Worker script settings — GET returns metadata and bindings; PATCH takes a multipart body. */
export const workerSettings = (accountId: string, scriptName: string) =>
  `${acct(accountId)}/workers/scripts/${encodeURIComponent(scriptName)}/settings`;

/** The account's Worker scripts — GET lists each with its `id` (the script name) and `tag`. */
export const workerScripts = (accountId: string) => `${acct(accountId)}/workers/scripts`;

/** A Worker's Workers Builds settings, addressed by script tag — GET reads them; PATCH merges into them. */
export const workerBuildSettings = (accountId: string, tag: string) => `${acct(accountId)}/builds/workers/${encodeURIComponent(tag)}`;

/** A Worker's Workers Builds Previews — GET lists each with its branch and whether pushes build it. */
export const workerPreviews = (accountId: string, tag: string) => `${workerBuildSettings(accountId, tag)}/previews`;

/** One Workers Builds Preview — GET returns the build settings it currently uses. */
export const workerPreview = (accountId: string, tag: string, previewId: string) =>
  `${workerPreviews(accountId, tag)}/${encodeURIComponent(previewId)}`;

/** One Worker script — PUT uploads it as a multipart body of `metadata` and its modules. */
export const workerScript = (accountId: string, scriptName: string) => `${acct(accountId)}/workers/scripts/${encodeURIComponent(scriptName)}`;

/** A Worker's deployments, newest first — GET lists each with its `created_on` and the versions it splits traffic across. */
export const workerDeployments = (accountId: string, scriptName: string) => `${workerScript(accountId, scriptName)}/deployments`;

/** One version of a Worker — GET returns its bindings, a plain-text var with its text and a secret by name only. */
export const workerVersion = (accountId: string, scriptName: string, versionId: string) =>
  `${workerScript(accountId, scriptName)}/versions/${encodeURIComponent(versionId)}`;

/** Worker secrets — GET lists `{ name, type }`. Values are never returned. */
export const workerSecrets = (accountId: string, scriptName: string) => `${workerScript(accountId, scriptName)}/secrets`;

/** A Worker's secrets in bulk — PATCH merges a `{ secrets }` map in one version, `null` deleting a name. */
export const workerSecretsBulk = (accountId: string, scriptName: string) => `${workerScript(accountId, scriptName)}/secrets-bulk`;

/** A Worker's `workers.dev` route — POST turns it and its preview URLs on or off. */
export const workerSubdomain = (accountId: string, scriptName: string) => `${workerScript(accountId, scriptName)}/subdomain`;

export const hyperdriveConfigsPath = (accountId: string) => `${acct(accountId)}/hyperdrive/configs`;
export const vectorizeIndexesPath = (accountId: string) => `${acct(accountId)}/vectorize/v2/indexes`;
export const dispatchNamespacesPath = (accountId: string) => `${acct(accountId)}/workers/dispatch/namespaces`;
export const mtlsCertificatesPath = (accountId: string) => `${acct(accountId)}/mtls_certificates`;
export const pipelineStreamsPath = (accountId: string) => `${acct(accountId)}/pipelines/v1/streams`;
export const workflowsPath = (accountId: string) => `${acct(accountId)}/workflows`;
export const emailAddressesPath = (accountId: string) => `${acct(accountId)}/email/routing/addresses`;

/** The account's D1 databases — GET lists them; POST creates one. */
export const d1Path = (accountId: string) => `${acct(accountId)}/d1/database`;

/** One D1 database by UUID — the base of its query, export and time_travel operations. */
export const d1DatabasePath = (accountId: string, databaseId: string) => `${d1Path(accountId)}/${encodeURIComponent(databaseId)}`;

/** One R2 bucket's object lifecycle rules — GET reads them; PUT replaces the whole list. */
export const r2LifecyclePath = (accountId: string, bucket: string) => `${acct(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/lifecycle`;

/** One R2 bucket's objects — GET lists them a page at a time, by prefix and cursor. */
export const r2ObjectsPath = (accountId: string, bucket: string) => `${acct(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects`;

/** One R2 object, each `/`-separated segment of its key encoded — GET streams its body; PUT replaces it. */
export const r2ObjectPath = (accountId: string, bucket: string, key: string) =>
  `${r2ObjectsPath(accountId, bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`;

const zone = (zoneId: string) => `/zones/${encodeURIComponent(zoneId)}`;

/** The phase entry point ruleset for a zone — GET reads the latest version, PUT replaces it. */
export const zoneRulesetEntrypoint = (zoneId: string, phase: string) => `${zone(zoneId)}/rulesets/phases/${encodeURIComponent(phase)}/entrypoint`;

// `http_request_dynamic_redirect` is the first application-layer request phase and runs nine phases
// ahead of `http_request_firewall_custom`, so a terminating redirect answers before the WAF sees it.
/** The zone phases this tool writes. */
export const ZONE_PHASES = {
  /** Single Redirects. First application-layer request phase. */
  redirect: "http_request_dynamic_redirect",
  /** WAF custom rules. Runs after `ddos_l7`, before `http_ratelimit`. */
  firewall: "http_request_firewall_custom",
} as const;

// HTTP status is not a reliable discriminator here: an authentication failure arrives as 400 and a
// missing target as 404, so classification keys off the envelope `code` and treats status as a hint.
/** The Cloudflare error codes each failure class is recognized by. */
export const CF_ERROR_CODES = {
  /** The addressed object does not exist, or the path could not be routed to it. */
  notFound: [7000, 7003, 10009] as const,
  /** Credentials are missing, malformed, or lack the scope for this call. */
  auth: [9106, 9107, 9109, 10000] as const,
  /** The addressed Worker script does not exist yet. */
  workerMissing: [10007] as const,
  /** A secret write refused because the Worker's latest version is not the one fully deployed: a gradual deployment (10214) or an undeployed upload (10215). */
  versionNotDeployed: [10214, 10215] as const,
  /** The token cannot list memberships, as an account-scoped one cannot, so its accounts are read from `/accounts` alone. */
  membershipsInaccessible: [9106, 10000] as const,
} as const;

/** The API-token permission a Worker's settings and secrets need. */
export const WORKER_PERMISSION: CfTokenPermission = { name: "Workers Scripts", grants: "Read to report, Edit to change" };

/** The API-token permission the Workers Builds API needs, which the dashboard labels "Workers Builds Configuration". */
export const WORKERS_CI_PERMISSION: CfTokenPermission = {
  name: "Workers CI",
  grants: "Read to report, Write to change, on a user-scoped token — an account-scoped one is refused as invalid",
};

export const HYPERDRIVE_PERMISSION: CfTokenPermission = { name: "Hyperdrive", grants: "Read to report" };
export const VECTORIZE_PERMISSION: CfTokenPermission = { name: "Vectorize", grants: "Read to report" };
export const MTLS_PERMISSION: CfTokenPermission = {
  name: "SSL and Certificates",
  grants: "Read to report, granted on the account rather than a zone",
};
export const PIPELINES_PERMISSION: CfTokenPermission = { name: "Pipelines", grants: "Read to report" };
export const EMAIL_ADDRESSES_PERMISSION: CfTokenPermission = { name: "Email Routing Addresses", grants: "Read to report" };
export const KV_STORAGE_PERMISSION: CfTokenPermission = { name: "Workers KV Storage", grants: "Read to report, Edit to create or prune" };
export const D1_PERMISSION: CfTokenPermission = { name: "D1", grants: "Read to report, Edit to create or prune" };
export const R2_STORAGE_PERMISSION: CfTokenPermission = { name: "Workers R2 Storage", grants: "Read to report, Edit to create or prune" };
export const QUEUES_PERMISSION: CfTokenPermission = { name: "Queues", grants: "Read to report, Edit to create or prune" };

/** The API-token permission an R2 object read or write needs, as the dashboard names it. */
export const R2_PERMISSION = "Account → Workers R2 Storage → Edit";

/** The API-token permission a read of a Worker's secret names needs, as the dashboard names it. */
export const WORKERS_SCRIPTS_READ_PERMISSION = "Account → Workers Scripts → Read";

/** The API-token permission a write of a Worker's secrets needs, as the dashboard names it. */
export const WORKERS_SCRIPTS_EDIT_PERMISSION = "Account → Workers Scripts → Edit";

/** The API-token permissions the zone rules need, as the dashboard names them. */
export const ZONE_RULES_PERMISSION = "Zone → Zone WAF:Edit and Dynamic Redirect:Edit, plus Zone:Read";

/** The API-token permission a D1 write needs, as the dashboard names it. */
export const D1_WRITE_PERMISSION = "Account → D1 → Edit";
