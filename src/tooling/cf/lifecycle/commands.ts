import { resolve } from "node:path";
import process from "node:process";

import { createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import type { CliContext } from "../../cli/types";
import { createCfClient } from "../api/client";
import { R2_PERMISSION, r2LifecyclePath } from "../api/endpoints";
import { readR2Jurisdiction, withR2Jurisdiction } from "../api/jurisdiction";
import { CF_OPERATIONS } from "../api/operations";
import type { CfClient } from "../api/types";
import { resolveCfAuth } from "../auth";
import { locateWranglerConfig } from "../config/locate";
import { loadWranglerConfig } from "../config/parse";
import type { R2BucketConfig } from "../types";
import { desiredLifecycleRule, planLifecycle, readLifecycleRetention } from "./plan";
import type { LifecycleBucket, LifecyclePlan, LifecycleRetention, R2LifecycleCondition, R2LifecycleRule } from "./types";

/** The bucket a `--bucket` names, with its declared jurisdiction: the `r2_buckets` entry bound or named so, a binding first, else a bucket of that name. @internal */
export function resolveLifecycleBucket(buckets: readonly R2BucketConfig[] | undefined, named: string): LifecycleBucket {
  const bound = buckets?.find((bucket) => bucket.binding === named);
  const holders = bound === undefined ? (buckets ?? []).filter((bucket) => bucket.bucket_name === named) : [bound];
  if (new Set(holders.map((bucket) => readR2Jurisdiction(bucket.jurisdiction))).size > 1) {
    const bindings = holders.map((bucket) => bucket.binding).join(" and ");
    throw new CliError("invalid-args", `${bindings} declare a bucket named ${named} in different jurisdictions; name the binding with --bucket`);
  }
  const jurisdiction = readR2Jurisdiction(holders[0]?.jurisdiction);
  return { name: bound?.bucket_name ?? named, ...(jurisdiction === undefined ? {} : { jurisdiction }) };
}

/** Reads a bucket's lifecycle rules, plans forge's rule into them, and writes the whole list back when `commit` asks and they differ. @internal */
export async function syncLifecycle(
  client: CfClient,
  accountId: string,
  bucket: string,
  retention: LifecycleRetention,
  commit: boolean,
): Promise<{ plan: LifecyclePlan; written: boolean }> {
  const path = r2LifecyclePath(accountId, bucket);
  const read = await client.get(path, CF_OPERATIONS.getR2Lifecycle);
  if (!read.ok) throw new CliError("external", `reading ${bucket}'s lifecycle rules failed: ${read.error.message}`, { cause: read.error });
  const plan = planLifecycle(bucket, read.data.rules as R2LifecycleRule[], desiredLifecycleRule(retention));
  if (!commit || plan.action === "in-sync") return { plan, written: false };
  const written = await client.put(path, { rules: plan.rules }, CF_OPERATIONS.putR2Lifecycle);
  if (!written.ok) throw new CliError("external", `writing ${bucket}'s lifecycle rules failed: ${written.error.message}`, { cause: written.error });
  return { plan, written: true };
}

function describeCondition(condition: R2LifecycleCondition): string {
  if (condition.type === "Age" && typeof condition.maxAge === "number") return `after ${condition.maxAge / 86_400} days`;
  if (condition.type === "Date" && typeof condition.date === "string") return `on ${condition.date}`;
  return `on a ${JSON.stringify(condition.type)} condition`;
}

function describe(rule: R2LifecycleRule | null): string {
  if (rule === null) return "none";
  const parts = [
    ...(rule.storageClassTransitions ?? []).map(
      (transition) =>
        `${transition.storageClass === "InfrequentAccess" ? "Infrequent Access" : transition.storageClass} ${describeCondition(transition.condition)}`,
    ),
    ...(rule.deleteObjectsTransition === undefined ? [] : [`expire ${describeCondition(rule.deleteObjectsTransition.condition)}`]),
  ];
  return `${parts.join(", ") || "no transition"}${rule.enabled ? "" : " (disabled)"}`;
}

/** The lines a lifecycle sync prints: the rule as it is and as forge wants it, and what the run did. @internal */
export function describeLifecycle(plan: LifecyclePlan, written: boolean): string[] {
  const outcome = written ? (plan.action === "would-create" ? "created" : "updated") : plan.action;
  return [
    `${outcome} — ${plan.bucket}: rule ${plan.rule.id} on ${plan.rule.conditions.prefix || "every object"}`,
    `  now:    ${describe(plan.before)}`,
    `  wanted: ${describe(plan.rule)}`,
    ...(plan.action !== "in-sync" && !written ? ["  read-only; --commit writes the bucket's lifecycle rules, every other rule kept"] : []),
  ];
}

/** The `forge cf sync lifecycle` subcommand: expire or move a bucket's backups by age, through R2's own lifecycle rules. @internal */
export function createSyncLifecycleCommand() {
  return createCommand({
    name: "lifecycle",
    description: "Reconcile the R2 lifecycle rule that expires a backup prefix and moves it to Infrequent Access by age",
    flags: {
      config: {
        type: "string" as const,
        short: "c",
        description: "Path to the wrangler config. Defaults to wrangler.json, else wrangler.jsonc, as wrangler reads",
      },
      bucket: { type: "string" as const, required: true, description: "The r2_buckets binding, or the bucket's name" },
      prefix: { type: "string" as const, description: "The key prefix the rule covers. Defaults to d1-backups" },
      "expire-days": {
        type: "string" as const,
        description: "Delete an object this many days after it was written. Its --commit is refused in a workspace (IS_SANDBOX=1)",
      },
      "ia-days": { type: "string" as const, description: "Move an object to Infrequent Access this many days after it was written" },
      commit: { type: "boolean" as const, description: "Write the rule. Without this flag nothing is written" },
      json: { type: "boolean" as const, description: "Print the plan as JSON" },
    },
    run: async (_args, flags, ctx?: CliContext) => {
      const retention = readLifecycleRetention(flags);
      if (flags.commit === true && retention.expireAfterDays !== null && process.env.IS_SANDBOX === "1") {
        throw new CliError(
          "invalid-args",
          "an expiry deletes the objects it covers, which is done on the host, never in a workspace (IS_SANDBOX=1); nothing was sent: run it there",
        );
      }
      const config = loadWranglerConfig(resolve(locateWranglerConfig(process.cwd(), flags.config))).config;
      const { name: bucket, jurisdiction } = resolveLifecycleBucket(config.r2_buckets, flags.bucket);
      const auth = await resolveCfAuth({ env: process.env, scope: R2_PERMISSION, accountId: config.account_id });
      const client = createCfClient(auth, withR2Jurisdiction(globalThis.fetch, jurisdiction));
      const { plan, written } = await syncLifecycle(client, auth.accountId, bucket, retention, flags.commit === true);
      const print = (line: string) => (ctx?.io === undefined ? console.log(line) : ctx.io.stdout(line));
      if (flags.json === true) print(JSON.stringify({ bucket, action: plan.action, written, rule: plan.rule, before: plan.before }));
      else for (const line of describeLifecycle(plan, written)) print(line);
    },
  });
}
