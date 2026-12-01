import { describe, expect, it } from "bun:test";

import { createCfClient } from "../../api/client";
import { readBuildSettings, readPreviews } from "./build-settings";
import type { HandlerContext } from "./types";

function readWith(scripts: { id: string; tag: string }[], settings: Response) {
  const fetch: typeof globalThis.fetch = async (input) =>
    String(input).endsWith("/workers/scripts")
      ? new Response(JSON.stringify({ success: true, errors: [], messages: [], result: scripts }))
      : settings;
  const ctx: HandlerContext = {
    auth: { apiToken: "tok", accountId: "acc" },
    scriptName: "worker",
    prefix: "",
    dryRun: true,
    rotate: new Set<string>(),
    fetch,
  };
  return readBuildSettings(createCfClient(ctx.auth, fetch), ctx);
}

const settings = (result: unknown) => new Response(JSON.stringify({ success: true, errors: [], messages: [], result }));

const deployed = [{ id: "worker", tag: "t1" }];

describe("readBuildSettings", () => {
  it("finds a Worker that is not deployed unavailable", async () => {
    expect(await readWith([], settings({}))).toEqual({ kind: "unavailable", detail: "not deployed: worker" });
  });

  it("finds a Worker whose settings read is a 404 without a Builds configuration", async () => {
    const notFound = new Response(JSON.stringify({ success: false, errors: [{ code: 7003, message: "no" }], messages: [], result: null }), {
      status: 404,
    });
    expect(await readWith(deployed, notFound)).toEqual({ kind: "unavailable", detail: "no Workers Builds configuration for worker" });
  });

  it("drops the previews scope when previews are disabled", async () => {
    const read = await readWith(deployed, settings({ production_settings: {}, previews_base_config: {}, previews_enabled: false }));
    expect(read.kind === "read" && read.scopes.map((s) => s.key)).toEqual(["production_settings"]);
  });

  it("reads both scopes and the settings path when previews are enabled", async () => {
    const read = await readWith(deployed, settings({ production_settings: {}, previews_base_config: {}, previews_enabled: true }));
    expect(read.kind).toBe("read");
    if (read.kind !== "read") return;
    expect(read.path).toBe("/accounts/acc/builds/workers/t1");
    expect(read.tag).toBe("t1");
    expect(read.scopes.map((s) => s.label)).toEqual(["production", "previews"]);
  });

  it("finds a Worker with neither scope set unavailable", async () => {
    expect(await readWith(deployed, settings({}))).toEqual({ kind: "unavailable", detail: "no Workers Builds configuration for worker" });
  });
});

function previewsWith(answer: (url: URL) => Response) {
  const searches: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    searches.push(`${url.pathname}${url.search}`);
    return answer(url);
  };
  const read = readPreviews(createCfClient({ apiToken: "tok" }, fetch), "acc", "t1");
  return { read, searches };
}

const page = (result: unknown, n: number, totalPages: number) =>
  new Response(
    JSON.stringify({
      success: true,
      errors: [],
      messages: [],
      result,
      result_info: { page: n, per_page: 100, count: 1, total_count: totalPages, total_pages: totalPages },
    }),
  );

const failure = (status: number, code: number) =>
  new Response(JSON.stringify({ success: false, errors: [{ code, message: "no" }], messages: [], result: null }), { status });

describe("readPreviews", () => {
  it("reads every page of the listing", async () => {
    const { read, searches } = previewsWith((url) => {
      if (url.pathname.endsWith("/previews")) {
        const n = Number(url.searchParams.get("page"));
        return page([{ preview_id: `p${n}`, branch: `b${n}`, auto_build: true }], n, 2);
      }
      return settings({ settings: { deploy_command: `cmd ${url.pathname.split("/").pop()}` } });
    });
    expect(await read).toEqual({
      kind: "read",
      previews: [
        { kind: "read", branch: "b1", deployCommand: "cmd p1" },
        { kind: "read", branch: "b2", deployCommand: "cmd p2" },
      ],
      manualOnly: 0,
    });
    expect(searches[1]).toContain("page=2");
  });

  it("fetches a Preview whose auto_build is absent", async () => {
    const { read, searches } = previewsWith((url) =>
      url.pathname.endsWith("/previews") ? page([{ preview_id: "p", branch: "b" }], 1, 1) : settings({ settings: null }),
    );
    expect(await read).toEqual({ kind: "read", previews: [{ kind: "read", branch: "b", deployCommand: undefined }], manualOnly: 0 });
    expect(searches.at(-1)).toEndWith("/accounts/acc/builds/workers/t1/previews/p");
  });

  it("reads a 404 on the listing as no Previews", async () => {
    const { read } = previewsWith(() => failure(404, 7003));
    expect(await read).toEqual({ kind: "read", previews: [], manualOnly: 0 });
  });

  it("reports any other listing failure as list-failed", async () => {
    const { read } = previewsWith(() => failure(500, 1234));
    expect((await read).kind).toBe("list-failed");
  });
});
