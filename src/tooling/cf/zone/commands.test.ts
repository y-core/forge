import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineAccountRoutes, defineAdminRoutes } from "../../../auth/web/routes";
import { listRoutePaths } from "../../../router/filter";
import { resolveSiteConfig } from "../../../site/config";
import type { SiteConfig } from "../../../site/types";
import { ZonePatternError } from "../../../site/zone";
import { CliError } from "../../cli/errors";
import { execute } from "../../cli/execute";
import type { CliContext, CliIO } from "../../cli/types";
import { stylePlain } from "../../term/color";
import { CfApiClientError } from "../api/types";
import { createSyncZoneCommand, describePhaseFailure, describeZoneReport, planZoneRules, reconcileZone } from "./commands";
import type { RemoteZoneRule } from "./types";

const TOKEN_ENV = { CLOUDFLARE_API_TOKEN: "token" };

function captureContext(lines: string[]): CliContext {
  const io: CliIO = {
    stdout: (message) => void lines.push(message),
    stderr: () => {},
    exit: (code) => {
      throw new Error(`exit ${code}`);
    },
  };
  return { io, out: stylePlain, err: stylePlain, width: 10_000 };
}

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const base: SiteConfig = {
  origin: "https://example.com",
  pages: ["/", "/fica"],
  robots: { rules: [{ userAgent: "*" }] },
  zone: {
    apex: "example.com",
    redirect: { from: ["www.example.com"] },
    allow: { action: "managed_challenge", paths: ["/", "/fica"], prefixes: ["/assets/"], files: ["/favicon.ico"] },
  },
};

const plan = (config: SiteConfig) => planZoneRules(resolveSiteConfig(config));

describe("planZoneRules", () => {
  it("plans the firewall phase before the redirect phase, one rule each", () => {
    const plans = plan(base);
    expect(plans.map((p) => [p.phase, p.desired.length])).toEqual([
      ["http_request_firewall_custom", 1],
      ["http_request_dynamic_redirect", 1],
    ]);
  });

  it("refuses an allow block that names no paths", () => {
    const config = { ...base, zone: { ...base.zone, allow: { action: "block" } } } as unknown as SiteConfig;
    expect(() => plan(config)).toThrow(/paths/);
  });

  it("emits the explicit allow.paths, not the GET-only page list", () => {
    const zone = { ...base.zone, allow: { ...base.zone?.allow, action: "block" as const, paths: ["/", "/api/contact"] } };
    const [firewall] = plan({ ...base, zone: { apex: "example.com", ...zone } });
    expect(firewall?.desired[0]?.expression).toContain('"/" "/api/contact" "/favicon.ico"');
    expect(firewall?.desired[0]?.expression).not.toContain('"/fica"');
    expect(firewall?.desired[0]?.action).toBe("block");
  });

  it("allows robots.txt and the sitemap on a zone that names no files", () => {
    const [firewall] = plan({ ...base, zone: { apex: "example.com", allow: { action: "block", paths: ["/"] } } });
    expect(firewall?.desired[0]?.expression).toContain('{"/" "/robots.txt" "/sitemap.xml"}');
  });

  it("plans the auth route maps with no literal param", () => {
    const paths = [...listRoutePaths(defineAccountRoutes("/account")), ...listRoutePaths(defineAdminRoutes("/admin"))];
    const [firewall] = plan({ ...base, zone: { ...base.zone, allow: { action: "block", paths } } });
    const expression = firewall?.desired[0]?.expression ?? "";
    for (const clause of expression.split(" or ")) {
      expect(clause).not.toContain(":");
      expect(clause).not.toMatch(/\*[A-Za-z_$]/);
    }
    expect(expression).toContain('strict wildcard "/admin/users/*/edit"');
    expect(expression).toContain('strict wildcard "/account/passkeys/*"');
  });

  it("refuses a catch-all route with the ZonePatternError the CLI prints", () => {
    const allow = { action: "block" as const, paths: ["/:slug"] };
    const refusal = (() => {
      try {
        plan({ ...base, zone: { ...base.zone, apex: "example.com", allow } });
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(refusal instanceof ZonePatternError && refusal.reason).toBe("catch-all");
  });

  it("plans an empty rule list for a phase the config says nothing about", () => {
    const plans = plan({ ...base, zone: { apex: "example.com" } });
    expect(plans.map((p) => p.desired.length)).toEqual([0, 0]);
  });

  it("refuses a config with no zone block rather than silently clearing both phases", () => {
    expect(() => plan({ ...base, zone: undefined })).toThrow(/no `zone` block/);
  });

  it("marks each rule with forge's ref", () => {
    expect(plan(base).map((p) => p.desired.map((rule) => rule.ref))).toEqual([["forge:firewall:allow"], ["forge:redirect:apex"]]);
  });
});

describe("sync zone — the site config module", () => {
  it("refuses a module that still exports its config as a default, naming its path and `siteConfig`", async () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-zone-"));
    roots.push(dir);
    const config = join(dir, "site.config.ts");
    writeFileSync(config, `export default ${JSON.stringify(base)};\n`, "utf-8");

    const cmd = createSyncZoneCommand({ env: TOKEN_ENV });
    const flags = { config, json: true, "zone-id": "zone" };
    const run = cmd.run?.([], flags as Parameters<NonNullable<typeof cmd.run>>[1]);

    await expect(run).rejects.toBeInstanceOf(CliError);
    await expect(run).rejects.toThrow(`Could not load site config \`${config}\``);
    await expect(run).rejects.toThrow("has no `siteConfig` export");
  });
});

const crawlControl: RemoteZoneRule = {
  id: "9f1c0d",
  ref: "9f1c0d",
  version: "4",
  last_updated: "2026-11-30T10:00:00Z",
  action: "block",
  expression: '(cf.verified_bot_category eq "AI Crawler")',
  description: "AI Crawl Control - Block AI bots by User Agent",
  enabled: true,
};

type Ruleset = { description?: string; rules: RemoteZoneRule[] };

async function runZone(
  zone: Partial<Record<"http_request_firewall_custom" | "http_request_dynamic_redirect", Ruleset>>,
  flags: Record<string, boolean | string>,
  config: SiteConfig = base,
  wrangler?: object,
): Promise<{
  puts: Array<{ phase: string; body: Ruleset }>;
  lines: string[];
  exitCode: typeof process.exitCode;
  configPath: string;
  wranglerPath: string;
}> {
  const dir = mkdtempSync(join(tmpdir(), "forge-zone-"));
  roots.push(dir);
  const configPath = join(dir, "site.ts");
  writeFileSync(configPath, `export const siteConfig = ${JSON.stringify(config)};\n`, "utf-8");
  const wranglerPath = join(dir, wrangler === undefined ? "absent.jsonc" : "wrangler.jsonc");
  if (wrangler !== undefined) writeFileSync(wranglerPath, JSON.stringify(wrangler), "utf-8");

  const puts: Array<{ phase: string; body: Ruleset }> = [];
  const before = process.exitCode;
  const fetch = (async (url: string, init?: RequestInit) => {
    const phase = String(url).split("/phases/")[1]?.split("/")[0] as keyof typeof zone;
    if (init?.method === "PUT") {
      puts.push({ phase, body: JSON.parse(String(init.body)) });
      return Response.json({ success: true, errors: [], messages: [], result: {} });
    }
    const ruleset = zone[phase];
    if (ruleset === undefined) {
      return Response.json({ success: false, errors: [{ code: 10009, message: "not found" }], messages: [], result: null }, { status: 404 });
    }
    return Response.json({ success: true, errors: [], messages: [], result: ruleset });
  }) as unknown as typeof globalThis.fetch;
  const lines: string[] = [];
  try {
    process.exitCode = 0;
    const cmd = createSyncZoneCommand({ fetch, env: TOKEN_ENV });
    const run = { config: configPath, wrangler: wranglerPath, "zone-id": "zone", ...flags };
    await cmd.run?.([], run as Parameters<NonNullable<typeof cmd.run>>[1], captureContext(lines));
    return { puts, lines, exitCode: process.exitCode, configPath, wranglerPath };
  } finally {
    process.exitCode = before ?? 0;
  }
}

const desired = (config: SiteConfig = base) => {
  const [firewall, redirect] = plan(config);
  return { allow: firewall?.desired[0] as RemoteZoneRule, redirect: redirect?.desired[0] as RemoteZoneRule };
};
const { version: _v, last_updated: _l, ...crawlControlWritten } = crawlControl;

const blog: RemoteZoneRule = {
  id: "b1",
  ref: "b1",
  version: "1",
  action: "redirect",
  expression: '(http.host in {"blog.example.com"})',
  description: "Redirect blog.example.com to example.com",
  enabled: true,
  action_parameters: {
    from_value: {
      status_code: 301,
      target_url: { expression: 'concat("https://example.com", http.request.uri.path)' },
      preserve_query_string: true,
    },
  },
};

const oldAllow: RemoteZoneRule = {
  id: "old",
  ref: "old",
  action: "block",
  expression: '(http.host eq "example.com" and not (http.request.uri.path in {"/"}))',
  description: "Allow-list: example.com served surface",
  enabled: true,
};

describe("sync zone --commit", () => {
  it("describes a ruleset it creates as managed by `forge cf sync zone`, naming the config", async () => {
    const { puts, configPath } = await runZone({}, { commit: true, json: true });
    expect(puts.length).toBe(2);
    for (const { body } of puts) expect(body).toMatchObject({ description: `Managed by forge cf sync zone from ${configPath}` });
  });

  it("keeps the description of a ruleset that exists", async () => {
    const { puts } = await runZone(
      { http_request_firewall_custom: { description: "Theirs", rules: [crawlControl] }, http_request_dynamic_redirect: { rules: [] } },
      { commit: true, json: true },
    );
    expect(puts.map((put) => [put.phase, put.body.description])).toEqual([
      ["http_request_firewall_custom", "Theirs"],
      ["http_request_dynamic_redirect", undefined],
    ]);
  });

  it("keeps a foreign rule byte for byte, less version and last_updated, and at its index, while creating forge's", async () => {
    const { puts } = await runZone(
      { http_request_firewall_custom: { rules: [crawlControl] }, http_request_dynamic_redirect: { rules: [] } },
      { commit: true, json: true },
    );
    expect(puts[0]?.body.rules).toEqual([crawlControlWritten as RemoteZoneRule, desired().allow]);
  });

  it("updates forge's rule by ref where it stands, keeping the foreign rule around it in place", async () => {
    const { allow, redirect } = desired();
    const stale = { ...allow, id: "f1", version: "2", action: "block" };
    const { puts } = await runZone(
      { http_request_firewall_custom: { rules: [crawlControl, stale] }, http_request_dynamic_redirect: { rules: [redirect] } },
      { commit: true, json: true },
    );
    expect(puts.map((put) => put.phase)).toEqual(["http_request_firewall_custom"]);
    expect(puts[0]?.body.rules).toEqual([crawlControlWritten as RemoteZoneRule, { ...allow, id: "f1" }]);
  });

  it("deletes forge's rule by ref when the config drops it, and writes the foreign rule back alone", async () => {
    const { allow } = desired();
    const config = { ...base, zone: { apex: "example.com" } };
    const { puts } = await runZone(
      { http_request_firewall_custom: { rules: [{ ...allow, id: "f1" }, crawlControl] }, http_request_dynamic_redirect: { rules: [] } },
      { commit: true, json: true },
      config,
    );
    expect(puts).toEqual([{ phase: "http_request_firewall_custom", body: { rules: [crawlControlWritten as RemoteZoneRule] } }]);
  });

  it("never writes a phase that holds only foreign rules and declares nothing", async () => {
    const config = { ...base, zone: { apex: "example.com" } };
    const { puts } = await runZone(
      { http_request_firewall_custom: { rules: [crawlControl] }, http_request_dynamic_redirect: { rules: [] } },
      { commit: true, json: true },
      config,
    );
    expect(puts).toEqual([]);
  });

  it("keeps an unmarked rule equal to the builder's own as foreign, in place, and creates forge's marked rule after it", async () => {
    const { allow, redirect } = desired();
    const { ref: _ref, ...unmarked } = allow;
    const { puts, lines } = await runZone(
      {
        http_request_firewall_custom: { rules: [{ ...unmarked, id: "old1" }, crawlControl] },
        http_request_dynamic_redirect: { rules: [redirect] },
      },
      { commit: true, json: true },
    );
    expect(puts[0]?.body.rules).toEqual([{ ...unmarked, id: "old1" }, crawlControlWritten as RemoteZoneRule, allow]);
    const output = JSON.parse(lines.join("\n"));
    expect(output.phases[0].rules.map((rule: { owner: string; action: string }) => [rule.owner, rule.action])).toEqual([
      ["foreign", "keep"],
      ["foreign", "keep"],
      ["forge", "created"],
    ]);
  });

  it("keeps a dashboard path redirect to the apex and appends forge's rule rather than adopting it", async () => {
    const dashboard: RemoteZoneRule = {
      id: "d1",
      ref: "d1",
      version: "1",
      action: "redirect",
      expression: '(http.request.uri.path eq "/old-shop")',
      description: "Redirect /old-shop to example.com",
      enabled: true,
      action_parameters: { from_value: { status_code: 301, target_url: { value: "https://example.com/shop" } } },
    };
    const { version: _version, ...dashboardWritten } = dashboard;
    const { puts, lines } = await runZone(
      { http_request_firewall_custom: { rules: [desired().allow] }, http_request_dynamic_redirect: { rules: [dashboard] } },
      { commit: true, json: true },
    );
    expect(puts).toEqual([{ phase: "http_request_dynamic_redirect", body: { rules: [dashboardWritten, desired().redirect] } }]);
    const [, redirect] = JSON.parse(lines.join("\n")).phases;
    expect(redirect.rules.map((rule: { owner: string; action: string }) => [rule.owner, rule.action])).toEqual([
      ["foreign", "keep"],
      ["forge", "created"],
    ]);
  });

  it("keeps a hand-made subdomain redirect to the apex and appends forge's rule rather than adopting it", async () => {
    const { version: _version, ...blogWritten } = blog;
    const { puts, lines, exitCode } = await runZone(
      { http_request_firewall_custom: { rules: [desired().allow] }, http_request_dynamic_redirect: { rules: [blog] } },
      { commit: true, json: true },
    );
    expect(puts).toEqual([{ phase: "http_request_dynamic_redirect", body: { rules: [blogWritten, desired().redirect] } }]);
    const [, redirect] = JSON.parse(lines.join("\n")).phases;
    expect(redirect.rules).toEqual([
      { ref: "b1", owner: "foreign", action: "keep", description: "Redirect blog.example.com to example.com" },
      { ref: "forge:redirect:apex", owner: "forge", action: "created", description: "Redirect www.example.com to example.com" },
    ]);
    expect(exitCode).toBe(0);
  });

  it("keeps an unmarked redirect that is exactly the builder's as foreign, and creates forge's marked one after it", async () => {
    const { ref: _ref, ...unmarked } = desired().redirect;
    const { puts, lines } = await runZone(
      {
        http_request_firewall_custom: { rules: [desired().allow] },
        http_request_dynamic_redirect: { rules: [{ ...unmarked, id: "old1", version: "2" }] },
      },
      { commit: true, json: true },
    );
    expect(puts).toEqual([{ phase: "http_request_dynamic_redirect", body: { rules: [{ ...unmarked, id: "old1" }, desired().redirect] } }]);
    const [, redirect] = JSON.parse(lines.join("\n")).phases;
    expect(redirect.rules.map((rule: { action: string }) => rule.action)).toEqual(["keep", "created"]);
  });
});

describe("sync zone --check and the report", () => {
  it("passes --check when only foreign rules sit beside forge's matching ones", async () => {
    const { allow, redirect } = desired();
    const { exitCode, puts } = await runZone(
      { http_request_firewall_custom: { rules: [crawlControl, allow] }, http_request_dynamic_redirect: { rules: [crawlControl, redirect] } },
      { check: true, json: true },
    );
    expect([exitCode, puts.length]).toEqual([0, 0]);
  });

  it("fails --check on forge drift", async () => {
    const { exitCode } = await runZone(
      { http_request_firewall_custom: { rules: [crawlControl] }, http_request_dynamic_redirect: { rules: [] } },
      { check: true, json: true },
    );
    expect(exitCode).toBe(1);
  });

  it("carries one entry per rule in --json, with ref, owner, action and description", async () => {
    const { lines } = await runZone(
      { http_request_firewall_custom: { rules: [crawlControl] }, http_request_dynamic_redirect: { rules: [] } },
      { json: true },
    );
    const [firewall, redirect] = JSON.parse(lines.join("\n")).phases;
    expect(firewall.rules).toEqual([
      { ref: "9f1c0d", owner: "foreign", action: "keep", description: crawlControl.description },
      { ref: "forge:firewall:allow", owner: "forge", action: "create", description: "Allow-list: example.com served surface" },
    ]);
    expect(redirect.rules.map((rule: { action: string }) => rule.action)).toEqual(["create"]);
  });

  it("shows the Owner column, kept and create rows, and the foreign-rule footer in the table", async () => {
    const { allow, redirect } = desired();
    const { ref: _ref, ...unmarked } = allow;
    const { lines } = await runZone(
      { http_request_firewall_custom: { rules: [crawlControl, unmarked] }, http_request_dynamic_redirect: { rules: [redirect] } },
      {},
    );
    const table = lines.join("\n");
    expect(table).toContain("Owner");
    expect(table).toContain("foreign");
    expect(table).toContain("kept");
    expect(table).toContain("create on --commit");
    expect(table).toContain("2 foreign rules kept in place. forge never reorders them; Cloudflare advises AI Crawl Control's rule go first.");
  });

  it("reports the hand-made subdomain redirect as a kept foreign rule in the table", async () => {
    const { lines } = await runZone(
      { http_request_firewall_custom: { rules: [desired().allow] }, http_request_dynamic_redirect: { rules: [blog] } },
      {},
    );
    const table = lines.join("\n");
    expect(table).toContain("kept");
    expect(table).toContain("create on --commit");
    expect(table).toContain("1 foreign rule kept in place.");
    expect(table).toContain("ref b1");
  });

  it("keeps an old-style allow-list rule beside forge's own as a plain foreign rule, and --check still passes", async () => {
    const { allow, redirect } = desired();
    const { exitCode, puts, lines } = await runZone(
      { http_request_firewall_custom: { rules: [allow, oldAllow] }, http_request_dynamic_redirect: { rules: [redirect] } },
      { check: true, json: true },
    );
    expect([exitCode, puts]).toEqual([0, []]);
    const [firewall] = JSON.parse(lines.join("\n")).phases;
    expect(firewall.rules[1]).toEqual({ ref: "old", owner: "foreign", action: "keep", description: "Allow-list: example.com served surface" });
  });

  it("--commit writes an old-style allow-list rule back unchanged and in place", async () => {
    const staleAllow: RemoteZoneRule = { ...oldAllow, id: "stale", ref: "stale", description: "Allow-list: old.example.com served surface" };
    const { exitCode, puts, lines } = await runZone(
      { http_request_firewall_custom: { rules: [staleAllow] }, http_request_dynamic_redirect: { rules: [desired().redirect] } },
      { commit: true, json: true },
    );
    expect(puts).toEqual([{ phase: "http_request_firewall_custom", body: { rules: [staleAllow, desired().allow] } }]);
    const [firewall] = JSON.parse(lines.join("\n")).phases;
    expect(firewall.rules.map((rule: { owner: string; action: string }) => [rule.owner, rule.action])).toEqual([
      ["foreign", "keep"],
      ["forge", "created"],
    ]);
    expect(exitCode).toBe(0);
  });
});

describe("describeZoneReport", () => {
  it("is the --json document of the same run", async () => {
    const zone = { http_request_firewall_custom: { rules: [crawlControl] }, http_request_dynamic_redirect: { rules: [] } };
    const { lines, configPath, wranglerPath } = await runZone(zone, { json: true }, base, { name: "w" });
    const fetch = (async (url: string) => {
      const phase = String(url).split("/phases/")[1]?.split("/")[0] as keyof typeof zone;
      return Response.json({ success: true, errors: [], messages: [], result: zone[phase] });
    }) as unknown as typeof globalThis.fetch;
    const run = await reconcileZone({ config: configPath, wrangler: wranglerPath, "zone-id": "zone" }, process.cwd(), { fetch, env: TOKEN_ENV });
    expect(JSON.parse(JSON.stringify(describeZoneReport(run)))).toEqual(JSON.parse(lines.join("\n")));
  });
});

describe("sync zone — the Worker routes report", () => {
  const inSync = () => ({
    http_request_firewall_custom: { rules: [desired().allow] },
    http_request_dynamic_redirect: { rules: [desired().redirect] },
  });
  const routesOf = (lines: string[]) => JSON.parse(lines.join("\n")).routes;

  it("flags a route whose host the site config does not declare, in the table", async () => {
    const { lines } = await runZone(inSync(), {}, base, { name: "w", routes: ["example.com/*", "shop.other.com/*"] });
    const table = lines.join("\n");
    expect(table).toContain("Worker routes — ");
    expect(table).toContain("shop.other.com/*");
    expect(table).toContain("host not in the site config");
  });

  it("reports an unrouted origin under routes in --json", async () => {
    const { lines, wranglerPath } = await runZone(inSync(), { json: true }, base, { name: "w", workers_dev: false });
    expect(routesOf(lines)).toEqual({ wrangler: wranglerPath, checked: true, findings: [{ kind: "origin-unrouted", host: "example.com" }] });
  });

  it("reads the singular route, and says so when every host is in order", async () => {
    const wrangler = { name: "w", route: "example.com/*" };
    expect(routesOf((await runZone(inSync(), { json: true }, base, wrangler)).lines).findings).toEqual([]);
    expect((await runZone(inSync(), {}, base, wrangler)).lines.join("\n")).toContain(
      "every route's host is in the site config, and the origin host is served",
    );
  });

  it("counts workers_dev as serving a workers.dev origin unless it is turned off", async () => {
    const site = { ...base, origin: "https://app.acct.workers.dev" };
    expect(routesOf((await runZone(inSync(), { json: true }, site, { name: "w" })).lines).findings).toEqual([]);
    expect(routesOf((await runZone(inSync(), { json: true }, site, { name: "w", workers_dev: false })).lines).findings).toEqual([
      { kind: "origin-unrouted", host: "app.acct.workers.dev" },
    ]);
  });

  it("leaves the exit code at 0 under --check, whatever the routes report", async () => {
    const { lines, exitCode, puts } = await runZone(inSync(), { check: true, json: true }, base, { name: "w", routes: ["other.com/*"] });
    expect([exitCode, puts]).toEqual([0, []]);
    expect(routesOf(lines).findings.map((finding: { kind: string }) => finding.kind)).toEqual(["undeclared-host", "origin-unrouted"]);
  });

  it("leaves a drift failure at 1 when routes are flagged too", async () => {
    const { exitCode } = await runZone(
      { http_request_firewall_custom: { rules: [crawlControl] }, http_request_dynamic_redirect: { rules: [] } },
      { check: true, json: true },
      base,
      { name: "w", routes: ["other.com/*"] },
    );
    expect(exitCode).toBe(1);
  });

  it("reports routes as not checked when there is no wrangler config, and exits 0", async () => {
    const { lines, exitCode, wranglerPath } = await runZone(inSync(), { json: true });
    expect(routesOf(lines)).toEqual({ wrangler: wranglerPath, checked: false, reason: `no wrangler config at ${wranglerPath}` });
    expect(exitCode).toBe(0);
    expect((await runZone(inSync(), {})).lines.join("\n")).toContain("routes not checked — no wrangler config at");
  });

  it("reports routes as not checked when the wrangler config is malformed, and exits 0 under --check", async () => {
    const { lines, exitCode } = await runZone(inSync(), { check: true, json: true }, base, { name: "w", routes: [5] });
    const routes = routesOf(lines);
    expect(routes.checked).toBe(false);
    expect(routes.reason.startsWith("malformed wrangler config at")).toBe(true);
    expect(exitCode).toBe(0);
  });

  it("gives --wrangler no default, so the config is found as wrangler finds it", () => {
    const flag = createSyncZoneCommand().flags?.wrangler;
    expect([flag?.type, flag !== undefined && "default" in flag]).toEqual(["string", false]);
  });
});

describe("sync zone — the remote ruleset read", () => {
  async function runJson(
    answer: (init?: RequestInit) => Response,
    extraFlags: Record<string, boolean> = {},
  ): Promise<{ output: { phases: Record<string, unknown>[] }; exitCode: typeof process.exitCode }> {
    const dir = mkdtempSync(join(tmpdir(), "forge-zone-"));
    roots.push(dir);
    const config = join(dir, "site.ts");
    writeFileSync(config, `export const siteConfig = ${JSON.stringify(base)};\n`, "utf-8");

    const before = process.exitCode;
    const fetch = (async (_url: string, init?: RequestInit) => answer(init)) as unknown as typeof globalThis.fetch;
    const lines: string[] = [];
    try {
      const cmd = createSyncZoneCommand({ fetch, env: TOKEN_ENV });
      const flags = { config, json: true, "zone-id": "zone", ...extraFlags };
      await cmd.run?.([], flags as Parameters<NonNullable<typeof cmd.run>>[1], captureContext(lines));
      return { output: JSON.parse(lines.join("\n")), exitCode: process.exitCode };
    } finally {
      process.exitCode = before ?? 0;
    }
  }

  it("reports a rule without an expression as a phase error naming the read, and exits 1", async () => {
    const { output, exitCode } = await runJson(() =>
      Response.json({ success: true, errors: [], messages: [], result: { rules: [{ action: "block", description: "d", enabled: true }] } }),
    );
    expect([output.phases[0]?.error, output.phases[0]?.errorDetail]).toEqual([
      "could not read the phase",
      'http_request_firewall_custom: GET /zones/{zone_id}/rulesets/phases/{ruleset_phase}/entrypoint: unexpected response shape at rules.0.expression (expected "expression")',
    ]);
    expect(exitCode).toBe(1);
  });

  it("reports a refused --commit write as a failed write, not a failed read, and exits 1", async () => {
    const { output, exitCode } = await runJson(
      (init) =>
        init?.method === "PUT"
          ? Response.json({ success: false, errors: [{ code: 20021, message: "invalid rules" }], messages: [], result: null }, { status: 400 })
          : Response.json({ success: false, errors: [{ code: 10009, message: "not found" }], messages: [], result: null }, { status: 404 }),
      { commit: true },
    );
    expect(output.phases.map((phase) => phase.error)).toEqual(["could not write the phase (code 20021)", "could not write the phase (code 20021)"]);
    expect(exitCode).toBe(1);
  });

  it("reads a phase with no entry point ruleset as one holding no rules", async () => {
    const { output } = await runJson(() =>
      Response.json({ success: false, errors: [{ code: 10009, message: "not found" }], messages: [], result: null }, { status: 404 }),
    );
    expect(output.phases.map((phase) => phase.remote)).toEqual([[], []]);
  });
});

describe("describePhaseFailure", () => {
  it("names the token check and both permissions on an auth failure", () => {
    const error = new CfApiClientError("api", "Authentication error", {
      statusCode: 403,
      cfErrors: [{ code: 10000, message: "Authentication error" }],
    });
    expect(describePhaseFailure(error, "http_request_firewall_custom", "read")).toEqual({
      error: "auth failed (code 10000) — token rejected, or missing Zone → Zone WAF → Edit",
      errorDetail:
        "http_request_firewall_custom: Authentication error. Cloudflare returns one code for a rejected token and for a valid token missing a permission. Confirm the token itself with GET /user/tokens/verify: if it is active, this is a permission — most often Account → Account Rulesets → Edit, which unlocks both phases and which zone-level scopes alone do not cover, then Zone → Zone WAF → Edit. Note that Zone → Zone → Read reads the zone but not its rulesets.",
    });
  });

  it("reports a network failure as one, with the upstream message under the table", () => {
    const error = new CfApiClientError("network", "Network error: connection reset");
    expect(describePhaseFailure(error, "http_request_dynamic_redirect", "write")).toEqual({
      error: "network error",
      errorDetail: "http_request_dynamic_redirect: Network error: connection reset",
    });
  });
});

class ExitSignal extends Error {}

async function runZoneCli(argv: readonly string[], token: string | undefined): Promise<{ exits: number[]; err: string[]; requests: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "forge-zone-"));
  roots.push(dir);
  const configPath = join(dir, "site.ts");
  writeFileSync(configPath, `export const siteConfig = ${JSON.stringify(base)};\n`, "utf-8");
  const requests: string[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${String(url)} ${new Headers(init?.headers).get("Authorization")}`);
    return Response.json({ success: false, errors: [{ code: 10009, message: "not found" }], messages: [], result: null }, { status: 404 });
  }) as unknown as typeof globalThis.fetch;
  const env = token === undefined ? {} : { CLOUDFLARE_API_TOKEN: token };
  const exits: number[] = [];
  const err: string[] = [];
  let exited = false;
  const io: CliIO = {
    stdout: () => {},
    stderr: (message) => {
      if (!exited) err.push(message);
    },
    exit: (code) => {
      if (!exited) exits.push(code);
      exited = true;
      throw new ExitSignal();
    },
  };
  try {
    await execute(createSyncZoneCommand({ fetch, env }), ["--config", configPath, "--zone-id", "zone", "--json", ...argv], io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return { exits, err, requests };
}

describe("sync zone — the token from CLOUDFLARE_API_TOKEN alone", () => {
  it("authenticates every ruleset read with the exported token", async () => {
    const { requests } = await runZoneCli([], "env-zone-token");
    expect(requests).toEqual([
      "GET https://api.cloudflare.com/client/v4/zones/zone/rulesets/phases/http_request_firewall_custom/entrypoint Bearer env-zone-token",
      "GET https://api.cloudflare.com/client/v4/zones/zone/rulesets/phases/http_request_dynamic_redirect/entrypoint Bearer env-zone-token",
    ]);
  });

  it("refuses before any request when the variable is unset, naming the zone scope", async () => {
    const { exits, err, requests } = await runZoneCli([], undefined);
    expect([exits, err, requests]).toEqual([
      [1],
      [
        "Error: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Account → Account Rulesets → Edit, Zone → Zone WAF → Edit, Zone → Dynamic Redirect → Edit, Zone → Zone → Read. Make it at https://dash.cloudflare.com/profile/api-tokens",
      ],
      [],
    ]);
  });

  it("refuses --api-token as an unknown flag before any request, quoting no value", async () => {
    const { exits, err, requests } = await runZoneCli(["--api-token", "flag-zone-token"], "env-zone-token");
    expect([exits, err, requests]).toEqual([[1], ["Error: Unknown flag: --api-token."], []]);
  });

  it("refuses --account-id as an unknown flag too", async () => {
    const { exits, err, requests } = await runZoneCli(["--account-id", "flag-acct"], "env-zone-token");
    expect([exits, err, requests]).toEqual([[1], ["Error: Unknown flag: --account-id."], []]);
  });
});
