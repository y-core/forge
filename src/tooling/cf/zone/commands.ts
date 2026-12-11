import { existsSync } from "node:fs";
import { resolve } from "node:path";
import process, { env } from "node:process";

import { defineSiteConfig, resolveSiteConfig } from "../../../site/config";
import { SITE_FILES } from "../../../site/robots";
import type { SiteConfig } from "../../../site/types";
import { buildAllowRule, buildRedirectRule } from "../../../site/zone";
import { createCommand } from "../../cli/command";
import { configExportName, loadConfigModule } from "../../cli/config-module";
import { CliError } from "../../cli/errors";
import type { CliContext, LoadedConfigModule } from "../../cli/types";
import { stylePlain } from "../../term/color";
import { renderSections } from "../../term/table";
import type { Colorize } from "../../term/types";
import type { TableRow, TableSection } from "../../term/types";
import { createCfClient } from "../api/client";
import { ZONE_PHASES, ZONE_RULES_PERMISSION, zoneRulesetEntrypoint } from "../api/endpoints";
import { classifyCfError } from "../api/errors";
import { CF_OPERATIONS } from "../api/operations";
import type { CfApiClientError } from "../api/types";
import { readCfApiToken } from "../auth";
import { findWranglerConfig } from "../config/locate";
import { loadWranglerConfig } from "../config/parse";
import type { JudgedRemoteDeps } from "../dev/types";
import type { WranglerConfig } from "../types";
import { committedAction, planPhaseRules, ZONE_RULE_REFS } from "./plan";
import { checkWorkerRoutes } from "./routes";
import type { PhasePlan, RouteFinding, RouteReport, ZoneCommandDeps, ZoneReport, ZoneRuleAction, ZoneRun } from "./types";

const PHASE_PERMISSIONS: Record<string, string> = {
  http_request_firewall_custom: "Zone → Zone WAF: Edit",
  http_request_dynamic_redirect: "Zone → Dynamic Redirect: Edit",
};

/** The site config `forge cf sync zone` reads when `--config` names none. @internal */
export const SITE_CONFIG_DEFAULT = "config/site.config.ts";

const ZONE_FLAGS = {
  config: { type: "string" as const, short: "c", description: "Path to the site config", default: SITE_CONFIG_DEFAULT },
  wrangler: {
    type: "string" as const,
    description:
      "Path to the wrangler config whose top-level routes are checked against the site config's hosts, wrangler.json else wrangler.jsonc by default. Report-only; never changes the exit code",
  },
  commit: {
    type: "boolean" as const,
    description: "Write forge's rules into the entry point rulesets. Without this flag nothing is written anywhere",
  },
  check: { type: "boolean" as const, description: "Exit non-zero when forge's rules in the zone are out of step with the config. For CI" },
  json: { type: "boolean" as const, description: "Print the run as a JSON document instead of a table. The only thing written to stdout" },
  "zone-id": { type: "string" as const, description: "Cloudflare zone ID. Prefer the CLOUDFLARE_ZONE_ID environment variable" },
};

type LooseFlags = Record<string, string | string[] | boolean | undefined>;

const ROUTE_FINDING_LABELS: Record<RouteFinding["kind"], string> = {
  "undeclared-host": "host not in the site config",
  "origin-unrouted": "the site origin, and no route serves it",
};

/** Loads the site config module and validates it. @internal */
export async function loadSiteConfigModule(root: string, configPath: string): Promise<ReturnType<typeof resolveSiteConfig>> {
  let loaded: LoadedConfigModule<SiteConfig> | undefined;
  try {
    loaded = await loadConfigModule<SiteConfig>({
      root,
      path: configPath,
      explicit: true,
      what: "site config",
      exportName: configExportName(defineSiteConfig.name),
    });
  } catch (error) {
    throw new CliError("invalid-args", `Could not load site config \`${configPath}\`: ${(error as Error).message}`);
  }
  if (loaded === undefined) throw new CliError("invalid-args", `No site config at \`${configPath}\``);
  return resolveSiteConfig(loaded.value);
}

/** The rules each phase should hold, derived from the config alone, each carrying forge's `ref`. @internal */
export function planZoneRules(config: ReturnType<typeof resolveSiteConfig>): Array<Pick<PhasePlan, "name" | "phase" | "desired">> {
  const { zone } = config;
  if (zone === null) throw new CliError("invalid-args", "The site config declares no `zone` block — nothing to reconcile.");

  const allow = zone.allow;
  const redirect = zone.redirect;
  // The redirect phase runs ahead of the WAF phase, so a redirected host never meets the apex-only allow rule.
  const allowRule = allow
    ? buildAllowRule(
        { apex: zone.apex, paths: allow.paths, prefixes: allow.prefixes ?? [], files: [...(allow.files ?? []), ...SITE_FILES] },
        { action: allow.action, ...(allow.description !== undefined ? { description: allow.description } : {}) },
      )
    : null;
  const redirectRule = redirect
    ? buildRedirectRule({ from: redirect.from, apex: zone.apex, ...(redirect.statusCode !== undefined ? { statusCode: redirect.statusCode } : {}) })
    : null;

  return [
    { name: "firewall", phase: ZONE_PHASES.firewall, desired: allowRule ? [{ ...allowRule, ref: ZONE_RULE_REFS.allow }] : [] },
    { name: "redirect", phase: ZONE_PHASES.redirect, desired: redirectRule ? [{ ...redirectRule, ref: ZONE_RULE_REFS.redirect }] : [] },
  ];
}

const RULE_ACTION_LABELS: Record<ZoneRuleAction, string> = {
  "in-sync": "in sync",
  create: "create on --commit",
  update: "update on --commit",
  delete: "delete on --commit",
  keep: "kept",
  created: "created",
  updated: "updated",
  deleted: "deleted",
};

function styleRuleAction(action: ZoneRuleAction | "error", style: Colorize): string {
  if (action === "error") return style.red("error");
  const label = RULE_ACTION_LABELS[action];
  switch (action) {
    case "in-sync":
    case "created":
    case "updated":
    case "deleted":
      return style.green(label);
    case "create":
    case "update":
      return style.cyan(label);
    case "delete":
      return style.yellow(label);
    default:
      return style.dim(label);
  }
}

function phaseDrifted(plan: PhasePlan): boolean {
  return plan.error === undefined && plan.inSync === false;
}

function phaseRows(plan: PhasePlan, style: Colorize): TableRow[] {
  if (plan.error !== undefined) return [{ Phase: plan.phase, Rule: "", Owner: "", Action: styleRuleAction("error", style), Detail: plan.error }];
  return (plan.rows ?? []).map((row) => ({
    Phase: plan.phase,
    Rule: row.owner === "forge" ? (row.ref ?? "") : row.description,
    Owner: row.owner,
    Action: styleRuleAction(row.action, style),
    Detail: row.owner === "forge" ? row.description : row.ref === null ? "" : `ref ${row.ref}`,
  }));
}

function readRouteReport(root: string, wranglerPath: string | null, site: ReturnType<typeof resolveSiteConfig>): RouteReport {
  if (wranglerPath === null) return { wrangler: "wrangler.json", checked: false, reason: "no wrangler.json or wrangler.jsonc here" };
  if (!existsSync(resolve(root, wranglerPath))) return { wrangler: wranglerPath, checked: false, reason: `no wrangler config at ${wranglerPath}` };
  let wrangler: WranglerConfig;
  try {
    wrangler = loadWranglerConfig(resolve(root, wranglerPath)).config;
  } catch (error) {
    return { wrangler: wranglerPath, checked: false, reason: (error as Error).message };
  }
  const findings = checkWorkerRoutes({ originHost: new URL(site.origin).hostname, redirectHosts: site.zone?.redirect?.from ?? [], wrangler });
  return { wrangler: wranglerPath, checked: true, findings };
}

function renderRouteSection(report: RouteReport): TableSection {
  const rows: TableRow[] = report.checked
    ? report.findings.map((finding) => ({
        Route: finding.kind === "undeclared-host" ? finding.pattern : "",
        Host: finding.host,
        Finding: ROUTE_FINDING_LABELS[finding.kind],
      }))
    : [];
  const footers = !report.checked
    ? [`routes not checked — ${report.reason}`]
    : report.findings.length === 0
      ? ["every route's host is in the site config, and the origin host is served"]
      : [];
  return {
    title: `Worker routes — ${report.wrangler}`,
    note: "report-only; wrangler deploy creates routes and custom domains, and nothing here changes the exit code",
    rows,
    footers,
  };
}

/** Reads each zone phase's ruleset, merges forge's rules into it, and with `--commit` writes the phases that drifted. @internal */
export async function reconcileZone(flags: LooseFlags, root: string, remote: JudgedRemoteDeps = {}): Promise<ZoneRun> {
  const configPath = (flags.config as string | undefined) ?? SITE_CONFIG_DEFAULT;
  const wranglerPath = findWranglerConfig(root, flags.wrangler as string | undefined);
  const credentials = remote.env ?? env;
  const zoneId = (flags["zone-id"] as string | undefined) ?? credentials.CLOUDFLARE_ZONE_ID;

  if (!zoneId) throw new CliError("invalid-args", "CLOUDFLARE_ZONE_ID is not set. Export it, or pass --zone-id");
  const apiToken = readCfApiToken(credentials, ZONE_RULES_PERMISSION);

  const config = await loadSiteConfigModule(root, configPath);
  const client = createCfClient({ apiToken }, remote.fetch);

  const plans: PhasePlan[] = [];
  for (const planned of planZoneRules(config)) {
    const path = zoneRulesetEntrypoint(zoneId, planned.phase);
    const read = await client.get(path, CF_OPERATIONS.getZoneEntrypointRuleset);
    if (read.ok) {
      plans.push(merge({ ...planned, remote: read.data.rules, remoteDescription: read.data.description, exists: true }));
      continue;
    }
    // A phase with no entry point ruleset yet is not an error: the first write creates it.
    const kind = classifyCfError(read.error);
    if (kind === "not-found") plans.push(merge({ ...planned, remote: [], exists: false }));
    else plans.push({ ...planned, remote: null, ...describePhaseFailure(read.error, planned.phase, "read") });
  }

  let committed = false;
  if (flags.commit === true) {
    for (const plan of plans) {
      if (plan.error !== undefined || plan.inSync !== false || plan.rules === undefined) continue;
      const description = plan.exists === true ? plan.remoteDescription : `Managed by forge cf sync zone from ${configPath}`;
      const written = await client.put(
        zoneRulesetEntrypoint(zoneId, plan.phase),
        { ...(description === undefined ? {} : { description }), rules: plan.rules },
        CF_OPERATIONS.putZoneEntrypointRuleset,
      );
      if (written.ok) {
        plan.remote = plan.rules;
        plan.rows = (plan.rows ?? []).map((row) => ({ ...row, action: committedAction(row.action) }));
        plan.inSync = true;
        committed = true;
      } else {
        Object.assign(plan, describePhaseFailure(written.error, plan.phase, "write"));
      }
    }
  }
  const routes = readRouteReport(root, wranglerPath, config);
  return { apex: config.zone?.apex, commit: flags.commit === true, committed, plans, routes };
}

/** Whether any zone phase failed to be read or written. @internal */
export function zoneRunFailed(run: ZoneRun): boolean {
  return run.plans.some((plan) => plan.error !== undefined);
}

/** Reduces a zone run to the report `--json` prints. @internal */
export function describeZoneReport(run: ZoneRun): ZoneReport {
  return {
    zone: run.apex,
    committed: run.committed,
    phases: run.plans.map((plan) => ({
      phase: plan.phase,
      inSync: plan.error === undefined && plan.inSync === true,
      desired: plan.desired,
      remote: plan.remote,
      rules: (plan.rows ?? []).map(({ ref, owner, action, description }) => ({ ref, owner, action, description })),
      ...(plan.error !== undefined ? { error: plan.error, errorDetail: plan.errorDetail } : {}),
    })),
    routes: run.routes,
  };
}

/** Renders a zone run as its rules table and the Worker routes report. @internal */
export function buildZoneSections(run: ZoneRun, style: Colorize): TableSection[] {
  const { plans } = run;
  const drifted = plans.filter(phaseDrifted);
  const foreign = plans.reduce(
    (count, plan) => count + (plan.error === undefined ? (plan.rows ?? []).filter((row) => row.owner === "foreign").length : 0),
    0,
  );
  const failed = plans.filter((plan) => plan.error !== undefined);

  const section: TableSection = {
    title: `Zone rules — ${run.apex}`,
    note: run.commit ? "written by --commit" : "read-only; --commit writes forge's own rules and keeps every other in place",
    rows: plans.flatMap((plan) => phaseRows(plan, style)),
    footers: [
      ...failed.map((plan) => plan.errorDetail ?? ""),
      ...(foreign > 0
        ? [
            `${foreign} foreign ${foreign === 1 ? "rule" : "rules"} kept in place. forge never reorders them; Cloudflare advises AI Crawl Control's rule go first.`,
          ]
        : []),
      ...(drifted.length > 0 && failed.length === 0 && !run.commit
        ? ["Sync before you push: allowing a path that does not exist yet is harmless, deploying one that is not yet allowed is an outage."]
        : []),
    ].filter((line) => line !== ""),
  };
  return [section, renderRouteSection(run.routes)];
}

async function runSyncZone(flags: LooseFlags, deps: ZoneCommandDeps, ctx?: CliContext): Promise<void> {
  const style = ctx?.out ?? stylePlain;
  const print = ctx?.io.stdout ?? ((message: string) => process.stdout.write(`${message}\n`));
  const remote = { ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }), ...(deps.env === undefined ? {} : { env: deps.env }) };
  const run = await reconcileZone(flags, deps.cwd ?? process.cwd(), remote);
  if (flags.json === true) print(JSON.stringify(describeZoneReport(run), null, 2));
  else {
    print(
      renderSections(buildZoneSections(run, style), {
        style,
        wrap: ["Rule", "Action", "Detail", "Finding"],
        ...(ctx?.width === undefined ? {} : { width: ctx.width }),
      }),
    );
  }

  if (zoneRunFailed(run)) process.exitCode = 1;
  else if (flags.check === true && run.plans.some(phaseDrifted)) process.exitCode = 1;
}

function merge(plan: PhasePlan): PhasePlan {
  return { ...plan, ...planPhaseRules(plan.desired, plan.remote ?? []) };
}

/** Words a failed read or write of one zone phase for its row and the line under the table. @internal */
export function describePhaseFailure(error: CfApiClientError, phase: string, operation: "read" | "write"): { error: string; errorDetail: string } {
  const kind = classifyCfError(error);
  const codes = error.cfErrors?.map((e) => e.code) ?? [];
  const code = codes.length > 0 ? ` (code ${codes.join(", ")})` : "";
  const upstream = error.message ? `${phase}: ${error.message}` : `${phase}: no message`;

  if (kind === "auth") {
    const permission = PHASE_PERMISSIONS[phase] ?? "the phase's product permission";
    return {
      error: `auth failed${code} — token rejected, or missing ${permission}`,
      errorDetail: `${upstream}. Cloudflare returns one code for a rejected token and for a valid token missing a permission. Confirm the token itself with GET /user/tokens/verify: if it is active, this is a permission — most often Account → Account Rulesets: Edit, which unlocks both phases and which zone-level scopes alone do not cover, then ${permission}. Note that Zone → Zone: Read reads the zone but not its rulesets.`,
    };
  }
  if (kind === "network") return { error: "network error", errorDetail: upstream };
  return { error: `could not ${operation} the phase${code}`, errorDetail: upstream };
}

/** The `forge cf sync zone` subcommand: reconciles zone entry point rulesets against `config/site.config.ts`. @public */
export function createSyncZoneCommand(deps: ZoneCommandDeps = {}) {
  return createCommand({
    name: "zone",
    description:
      "Compare forge's WAF and redirect rules in the zone against the site config and report on them. Read-only unless --commit, which writes forge's own rules and keeps every other rule as and where it is",
    flags: ZONE_FLAGS,
    run: (_args, flags, ctx) => runSyncZone(flags as LooseFlags, deps, ctx),
  });
}
