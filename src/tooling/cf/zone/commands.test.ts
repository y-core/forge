import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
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
import type { CliIO } from "../../cli/types";
import { createSyncZoneCommand, describeZoneReport, planZoneRules, reconcileZone } from "./commands";
import type { RemoteZoneRule } from "./types";

// `sync zone` reads its token from the environment alone; each run here answers from a fake fetch.
const savedToken = process.env.CLOUDFLARE_API_TOKEN;
beforeAll(() => {
  process.env.CLOUDFLARE_API_TOKEN = "token";
});
afterAll(() => {
  if (savedToken === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
  else process.env.CLOUDFLARE_API_TOKEN = savedToken;
});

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

  it("adopts an unmarked rule carrying the default or the configured allow description, and nothing else", () => {
    const [firewall] = plan({
      ...base,
      zone: { ...base.zone, apex: "example.com", allow: { action: "block", paths: ["/"], description: "Mine" } },
    });
    const adopts = firewall?.adoptable["forge:firewall:allow"];
    expect(
      ["Allow-list: example.com served surface", "Mine", "Allow-list: other.com served surface", "AI Crawl Control"].map((d) =>
        adopts?.({ action: "block", expression: "(x)", enabled: true, description: d }),
      ),
    ).toEqual([true, true, false, false]);
  });

  it("adopts an unmarked redirect only when its description, expression and target are the builder's own", () => {
    const [, redirect] = plan(base);
    const adopts = redirect?.adoptable["forge:redirect:apex"];
    const { ref: _ref, ...built } = desired().redirect;
    const fromValue = {
      status_code: 301,
      target_url: { expression: 'concat("https://example.com", http.request.uri.path)' },
      preserve_query_string: true,
    };
    const cases: Array<{ rule: RemoteZoneRule; expected: boolean }> = [
      { rule: built, expected: true },
      { rule: { ...built, action_parameters: { from_value: { ...fromValue, status_code: 302 } } }, expected: true },
      { rule: { ...built, description: "Redirect blog.example.com to example.com" }, expected: false },
      { rule: { ...built, description: "Redirect old.example.com, www.example.com to example.com" }, expected: false },
      { rule: { ...built, expression: '(http.host in {"blog.example.com"})' }, expected: false },
      {
        rule: {
          ...built,
          action_parameters: { from_value: { ...fromValue, target_url: { expression: 'concat("https://other.com", http.request.uri.path)' } } },
        },
        expected: false,
      },
      { rule: { ...built, action_parameters: { from_value: { ...fromValue, target_url: { value: "https://example.com/" } } } }, expected: false },
      { rule: { action: built.action, expression: built.expression, description: built.description, enabled: true }, expected: false },
      {
        rule: {
          action: "redirect",
          expression: '(http.request.uri.path eq "/old-shop")',
          description: "Redirect /old-shop to example.com",
          enabled: true,
          action_parameters: { from_value: { status_code: 301, target_url: { value: "https://example.com/shop" } } },
        },
        expected: false,
      },
    ];
    expect(cases.map(({ rule }) => adopts?.(rule))).toEqual(cases.map(({ expected }) => expected));
  });

  it("adopts no redirect when the config declares none", () => {
    const [, redirect] = plan({ ...base, zone: { apex: "example.com" } });
    const { ref: _ref, ...built } = desired().redirect;
    expect(redirect?.adoptable["forge:redirect:apex"]?.(built)).toBe(false);
  });

  it("flags a firewall rule as a look-alike by the Allow-list description, the configured description or forge's apex-host expression", () => {
    const [firewall] = plan({
      ...base,
      zone: { ...base.zone, apex: "example.com", allow: { action: "block", paths: ["/"], description: "Mine" } },
    });
    const looksLike = firewall?.lookalike["forge:firewall:allow"];
    const cases: Array<{ description: string; expression: string; expected: boolean }> = [
      { description: "Allow-list: old.example.com served surface", expression: "(x)", expected: true },
      { description: "Mine", expression: "(x)", expected: true },
      { description: "Edge", expression: '(http.host eq "example.com" and not (http.request.uri.path in {"/"}))', expected: true },
      { description: "Edge", expression: '(http.host eq "other.com" and not (http.request.uri.path in {"/"}))', expected: false },
      { description: "AI Crawl Control - Block AI bots by User Agent", expression: '(cf.verified_bot_category eq "AI Crawler")', expected: false },
    ];
    expect(cases.map(({ description, expression }) => looksLike?.({ action: "block", enabled: true, description, expression }))).toEqual(
      cases.map(({ expected }) => expected),
    );
  });

  it("flags a look-alike allow-list even when the config declares no allow block", () => {
    const [firewall] = plan({ ...base, zone: { apex: "example.com" } });
    const rule = { action: "block", enabled: true, description: "Allow-list: example.com served surface", expression: "(x)" };
    expect(firewall?.lookalike["forge:firewall:allow"]?.(rule)).toBe(true);
  });

  it("flags a redirect as a look-alike when its target is forge's", () => {
    const [, redirect] = plan(base);
    const looksLike = redirect?.lookalike["forge:redirect:apex"];
    const { ref: _ref, ...built } = desired().redirect;
    const fromValue = { status_code: 301, preserve_query_string: true };
    const cases: Array<{ rule: RemoteZoneRule; expected: boolean }> = [
      { rule: built, expected: true },
      { rule: blog, expected: true },
      {
        rule: { ...built, action_parameters: { from_value: { ...fromValue, target_url: { value: "https://example.com/shop" } } } },
        expected: false,
      },
      {
        rule: {
          ...built,
          action_parameters: { from_value: { ...fromValue, target_url: { expression: 'concat("https://other.com", http.request.uri.path)' } } },
        },
        expected: false,
      },
    ];
    expect(cases.map(({ rule }) => looksLike?.(rule))).toEqual(cases.map(({ expected }) => expected));

    const [, undeclared] = plan({ ...base, zone: { apex: "example.com" } });
    expect(undeclared?.lookalike["forge:redirect:apex"]?.(built)).toBe(false);
  });
});

describe("sync zone — the site config module", () => {
  it("refuses a module with no default export, naming its path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-zone-"));
    roots.push(dir);
    const config = join(dir, "site.config.ts");
    writeFileSync(config, `export const site = ${JSON.stringify(base)};\n`, "utf-8");

    const cmd = createSyncZoneCommand();
    const flags = { config, json: true, "zone-id": "zone" };
    const run = cmd.run?.([], flags as Parameters<NonNullable<typeof cmd.run>>[1]);

    await expect(run).rejects.toBeInstanceOf(CliError);
    await expect(run).rejects.toThrow(`Could not load site config \`${config}\``);
  });
});

/** Shaped like the rule AI Crawl Control appends when a crawler is blocked. */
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

/** Runs `sync zone` against a fake zone whose phases hold `zone`, absent meaning no entry point yet. */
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
  writeFileSync(configPath, `export default ${JSON.stringify(config)};\n`, "utf-8");
  const wranglerPath = join(dir, wrangler === undefined ? "absent.jsonc" : "wrangler.jsonc");
  if (wrangler !== undefined) writeFileSync(wranglerPath, JSON.stringify(wrangler), "utf-8");

  const puts: Array<{ phase: string; body: Ruleset }> = [];
  const original = globalThis.fetch;
  const before = process.exitCode;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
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
  const log = spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
  try {
    process.exitCode = 0;
    const cmd = createSyncZoneCommand();
    await cmd.run?.([], { config: configPath, wrangler: wranglerPath, "zone-id": "zone", ...flags } as Parameters<NonNullable<typeof cmd.run>>[1]);
    return { puts, lines, exitCode: process.exitCode, configPath, wranglerPath };
  } finally {
    globalThis.fetch = original;
    process.exitCode = before ?? 0;
    log.mockRestore();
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

/** Shaped like the allow-list rule forge wrote before its rules carried a `ref`. */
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

  it("adopts an unmarked rule forge wrote before refs, in place, rather than duplicating it", async () => {
    const { allow, redirect } = desired();
    const { ref: _ref, ...unmarked } = allow;
    const { puts, lines } = await runZone(
      {
        http_request_firewall_custom: { rules: [{ ...unmarked, id: "old1" }, crawlControl] },
        http_request_dynamic_redirect: { rules: [redirect] },
      },
      { commit: true, json: true },
    );
    expect(puts[0]?.body.rules).toEqual([{ ...allow, id: "old1" }, crawlControlWritten as RemoteZoneRule]);
    const output = JSON.parse(lines.join("\n"));
    expect(output.phases[0].rules.map((rule: { action: string }) => rule.action)).toEqual(["adopted", "keep"]);
  });

  it("refuses a phase with two adoption candidates, writes nothing to it and exits 1", async () => {
    const { allow, redirect } = desired();
    const { ref: _ref, ...unmarked } = allow;
    const { puts, lines, exitCode } = await runZone(
      {
        http_request_firewall_custom: {
          rules: [
            { ...unmarked, id: "a" },
            { ...unmarked, id: "b", description: "Allow-list: example.com served surface" },
          ],
        },
        http_request_dynamic_redirect: { rules: [redirect] },
      },
      { commit: true, json: true },
    );
    expect(puts).toEqual([]);
    const [firewall] = JSON.parse(lines.join("\n")).phases;
    expect(firewall.error).toBe("adoption refused — more than one candidate");
    expect(firewall.errorDetail).toContain('"Allow-list: example.com served surface" and "Allow-list: example.com served surface"');
    expect(exitCode).toBe(1);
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
      {
        ref: "b1",
        owner: "foreign",
        action: "keep",
        description: "Redirect blog.example.com to example.com",
        warning: "looks like forge:redirect:apex from before forge marked its rules; if forge wrote it, delete it in the dashboard",
      },
      { ref: "forge:redirect:apex", owner: "forge", action: "created", description: "Redirect www.example.com to example.com" },
    ]);
    expect(exitCode).toBe(0);
  });

  it("adopts an unmarked redirect that is exactly the builder's, in place", async () => {
    const { ref: _ref, ...unmarked } = desired().redirect;
    const { puts, lines } = await runZone(
      {
        http_request_firewall_custom: { rules: [desired().allow] },
        http_request_dynamic_redirect: { rules: [{ ...unmarked, id: "old1", version: "2" }] },
      },
      { commit: true, json: true },
    );
    expect(puts).toEqual([{ phase: "http_request_dynamic_redirect", body: { rules: [{ ...desired().redirect, id: "old1" }] } }]);
    const [, redirect] = JSON.parse(lines.join("\n")).phases;
    expect(redirect.rules.map((rule: { action: string }) => rule.action)).toEqual(["adopted"]);
  });
});

describe("sync zone --check and the report", () => {
  it("names the claimed rule's own description on an adopt row", async () => {
    const config: SiteConfig = {
      ...base,
      zone: { ...base.zone, apex: "example.com", allow: { action: "managed_challenge", paths: ["/", "/fica"], description: "Mine" } },
    };
    const { allow, redirect } = desired(config);
    const { ref: _ref, ...unmarked } = allow;
    const claimed = { ...unmarked, id: "old", description: "Allow-list: example.com served surface" };
    const { lines } = await runZone(
      { http_request_firewall_custom: { rules: [claimed] }, http_request_dynamic_redirect: { rules: [redirect] } },
      { json: true },
      config,
    );
    const [phase] = JSON.parse(lines.join("\n")).phases;
    expect(phase.rules).toEqual([
      { ref: "forge:firewall:allow", owner: "forge", action: "adopt", description: "Allow-list: example.com served surface" },
    ]);
  });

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

  it("shows the Owner column, kept and adopt rows, and the foreign-rule footer in the table", async () => {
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
    expect(table).toContain("adopt on --commit");
    expect(table).toContain("1 foreign rule kept in place. forge never reorders them; Cloudflare advises AI Crawl Control's rule go first.");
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
    expect(table).toContain(
      "ref b1; looks like forge:redirect:apex from before forge marked its rules; if forge wrote it, delete it in the dashboard",
    );
    expect(table).toContain(
      "1 kept rule looks like one forge wrote before it marked its rules. forge never deletes a rule it did not mark: if forge wrote it, delete it in the dashboard.",
    );
  });

  it("warns on an old-style allow-list rule beside forge's own, and --check still passes", async () => {
    const { allow, redirect } = desired();
    const { exitCode, puts, lines } = await runZone(
      { http_request_firewall_custom: { rules: [allow, oldAllow] }, http_request_dynamic_redirect: { rules: [redirect] } },
      { check: true, json: true },
    );
    expect([exitCode, puts]).toEqual([0, []]);
    const [firewall] = JSON.parse(lines.join("\n")).phases;
    expect(firewall.rules[1]).toEqual({
      ref: "old",
      owner: "foreign",
      action: "keep",
      description: "Allow-list: example.com served surface",
      warning: "looks like forge:firewall:allow from before forge marked its rules; if forge wrote it, delete it in the dashboard",
    });
  });

  it("--commit writes a look-alike back unchanged, in place, and keeps its warning", async () => {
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
    expect(firewall.rules[0].warning).toBe(
      "looks like forge:firewall:allow from before forge marked its rules; if forge wrote it, delete it in the dashboard",
    );
    expect(exitCode).toBe(0);
  });

  it("counts look-alikes across phases in one plural footer", async () => {
    const { allow, redirect } = desired();
    const { lines } = await runZone(
      { http_request_firewall_custom: { rules: [allow, oldAllow, crawlControl] }, http_request_dynamic_redirect: { rules: [redirect, blog] } },
      {},
    );
    const table = lines.join("\n");
    expect(table).toContain(
      "2 kept rules look like ones forge wrote before it marked its rules. forge never deletes a rule it did not mark: if forge wrote them, delete them in the dashboard.",
    );
    expect(table).not.toContain("1 kept rule looks like");
    const crawlRow = table.split("\n").find((line) => line.includes(crawlControl.description));
    expect(crawlRow).toContain("ref 9f1c0d");
    expect(crawlRow).not.toContain(";");
  });
});

describe("describeZoneReport", () => {
  it("is the --json document of the same run", async () => {
    const zone = { http_request_firewall_custom: { rules: [crawlControl] }, http_request_dynamic_redirect: { rules: [] } };
    const { lines, configPath, wranglerPath } = await runZone(zone, { json: true }, base, { name: "w" });
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      const phase = String(url).split("/phases/")[1]?.split("/")[0] as keyof typeof zone;
      return Response.json({ success: true, errors: [], messages: [], result: zone[phase] });
    }) as unknown as typeof globalThis.fetch;
    try {
      const run = await reconcileZone({ config: configPath, wrangler: wranglerPath, "zone-id": "zone" }, process.cwd());
      expect(JSON.parse(JSON.stringify(describeZoneReport(run)))).toEqual(JSON.parse(lines.join("\n")));
    } finally {
      globalThis.fetch = original;
    }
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

  it("defaults --wrangler to wrangler.jsonc", () => {
    const flag = createSyncZoneCommand().flags?.wrangler;
    expect([flag?.type, flag?.default]).toEqual(["string", "wrangler.jsonc"]);
  });
});

describe("sync zone — the remote ruleset read", () => {
  async function runJson(answer: () => Response): Promise<{ output: { phases: Record<string, unknown>[] }; exitCode: typeof process.exitCode }> {
    const dir = mkdtempSync(join(tmpdir(), "forge-zone-"));
    roots.push(dir);
    const config = join(dir, "site.ts");
    writeFileSync(config, `export default ${JSON.stringify(base)};\n`, "utf-8");

    const original = globalThis.fetch;
    const before = process.exitCode;
    globalThis.fetch = (async () => answer()) as unknown as typeof globalThis.fetch;
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    try {
      const cmd = createSyncZoneCommand();
      const flags = { config, json: true, "zone-id": "zone" };
      await cmd.run?.([], flags as Parameters<NonNullable<typeof cmd.run>>[1]);
      return { output: JSON.parse(lines.join("\n")), exitCode: process.exitCode };
    } finally {
      globalThis.fetch = original;
      process.exitCode = before ?? 0;
      log.mockRestore();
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

  it("reads a phase with no entry point ruleset as one holding no rules", async () => {
    const { output } = await runJson(() =>
      Response.json({ success: false, errors: [{ code: 10009, message: "not found" }], messages: [], result: null }, { status: 404 }),
    );
    expect(output.phases.map((phase) => phase.remote)).toEqual([[], []]);
  });
});

class ExitSignal extends Error {}

/** Runs `forge cf sync zone` through the real parser with `token` as CLOUDFLARE_API_TOKEN, recording each request and what it printed. */
async function runZoneCli(argv: readonly string[], token: string | undefined): Promise<{ exits: number[]; err: string[]; requests: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "forge-zone-"));
  roots.push(dir);
  const configPath = join(dir, "site.ts");
  writeFileSync(configPath, `export default ${JSON.stringify(base)};\n`, "utf-8");
  const saved = { fetch: globalThis.fetch, token: process.env.CLOUDFLARE_API_TOKEN, log: console.log };
  if (token === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
  else process.env.CLOUDFLARE_API_TOKEN = token;
  const requests: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${String(url)} ${new Headers(init?.headers).get("Authorization")}`);
    return Response.json({ success: false, errors: [{ code: 10009, message: "not found" }], messages: [], result: null }, { status: 404 });
  }) as unknown as typeof globalThis.fetch;
  console.log = () => {};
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
    await execute(createSyncZoneCommand(), ["--config", configPath, "--zone-id", "zone", "--json", ...argv], io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  } finally {
    globalThis.fetch = saved.fetch;
    console.log = saved.log;
    if (saved.token === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = saved.token;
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
        "Error: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Zone → Zone WAF:Edit and Dynamic Redirect:Edit, plus Zone:Read. Make it at https://dash.cloudflare.com/profile/api-tokens",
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
