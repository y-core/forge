import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SyncResult } from "../../types";
import { isRunFailing, filterPendingRows } from "../commands";
import { createBuildCommandsHandler } from "./build-commands";
import type { HandlerContext } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function configBeside(packageJson: string | undefined): string {
  const root = mkdtempSync(join(tmpdir(), "forge-build-commands-"));
  roots.push(root);
  if (packageJson !== undefined) writeFileSync(join(root, "package.json"), packageJson);
  writeFileSync(join(root, "wrangler.jsonc"), "{}");
  return join(root, "wrangler.jsonc");
}

const withScripts = (scripts: Record<string, string>) => configBeside(JSON.stringify({ name: "app", scripts }));

type BuildScope = { deploy_command?: string | null } | null;
type BuildSettings = {
  git_repository?: { branch?: string | null } | null;
  production_settings?: BuildScope;
  previews_base_config?: BuildScope;
  previews_enabled?: boolean;
};
type Failure = { status: number; codes?: number[]; message?: string };

type Preview = { preview_id: string; branch: string; auto_build?: boolean; settings?: BuildScope };

interface FakeAccount {
  scripts?: { id: string; tag: string }[];
  settings?: BuildSettings;
  failSettings?: Failure;
  previews?: Preview[];
  failPreviews?: Failure;
  failPreview?: Record<string, Failure>;
}

const envelope = (result: unknown) => new Response(JSON.stringify({ success: true, errors: [], messages: [], result }));

const listing = (result: unknown[]) =>
  new Response(
    JSON.stringify({
      success: true,
      errors: [],
      messages: [],
      result,
      result_info: { page: 1, per_page: 100, count: result.length, total_count: result.length, total_pages: 1 },
    }),
  );

const refusal = ({ status, codes = [], message = "upstream refusal" }: Failure) =>
  new Response(
    JSON.stringify({
      success: false,
      errors: codes.length > 0 ? codes.map((code) => ({ code, message })) : [{ message }],
      messages: [],
      result: null,
    }),
    { status },
  );

function createFakeCloudflare(account: FakeAccount) {
  const sent: { method: string; path: string }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    sent.push({ method: init?.method ?? "GET", path: url.pathname });
    if (url.pathname.endsWith("/workers/scripts")) return envelope(account.scripts ?? [{ id: "worker", tag: "t1" }]);
    if (url.pathname.endsWith("/previews")) return account.failPreviews ? refusal(account.failPreviews) : listing(account.previews ?? []);
    const previewId = url.pathname.match(/\/previews\/([^/]+)$/)?.[1];
    if (previewId !== undefined) return answerPreview(account, decodeURIComponent(previewId));
    return account.failSettings ? refusal(account.failSettings) : envelope({ git_repository: { branch: "production" }, ...account.settings });
  };
  return { fetch, sent };
}

function answerPreview(account: FakeAccount, id: string): Response {
  const failure = account.failPreview?.[id];
  if (failure) return refusal(failure);
  const preview = account.previews?.find((p) => p.preview_id === id);
  return preview ? envelope(preview) : refusal({ status: 404, codes: [7003] });
}

function ctx(fetch: typeof globalThis.fetch): HandlerContext {
  return { auth: { apiToken: "tok", accountId: "acc" }, scriptName: "worker", prefix: "", dryRun: true, fetch };
}

const isBranchRow = (result: SyncResult) => result.binding === "production_branch";

async function reconcile(configPath: string, account: FakeAccount) {
  const cloudflare = createFakeCloudflare(account);
  const handler = createBuildCommandsHandler(configPath);
  const { results, notes } = await handler.reconcile(handler.extract({ name: "worker" }), ctx(cloudflare.fetch));
  return { results: results.filter((r) => !isBranchRow(r)), branch: results.filter(isBranchRow), notes, sent: cloudflare.sent };
}

const production = (deploy_command: string | null | undefined): BuildSettings => ({
  production_settings: deploy_command === undefined ? {} : { deploy_command },
  previews_enabled: false,
});

const row = (action: SyncResult["action"], detail: string): SyncResult => ({
  resourceType: "build_commands",
  binding: "deploy_command",
  remote: true,
  action,
  detail,
});

const PRODUCTION_FIX = "set it to `forge cf apply --commit`, or the package.json script that runs `forge cf deploy`";
const PREVIEWS_FIX = "set it to `forge cf preview`";

describe("createBuildCommandsHandler — the production branch", () => {
  const branchOf = async (git_repository: NonNullable<BuildSettings["git_repository"]> | null) =>
    (await reconcile(withScripts({}), { settings: { ...production("forge cf deploy"), git_repository } })).branch;

  it("reports `production` as in sync", async () => {
    const branch = await branchOf({ branch: "production" });
    expect(branch).toEqual([{ ...row("in-sync", '"production"'), binding: "production_branch" }]);
    expect(filterPendingRows(branch)).toEqual([]);
  });

  it("reports any other branch as drift, so --check fails while a push to main deploys", async () => {
    const branch = await branchOf({ branch: "main" });
    expect(branch).toEqual([
      {
        ...row("drift", 'a push to "main" deploys production — set the production branch to "production" under Settings > Build > Branch control'),
        binding: "production_branch",
      },
    ]);
    expect(filterPendingRows(branch)).toEqual(branch);
  });

  it.each([null, {}, { branch: null }, { branch: " " }])(
    "leaves a branch Cloudflare does not name (%j) pending, never in sync",
    async (repository) => {
      const branch = await branchOf(repository);
      expect(branch.map((r) => r.action)).toEqual(["unavailable"]);
      expect(filterPendingRows(branch)).toEqual(branch);
    },
  );
});

describe("createBuildCommandsHandler — a command that bypasses forge", () => {
  it("reports a production wrangler deploy as drift, so it is pending", async () => {
    const { results } = await reconcile(withScripts({}), { settings: production("npx wrangler deploy") });
    expect(results).toEqual([row("drift", `production · "npx wrangler deploy" runs "npx wrangler deploy" directly — ${PRODUCTION_FIX}`)]);
    expect(filterPendingRows(results)).toEqual(results);
    expect(isRunFailing(results)).toBe(false);
  });

  for (const command of ["npx wrangler versions upload", "npx wrangler preview"]) {
    it(`reports a previews ${command} as drift`, async () => {
      const settings: BuildSettings = {
        production_settings: { deploy_command: "bun run deploy" },
        previews_base_config: { deploy_command: command },
        previews_enabled: true,
      };
      const { results } = await reconcile(withScripts({ deploy: "forge cf deploy" }), { settings });
      expect(results).toEqual([
        row("in-sync", 'production · "bun run deploy"'),
        row("drift", `previews · ${JSON.stringify(command)} runs ${JSON.stringify(command)} directly — ${PREVIEWS_FIX}`),
      ]);
    });
  }

  it("judges an unset command as Cloudflare's default", async () => {
    const { results } = await reconcile(withScripts({}), { settings: production(null) });
    expect(results).toEqual([row("drift", `production · unset, so Workers Builds runs "npx wrangler deploy" directly — ${PRODUCTION_FIX}`)]);
  });

  it("names wrangler reached through a script", async () => {
    const { results } = await reconcile(withScripts({ deploy: "wrangler deploy" }), { settings: production("bun run deploy") });
    expect(results).toEqual([
      row("drift", `production · "bun run deploy" runs "wrangler deploy" directly through script "deploy" — ${PRODUCTION_FIX}`),
    ]);
  });

  it("reports a script package.json does not define", async () => {
    const { results } = await reconcile(withScripts({}), { settings: production("npm run deploy") });
    expect(results).toEqual([
      row("drift", `production · "npm run deploy" runs script "deploy", which package.json does not define — ${PRODUCTION_FIX}`),
    ]);
  });

  it("reports a command that runs no forge deploy", async () => {
    const { results } = await reconcile(withScripts({}), { settings: production("./deploy.sh") });
    expect(results).toEqual([
      row(
        "drift",
        `production · "./deploy.sh" runs neither \`forge cf apply --commit\` nor \`forge cf deploy\` without \`--check\` — ${PRODUCTION_FIX}`,
      ),
    ]);
  });
});

describe("createBuildCommandsHandler — a forge verb wrong for its scope", () => {
  const scoped = (productionCommand: string, previewsCommand: string): BuildSettings => ({
    production_settings: { deploy_command: productionCommand },
    previews_base_config: { deploy_command: previewsCommand },
    previews_enabled: true,
  });
  const SCRIPTS = { deploy: "forge cf deploy", preview: "forge cf preview" };

  it("reports a previews script that runs forge cf deploy as drift, so it is pending", async () => {
    const { results } = await reconcile(withScripts(SCRIPTS), { settings: scoped("bun run deploy", "bun run deploy") });
    expect(results).toEqual([
      row("in-sync", 'production · "bun run deploy"'),
      row("drift", `previews · "bun run deploy" runs \`forge cf deploy\` through script "deploy", which deploys production — ${PREVIEWS_FIX}`),
    ]);
    expect(filterPendingRows(results)).toEqual([results[1]]);
  });

  it("reports a production forge cf preview as drift", async () => {
    const { results } = await reconcile(withScripts(SCRIPTS), { settings: scoped("forge cf preview", "forge cf preview") });
    expect(results).toEqual([
      row("drift", `production · "forge cf preview" runs \`forge cf preview\`, which does not deploy production — ${PRODUCTION_FIX}`),
      row("in-sync", 'previews · "forge cf preview"'),
    ]);
  });

  it("reports a production forge cf upload as drift", async () => {
    const { results } = await reconcile(withScripts({}), { settings: production("forge cf upload") });
    expect(results).toEqual([
      row("drift", `production · "forge cf upload" runs \`forge cf upload\`, which does not deploy production — ${PRODUCTION_FIX}`),
    ]);
  });

  it("keeps a production forge cf apply --commit in sync", async () => {
    const { results } = await reconcile(withScripts({}), { settings: production("forge cf apply --commit") });
    expect(results).toEqual([row("in-sync", 'production · "forge cf apply --commit"')]);
  });

  it("reports a production forge cf apply without --commit as drift, since it deploys nothing", async () => {
    const { results } = await reconcile(withScripts({}), { settings: production("forge cf apply") });
    expect(results).toEqual([
      row(
        "drift",
        `production · "forge cf apply" runs neither \`forge cf apply --commit\` nor \`forge cf deploy\` without \`--check\` — ${PRODUCTION_FIX}`,
      ),
    ]);
  });

  it("reports a production forge cf deploy --check alone as drift, since it judges and deploys nothing", async () => {
    const { results } = await reconcile(withScripts({}), { settings: production("forge cf deploy --check") });
    expect(results).toEqual([
      row(
        "drift",
        `production · "forge cf deploy --check" runs neither \`forge cf apply --commit\` nor \`forge cf deploy\` without \`--check\` — ${PRODUCTION_FIX}`,
      ),
    ]);
  });

  it("keeps a production bun run deploy and a previews forge cf upload in sync", async () => {
    const { results } = await reconcile(withScripts(SCRIPTS), { settings: scoped("bun run deploy", "forge cf upload") });
    expect(results).toEqual([row("in-sync", 'production · "bun run deploy"'), row("in-sync", 'previews · "forge cf upload"')]);
  });

  it("names the previews verbs for a previews command that runs no forge", async () => {
    const { results } = await reconcile(withScripts({}), { settings: scoped("forge cf deploy", "./preview.sh") });
    expect(results[1]).toEqual(
      row("drift", `previews · "./preview.sh" runs neither \`forge cf preview\` nor \`forge cf upload\` without \`--check\` — ${PREVIEWS_FIX}`),
    );
  });
});

describe("createBuildCommandsHandler — a forge verb given arguments it refuses", () => {
  const scoped = (productionCommand: string, previewsCommand: string): BuildSettings => ({
    production_settings: { deploy_command: productionCommand },
    previews_base_config: { deploy_command: previewsCommand },
    previews_enabled: true,
  });

  it("reports a production forge cf deploy passing wrangler flags after -- as drift, so it is pending", async () => {
    const { results } = await reconcile(withScripts({}), { settings: production("npx forge cf deploy -- --env staging") });
    expect(results).toEqual([
      row(
        "drift",
        'production · "npx forge cf deploy -- --env staging" passes "-- --env staging" to `forge cf deploy`, which refuses them before deploying anything — it takes only --env, --check, --secrets; drop them',
      ),
    ]);
    expect(filterPendingRows(results)).toEqual(results);
  });

  it("reports a previews forge cf preview given a flag it does not take, naming the preview verb's flags", async () => {
    const { results } = await reconcile(withScripts({}), { settings: scoped("forge cf deploy", "forge cf preview --name pr-1") });
    expect(results).toEqual([
      row("in-sync", 'production · "forge cf deploy"'),
      row(
        "drift",
        'previews · "forge cf preview --name pr-1" passes "--name pr-1" to `forge cf preview`, which refuses them before deploying anything — it takes only --env, --check, --secrets, --preview-name; drop them',
      ),
    ]);
  });

  it("names the script that passes the arguments", async () => {
    const { results } = await reconcile(withScripts({ deploy: "forge cf deploy -- -e production" }), { settings: production("bun run deploy") });
    expect(results).toEqual([
      row(
        "drift",
        'production · "bun run deploy" passes "-- -e production" to `forge cf deploy` through script "deploy", which refuses them before deploying anything — it takes only --env, --check, --secrets; drop them',
      ),
    ]);
  });

  it("keeps a production forge cf deploy --env and a previews forge cf upload --preview-alias in sync", async () => {
    const { results } = await reconcile(withScripts({}), {
      settings: scoped("forge cf deploy --env production", "forge cf upload --preview-alias pr"),
    });
    expect(results).toEqual([
      row("in-sync", 'production · "forge cf deploy --env production"'),
      row("in-sync", 'previews · "forge cf upload --preview-alias pr"'),
    ]);
  });
});

describe("createBuildCommandsHandler — a command that runs forge", () => {
  it("reports a script running forge cf deploy as in sync, and sends only GETs", async () => {
    const { results, sent } = await reconcile(withScripts({ deploy: "forge cf deploy" }), { settings: production("bun run deploy") });
    expect(results).toEqual([row("in-sync", 'production · "bun run deploy"')]);
    expect(filterPendingRows(results)).toEqual([]);
    expect(sent.map((r) => r.method)).toEqual(["GET", "GET"]);
  });

  it("reports the production row alone when previews are disabled", async () => {
    const settings: BuildSettings = {
      production_settings: { deploy_command: "forge cf deploy" },
      previews_base_config: { deploy_command: "npx wrangler preview" },
      previews_enabled: false,
    };
    const { results } = await reconcile(withScripts({}), { settings });
    expect(results).toEqual([row("in-sync", 'production · "forge cf deploy"')]);
  });
});

describe("createBuildCommandsHandler — what it cannot judge", () => {
  it("refuses a package.json that is not JSON, without a request", async () => {
    const configPath = configBeside("{ not json");
    const { results, sent } = await reconcile(configPath, { settings: production("forge cf deploy") });
    expect(results).toEqual([
      {
        resourceType: "build_commands",
        binding: "deploy_command",
        action: "refused",
        local: true,
        detail: `${join(configPath, "..", "package.json")} is not valid JSON`,
      },
    ]);
    expect(sent).toEqual([]);
  });

  it("reports a Worker that is not deployed as unavailable, not pending", async () => {
    const { results } = await reconcile(withScripts({}), { scripts: [] });
    expect(results).toEqual([
      { resourceType: "build_commands", binding: "deploy_command", action: "unavailable", detail: "worker script · not deployed: worker" },
    ]);
    expect(filterPendingRows(results)).toEqual([]);
  });

  it("reports a Worker with no Workers Builds configuration as unavailable", async () => {
    const { results } = await reconcile(withScripts({}), { failSettings: { status: 404, codes: [7003] } });
    expect(results).toEqual([
      {
        resourceType: "build_commands",
        binding: "deploy_command",
        action: "unavailable",
        detail: "worker script · no Workers Builds configuration for worker",
      },
    ]);
    expect(filterPendingRows(results)).toEqual([]);
  });

  it("leaves a token without Workers CI pending, so --check fails closed while a plain run still passes", async () => {
    const { results, notes } = await reconcile(withScripts({}), { failSettings: { status: 400, codes: [10000] } });
    expect(notes).toBeUndefined();
    expect(results).toHaveLength(1);
    expect(results[0]?.action).toBe("unavailable");
    expect(results[0]?.detail).toContain('"Workers CI"');
    expect(results[0]?.detail).toEndWith("so --check fails until the token holds that permission");
    expect(filterPendingRows(results)).toEqual(results);
    expect(isRunFailing(results)).toBe(false);
  });

  it("reports any other settings failure as an error that fails the run", async () => {
    const { results } = await reconcile(withScripts({}), { failSettings: { status: 409, codes: [1234], message: "Internal failure" } });
    expect(results).toHaveLength(1);
    expect(results[0]?.action).toBe("error");
    expect(isRunFailing(results)).toBe(true);
  });
});

const PREVIEW_BASE: BuildSettings = {
  production_settings: { deploy_command: "forge cf deploy" },
  previews_base_config: { deploy_command: "bunx forge cf preview" },
  previews_enabled: true,
};

const BASE_ROWS = [row("in-sync", 'production · "forge cf deploy"'), row("in-sync", 'previews · "bunx forge cf preview"')];

const preview = (branch: string, deploy_command: string | null, extra: Partial<Preview> = {}): Preview => ({
  preview_id: `id-${branch}`,
  branch,
  auto_build: true,
  settings: { deploy_command },
  ...extra,
});

const previewsOf = (account: Omit<FakeAccount, "settings">, scripts: Record<string, string> = {}) =>
  reconcile(withScripts(scripts), { settings: PREVIEW_BASE, ...account });

describe("createBuildCommandsHandler — each Preview's own command", () => {
  it("reports a Preview running wrangler directly as drift, beside in-sync base rows", async () => {
    const { results } = await previewsOf({ previews: [preview("feature/x", "npx wrangler preview")] });
    expect(results).toEqual([
      ...BASE_ROWS,
      row("drift", `preview "feature/x" · "npx wrangler preview" runs "npx wrangler preview" directly — ${PREVIEWS_FIX}`),
    ]);
  });

  it("reports a Preview whose script runs forge cf preview as in sync", async () => {
    const { results } = await previewsOf({ previews: [preview("b", "bun run preview")] }, { preview: "forge cf preview" });
    expect(results).toEqual([...BASE_ROWS, row("in-sync", 'preview "b" · "bun run preview"')]);
  });

  it("reports a Preview whose script runs forge cf deploy as drift", async () => {
    const { results } = await previewsOf({ previews: [preview("b", "bun run deploy")] }, { deploy: "forge cf deploy" });
    expect(results).toEqual([
      ...BASE_ROWS,
      row("drift", `preview "b" · "bun run deploy" runs \`forge cf deploy\` through script "deploy", which deploys production — ${PREVIEWS_FIX}`),
    ]);
  });

  it("judges an unset command, or unset settings, as Cloudflare's Preview default", async () => {
    const { results } = await previewsOf({ previews: [preview("a", null), preview("b", null, { settings: null })] });
    const unset = 'unset, so Workers Builds runs "npx wrangler preview" directly';
    expect(results.slice(2)).toEqual([
      row("drift", `preview "a" · ${unset} — ${PREVIEWS_FIX}`),
      row("drift", `preview "b" · ${unset} — ${PREVIEWS_FIX}`),
    ]);
  });

  it("skips a Preview that pushes do not build, without reading it, and counts it in a note", async () => {
    const { results, notes, sent } = await previewsOf({ previews: [preview("m", "npx wrangler preview", { auto_build: false })] });
    expect(results).toEqual(BASE_ROWS);
    expect(sent.some((r) => r.path.endsWith("/previews/id-m"))).toBe(false);
    expect(notes).toEqual([
      "1 Preview(s) that pushes do not build went unchecked; a manual build or Deploy Hook still runs its own deploy command",
    ]);
  });

  it("reads no Preview when previews are disabled", async () => {
    const { sent } = await reconcile(withScripts({}), {
      settings: { ...PREVIEW_BASE, previews_enabled: false },
      previews: [preview("a", "npx wrangler preview")],
    });
    expect(sent.some((r) => r.path.includes("/previews"))).toBe(false);
  });

  it("reads a 404 on the listing as no Previews", async () => {
    const { results, notes } = await previewsOf({ failPreviews: { status: 404, codes: [7003] } });
    expect(results).toEqual(BASE_ROWS);
    expect(notes).toBeUndefined();
    expect(isRunFailing(results)).toBe(false);
  });

  it("reports any other listing failure as one error row that fails the run", async () => {
    const { results } = await previewsOf({ failPreviews: { status: 409, codes: [1234] } });
    expect(results).toHaveLength(3);
    expect(results[2]?.action).toBe("error");
    expect(results[2]?.detail).toContain("previews");
    expect(isRunFailing(results)).toBe(true);
  });

  it("adds a pending row for a listing refused for auth, keeping the base rows", async () => {
    const { results, notes } = await previewsOf({ failPreviews: { status: 400, codes: [10000] } });
    expect(notes).toBeUndefined();
    expect(results.slice(0, BASE_ROWS.length)).toEqual(BASE_ROWS);
    const refused = results.slice(BASE_ROWS.length);
    expect(refused).toHaveLength(1);
    expect(refused[0]?.detail).toContain("Workers CI");
    expect(refused[0]?.detail).toContain("unchecked");
    expect(filterPendingRows(refused)).toEqual(refused);
  });

  it("skips a Preview deleted after the listing and reports the rest", async () => {
    const { results } = await previewsOf({
      previews: [preview("a", "forge cf preview"), preview("b", "forge cf preview")],
      failPreview: { "id-a": { status: 404, codes: [7003] } },
    });
    expect(results).toEqual([...BASE_ROWS, row("in-sync", 'preview "b" · "forge cf preview"')]);
  });

  it("reports any other failure reading one Preview as an error row naming its branch", async () => {
    const { results } = await previewsOf({
      previews: [preview("a", "forge cf preview"), preview("b", "forge cf preview")],
      failPreview: { "id-b": { status: 409, codes: [1234] } },
    });
    expect(results[2]).toEqual(row("in-sync", 'preview "a" · "forge cf preview"'));
    expect(results[3]?.action).toBe("error");
    expect(results[3]?.detail).toContain('preview "b"');
  });

  it("reports Previews in branch order", async () => {
    const { results } = await previewsOf({ previews: [preview("b", "forge cf preview"), preview("a", "forge cf preview")] });
    expect(results.slice(2).map((r) => r.detail)).toEqual(['preview "a" · "forge cf preview"', 'preview "b" · "forge cf preview"']);
  });

  it("escapes quotes and control characters in a branch name", async () => {
    const { results } = await previewsOf({ previews: [preview('x"\n', "forge cf preview", { preview_id: "p" })] });
    expect(results[2]?.detail).toContain('preview "x\\"\\n"');
    expect(results[2]?.detail).not.toContain("\n");
  });

  it("sends only GETs", async () => {
    const { sent } = await previewsOf({ previews: [preview("a", "forge cf preview"), preview("m", "x", { auto_build: false })] });
    expect(sent.length).toBeGreaterThan(3);
    expect(sent.every((r) => r.method === "GET")).toBe(true);
  });
});
