import { v } from "../../../validation/validation";
import { jsonTable } from "../schema";
import type { CfListOperation, CfOperation } from "./types";

const count = v.exactOptional(v.number());

/** The schema of the envelope every Cloudflare API reply wraps its result, errors and paging in. @internal */
export const cfEnvelope = v.object({
  success: v.boolean(),
  errors: v.optional(v.array(v.object({ code: v.exactOptional(v.number()), message: v.string() })), []),
  result: v.unknown(),
  result_info: v.nullish(
    jsonTable(
      v.object({
        page: count,
        per_page: count,
        count,
        total_count: count,
        total_pages: count,
        cursor: v.nullish(v.string()),
        is_truncated: v.exactOptional(v.boolean()),
      }),
    ),
  ),
});

const account = v.object({ id: v.string(), name: v.string() });

// 50 is the most either endpoint returns on one page.
const ACCOUNT_PAGE = 50;

const kvNamespace = v.object({ id: v.string(), title: v.string() });

const d1Database = v.object({ uuid: v.string(), name: v.string() });

// A jurisdiction is read as text, so one D1 adds later still reaches a restore rather than failing the read.
const d1DatabaseDetail = v.object({ ...d1Database.entries, jurisdiction: v.exactOptional(v.nullable(v.string())) });

const queue = v.object({ queue_id: v.string(), queue_name: v.string() });

const binding = v.object({
  type: v.string(),
  name: v.string(),
  text: v.exactOptional(v.string()),
  json: v.exactOptional(v.unknown()),
  namespace_id: v.exactOptional(v.string()),
  simple: v.exactOptional(jsonTable(v.object({ limit: v.exactOptional(v.number()), period: v.exactOptional(v.number()) }))),
});

const deployment = v.object({
  id: v.string(),
  created_on: v.string(),
  versions: v.array(v.object({ version_id: v.string(), percentage: v.number() })),
});

// Loose so `--json` keeps the `id`, `version` and `ref` Cloudflare assigns to each rule.
const zoneRule = v.looseObject({
  id: v.exactOptional(v.string()),
  ref: v.exactOptional(v.string()),
  action: v.string(),
  expression: v.string(),
  description: v.optional(v.string(), ""),
  enabled: v.boolean(),
  action_parameters: v.exactOptional(v.record(v.string(), v.unknown())),
});

const ZONE_ENTRYPOINT = "/zones/{zone_id}/rulesets/phases/{ruleset_phase}/entrypoint";

const D1_DATABASE = "/accounts/{account_id}/d1/database/{database_id}";

const d1Export = v.variant("status", [
  v.object({ status: v.literal("active"), at_bookmark: v.string() }),
  v.object({
    status: v.literal("complete"),
    at_bookmark: v.optional(v.string()),
    result: v.object({ filename: v.string(), signed_url: v.string() }),
  }),
  v.object({ status: v.literal("error"), error: v.optional(v.string(), "") }),
]);

const d1Import = v.looseObject({
  success: v.optional(v.boolean(), true),
  status: v.optional(v.string()),
  at_bookmark: v.optional(v.string()),
  upload_url: v.optional(v.string()),
  filename: v.optional(v.string()),
  error: v.optional(v.string()),
  errors: v.optional(v.array(v.string()), []),
  result: v.optional(v.looseObject({ num_queries: v.optional(v.number()), final_bookmark: v.optional(v.string()) })),
});

const d1Statement = jsonTable(
  v.object({ results: v.optional(v.array(v.record(v.string(), v.unknown())), []), success: v.optional(v.boolean(), true) }),
);

const buildVariable = v.object({ value: v.nullish(v.string()), is_secret: v.optional(v.boolean(), false) });

const buildScope = jsonTable(
  v.object({ environment_variables: v.nullish(jsonTable(v.record(v.string(), buildVariable))), deploy_command: v.nullish(v.string()) }),
);

const previewSummary = jsonTable(v.object({ preview_id: v.string(), branch: v.string(), auto_build: v.optional(v.boolean(), true) }));

const BUILD_SETTINGS = "/accounts/{account_id}/builds/workers/{external_script_id}";

/** Each Cloudflare REST operation forge calls, named and paired with the schema its result must satisfy. @internal */
export const CF_OPERATIONS = {
  listAccounts: { name: "GET /accounts", paging: "page", perPage: ACCOUNT_PAGE, idempotent: true, result: v.array(account) },
  listMemberships: { name: "GET /memberships", paging: "page", perPage: ACCOUNT_PAGE, idempotent: true, result: v.array(v.object({ account })) },
  listKvNamespaces: { name: "GET /accounts/{account_id}/storage/kv/namespaces", idempotent: true, paging: "page", result: v.array(kvNamespace) },
  createKvNamespace: { name: "POST /accounts/{account_id}/storage/kv/namespaces", result: kvNamespace },
  deleteKvNamespace: { name: "DELETE /accounts/{account_id}/storage/kv/namespaces/{namespace_id}", result: v.unknown() },
  listD1Databases: { name: "GET /accounts/{account_id}/d1/database", idempotent: true, paging: "page", result: v.array(d1Database) },
  createD1Database: { name: "POST /accounts/{account_id}/d1/database", result: d1Database },
  deleteD1Database: { name: `DELETE ${D1_DATABASE}`, result: v.unknown() },
  getD1Database: { name: `GET ${D1_DATABASE}`, result: d1DatabaseDetail, idempotent: true },
  startD1Export: { name: `POST ${D1_DATABASE}/export`, result: d1Export },
  pollD1Export: { name: `POST ${D1_DATABASE}/export`, result: d1Export, idempotent: true },
  importD1Database: { name: `POST ${D1_DATABASE}/import`, result: d1Import },
  pollD1Import: { name: `POST ${D1_DATABASE}/import`, result: d1Import, idempotent: true },
  queryD1Database: { name: `POST ${D1_DATABASE}/query`, result: v.array(d1Statement) },
  readD1Database: { name: `POST ${D1_DATABASE}/query`, result: v.array(d1Statement), idempotent: true },
  getD1Bookmark: { name: `GET ${D1_DATABASE}/time_travel/bookmark`, result: jsonTable(v.object({ bookmark: v.string() })), idempotent: true },
  restoreD1Bookmark: {
    name: `POST ${D1_DATABASE}/time_travel/restore`,
    result: jsonTable(v.object({ bookmark: v.exactOptional(v.string()), previous_bookmark: v.exactOptional(v.string()) })),
  },
  listR2Buckets: {
    name: "GET /accounts/{account_id}/r2/buckets",
    idempotent: true,
    paging: "cursor",
    result: v.pipe(
      jsonTable(v.object({ buckets: v.optional(v.array(v.object({ name: v.string() })), []) })),
      v.transform((r) => r.buckets),
    ),
  },
  getR2Lifecycle: {
    name: "GET /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle",
    result: jsonTable(
      v.object({
        rules: v.optional(
          v.array(
            v.looseObject({
              id: v.string(),
              enabled: v.boolean(),
              conditions: v.looseObject({ prefix: v.string() }),
              deleteObjectsTransition: v.optional(v.looseObject({ condition: v.looseObject({ type: v.string() }) })),
              storageClassTransitions: v.optional(
                v.array(v.looseObject({ condition: v.looseObject({ type: v.string() }), storageClass: v.string() })),
              ),
            }),
          ),
          [],
        ),
      }),
    ),
    idempotent: true,
  },
  listR2Objects: {
    name: "GET /accounts/{account_id}/r2/buckets/{bucket_name}/objects",
    result: v.array(v.object({ key: v.string(), size: v.number() })),
    idempotent: true,
  },
  getR2Object: { name: "GET /accounts/{account_id}/r2/buckets/{bucket_name}/objects/{object_key}", result: v.unknown(), idempotent: true },
  putR2Object: { name: "PUT /accounts/{account_id}/r2/buckets/{bucket_name}/objects/{object_key}", result: v.unknown() },
  putR2Lifecycle: { name: "PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle", result: v.unknown() },
  createR2Bucket: { name: "POST /accounts/{account_id}/r2/buckets", result: v.unknown() },
  deleteR2Bucket: { name: "DELETE /accounts/{account_id}/r2/buckets/{bucket_name}", result: v.unknown() },
  listQueues: { name: "GET /accounts/{account_id}/queues", idempotent: true, paging: "page", result: v.array(queue) },
  createQueue: { name: "POST /accounts/{account_id}/queues", result: queue },
  deleteQueue: { name: "DELETE /accounts/{account_id}/queues/{queue_id}", result: v.unknown() },
  getWorkerSettings: {
    name: "GET /accounts/{account_id}/workers/scripts/{script_name}/settings",
    idempotent: true,
    result: jsonTable(v.object({ bindings: v.optional(v.array(binding), []) })),
  },
  listWorkerDeployments: {
    name: "GET /accounts/{account_id}/workers/scripts/{script_name}/deployments",
    paging: "page",
    idempotent: true,
    result: v.pipe(
      jsonTable(v.object({ deployments: v.optional(v.array(deployment), []) })),
      v.transform((r) => r.deployments),
    ),
  },
  getWorkerVersion: {
    name: "GET /accounts/{account_id}/workers/scripts/{script_name}/versions/{version_id}",
    idempotent: true,
    result: jsonTable(v.object({ id: v.string(), resources: jsonTable(v.object({ bindings: v.optional(v.array(binding), []) })) })),
  },
  listWorkerSecrets: {
    name: "GET /accounts/{account_id}/workers/scripts/{script_name}/secrets",
    idempotent: true,
    result: v.array(v.object({ name: v.string() })),
  },
  patchWorkerSecretsBulk: {
    name: "PATCH /accounts/{account_id}/workers/scripts/{script_name}/secrets-bulk",
    result: v.unknown(),
    contentType: "application/merge-patch+json",
  },
  putWorkerScript: { name: "PUT /accounts/{account_id}/workers/scripts/{script_name}", result: v.unknown() },
  postWorkerSubdomain: { name: "POST /accounts/{account_id}/workers/scripts/{script_name}/subdomain", result: v.unknown() },
  listWorkerScripts: {
    name: "GET /accounts/{account_id}/workers/scripts",
    idempotent: true,
    result: v.array(v.object({ id: v.string(), tag: v.string() })),
  },
  getWorkerBuildSettings: {
    name: `GET ${BUILD_SETTINGS}`,
    idempotent: true,
    result: jsonTable(
      v.object({
        git_repository: v.nullish(jsonTable(v.object({ branch: v.nullish(v.string()) }))),
        production_settings: v.nullish(buildScope),
        previews_base_config: v.nullish(buildScope),
        previews_enabled: v.optional(v.boolean(), false),
      }),
    ),
  },
  listWorkerPreviews: { name: `GET ${BUILD_SETTINGS}/previews`, idempotent: true, paging: "page", result: v.array(previewSummary) },
  getWorkerPreview: {
    name: `GET ${BUILD_SETTINGS}/previews/{preview_id}`,
    idempotent: true,
    result: jsonTable(v.object({ settings: v.nullish(buildScope) })),
  },
  patchWorkerBuildSettings: { name: `PATCH ${BUILD_SETTINGS}`, result: v.unknown() },
  getZoneEntrypointRuleset: {
    name: `GET ${ZONE_ENTRYPOINT}`,
    idempotent: true,
    result: jsonTable(v.object({ description: v.exactOptional(v.string()), rules: v.optional(v.array(zoneRule), []) })),
  },
  putZoneEntrypointRuleset: { name: `PUT ${ZONE_ENTRYPOINT}`, result: v.unknown() },
  listHyperdriveConfigs: {
    name: "GET /accounts/{account_id}/hyperdrive/configs",
    idempotent: true,
    paging: "page",
    result: v.array(v.object({ id: v.string(), name: v.string() })),
  },
  listVectorizeIndexes: {
    name: "GET /accounts/{account_id}/vectorize/v2/indexes",
    idempotent: true,
    paging: "page",
    result: v.array(v.object({ name: v.string() })),
  },
  listDispatchNamespaces: {
    name: "GET /accounts/{account_id}/workers/dispatch/namespaces",
    idempotent: true,
    paging: "page",
    result: v.array(v.object({ namespace_id: v.string(), namespace_name: v.string() })),
  },
  listMtlsCertificates: {
    name: "GET /accounts/{account_id}/mtls_certificates",
    idempotent: true,
    paging: "page",
    result: v.array(v.object({ id: v.string(), name: v.nullish(v.string()) })),
  },
  listPipelineStreams: {
    name: "GET /accounts/{account_id}/pipelines/v1/streams",
    idempotent: true,
    paging: "page",
    result: v.array(v.object({ id: v.string(), name: v.string() })),
  },
  listWorkflows: {
    name: "GET /accounts/{account_id}/workflows",
    idempotent: true,
    paging: "page",
    result: v.array(v.object({ id: v.string(), name: v.string() })),
  },
  listEmailAddresses: {
    name: "GET /accounts/{account_id}/email/routing/addresses",
    idempotent: true,
    paging: "page",
    perPage: 50,
    result: v.array(v.object({ email: v.string(), verified: v.nullish(v.string()) })),
  },
} satisfies Record<string, CfOperation<unknown> | CfListOperation<unknown>>;
