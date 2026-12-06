import { describe, expect, it } from "bun:test";

import { CliError } from "../cli/errors";
import { readCfApiToken, resolveCfAuth } from "./auth";
import type { CfCredentialEnv } from "./types";

const SCOPE = "Account → Workers Scripts → Edit";
const TOKEN_PAGE = "Make it at https://dash.cloudflare.com/profile/api-tokens";

function refusal(read: () => unknown): CliError {
  try {
    read();
  } catch (error) {
    if (error instanceof CliError) return error;
    throw error;
  }
  throw new Error("the reader did not refuse");
}

async function asyncRefusal(read: () => Promise<unknown>): Promise<CliError> {
  try {
    await read();
  } catch (error) {
    if (error instanceof CliError) return error;
    throw error;
  }
  throw new Error("the resolver did not refuse");
}

const auth = (env: CfCredentialEnv) => asyncRefusal(() => resolveCfAuth({ env, scope: SCOPE }));

describe("resolveCfAuth", () => {
  it("answers both variables when both are set", async () => {
    expect(await resolveCfAuth({ env: { CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "tok" }, scope: SCOPE })).toEqual({
      accountId: "acct",
      apiToken: "tok",
    });
  });

  it("names the token alone when it is missing, and never the account id's value", async () => {
    const error = await auth({ CLOUDFLARE_ACCOUNT_ID: "acct-value" });
    expect(error.kind).toBe("invalid-args");
    expect(error.message).toBe(`CLOUDFLARE_API_TOKEN is not set. Export it; the token needs ${SCOPE}. ${TOKEN_PAGE}`);
    expect(error.message).not.toContain("acct-value");
  });

  it("counts an empty token as unset", async () => {
    expect((await auth({ CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "" })).message).toStartWith("CLOUDFLARE_API_TOKEN is not set.");
  });
});

const TOKEN = "token-never-printed";
const ACCOUNTS = "https://api.cloudflare.com/client/v4/accounts";
const MEMBERSHIPS = "https://api.cloudflare.com/client/v4/memberships";
const NAMING = "name the one to use as `account_id` in the wrangler config or as CLOUDFLARE_ACCOUNT_ID";

interface Account {
  readonly id: string;
  readonly name: string;
}

const ACME: Account = { id: "acct-acme", name: "Acme" };
const BETA: Account = { id: "acct-beta", name: "Beta" };

/** One page of a listing, its `result_info` counting `total` rows over pages of 50. */
const page = (result: unknown[], total = result.length) =>
  Response.json({ success: true, errors: [], messages: [], result, result_info: { per_page: 50, count: result.length, total_count: total } });

// A 4xx that is not 429, so the client does not retry it on the real clock.
const refused = (code: number) =>
  Response.json({ success: false, errors: [{ code, message: `cloudflare error ${code}` }], messages: [], result: null }, { status: 403 });

type Listing = (page: number) => Response;

const listing =
  (...accounts: Account[]): Listing =>
  () =>
    page([...accounts]);
const memberOf =
  (...accounts: Account[]): Listing =>
  () =>
    page(accounts.map((account) => ({ account })));

/** A Cloudflare answering the account lookup's two listings, recording each request and the credential it carried. */
function cloudflare(listings: { accounts: Listing; memberships: Listing }): {
  fetch: typeof globalThis.fetch;
  sent: { url: string; authorization: string | null }[];
} {
  const sent: { url: string; authorization: string | null }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    sent.push({ url: String(input), authorization: new Headers(init?.headers).get("Authorization") });
    const answer = `${url.origin}${url.pathname}` === ACCOUNTS ? listings.accounts : listings.memberships;
    return answer(Number(url.searchParams.get("page")));
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const resolveWith = (fetch: typeof globalThis.fetch, env: CfCredentialEnv, accountId?: string) =>
  resolveCfAuth({ env: { CLOUDFLARE_API_TOKEN: TOKEN, ...env }, scope: SCOPE, accountId, fetch });

describe("resolveCfAuth — which account", () => {
  const ONE = { accounts: listing(ACME), memberships: memberOf(ACME) };

  it.each([
    {
      case: "the config's account_id over CLOUDFLARE_ACCOUNT_ID",
      accountId: "cfg-acct",
      env: { CLOUDFLARE_ACCOUNT_ID: "env-acct" },
      expected: "cfg-acct",
    },
    { case: "CLOUDFLARE_ACCOUNT_ID over the lookup", accountId: undefined, env: { CLOUDFLARE_ACCOUNT_ID: "env-acct" }, expected: "env-acct" },
    {
      case: "CLOUDFLARE_ACCOUNT_ID when the config's account_id is empty",
      accountId: "",
      env: { CLOUDFLARE_ACCOUNT_ID: "env-acct" },
      expected: "env-acct",
    },
  ])("takes $case, asking Cloudflare nothing", async ({ accountId, env, expected }) => {
    const { fetch, sent } = cloudflare(ONE);
    expect([await resolveWith(fetch, env, accountId), sent]).toEqual([{ apiToken: TOKEN, accountId: expected }, []]);
  });

  it("looks the account up when the config's account_id and CLOUDFLARE_ACCOUNT_ID are both empty", async () => {
    const { fetch, sent } = cloudflare(ONE);
    expect([await resolveWith(fetch, { CLOUDFLARE_ACCOUNT_ID: "" }, ""), sent.length]).toEqual([{ apiToken: TOKEN, accountId: ACME.id }, 2]);
  });

  it.each([
    {
      case: "the config's account_id, though CLOUDFLARE_ACCOUNT_ID is valid",
      accountId: "acct/../other",
      env: { CLOUDFLARE_ACCOUNT_ID: "env-acct" },
      message: "the wrangler config's `account_id` is not a Cloudflare account id: it holds a character other than a letter, a digit, - or _",
    },
    {
      case: "CLOUDFLARE_ACCOUNT_ID",
      accountId: undefined,
      env: { CLOUDFLARE_ACCOUNT_ID: "acct/../other" },
      message: "CLOUDFLARE_ACCOUNT_ID is not a Cloudflare account id: it holds a character other than a letter, a digit, - or _",
    },
  ])("refuses an invalid value in $case without echoing it, before any request", async ({ accountId, env, message }) => {
    const { fetch, sent } = cloudflare(ONE);
    const error = await asyncRefusal(() => resolveWith(fetch, env, accountId));
    expect([error.kind, error.message, error.message.includes("acct/../other"), sent]).toEqual(["invalid-args", message, false, []]);
  });

  it("uses the one account the token both lists and is a member of, asking both listings 50 to a page with the token", async () => {
    const { fetch, sent } = cloudflare({ accounts: listing(ACME, BETA), memberships: memberOf(ACME) });
    const resolved = await resolveWith(fetch, {});
    expect([resolved, sent.toSorted((a, b) => a.url.localeCompare(b.url))]).toEqual([
      { apiToken: TOKEN, accountId: ACME.id },
      [
        { url: `${ACCOUNTS}?per_page=50&page=1`, authorization: `Bearer ${TOKEN}` },
        { url: `${MEMBERSHIPS}?per_page=50&page=1`, authorization: `Bearer ${TOKEN}` },
      ],
    ]);
  });

  it("reads every page of the accounts, finding the member account on page 2", async () => {
    const strangers = Array.from({ length: 50 }, (_, i) => ({ id: `acct-${i}`, name: `Stranger ${i}` }));
    const accounts: Listing = (at) => (at === 1 ? page(strangers, 51) : page([BETA], 51));
    const { fetch, sent } = cloudflare({ accounts, memberships: memberOf(BETA) });
    const resolved = await resolveWith(fetch, {});
    expect([resolved, sent.map((request) => request.url).filter((url) => url.startsWith(`${ACCOUNTS}?`))]).toEqual([
      { apiToken: TOKEN, accountId: BETA.id },
      [`${ACCOUNTS}?per_page=50&page=1`, `${ACCOUNTS}?per_page=50&page=2`],
    ]);
  });

  it.each([9106, 10000])("falls back to the accounts listing when memberships is refused with code %d", async (code) => {
    const { fetch } = cloudflare({ accounts: listing(ACME), memberships: () => refused(code) });
    expect(await resolveWith(fetch, {})).toEqual({ apiToken: TOKEN, accountId: ACME.id });
  });
});

describe("resolveCfAuth — refusing the lookup's answer", () => {
  const SEVERAL = { accounts: listing(ACME, BETA), memberships: memberOf(ACME, BETA) };

  it("refuses several accounts, listing each as name: id, and never the token", async () => {
    const { fetch } = cloudflare(SEVERAL);
    const error = await asyncRefusal(() => resolveWith(fetch, {}));
    expect(error.kind).toBe("invalid-args");
    expect(error.message).toContain("`account_id`");
    expect(error.message).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(error.message).toContain(SCOPE);
    expect(error.message).toContain("\n  Acme: acct-acme\n  Beta: acct-beta");
    expect(error.message).not.toContain(TOKEN);
  });

  it.each([
    { case: "CI=true", env: { CI: "true" }, redacted: true },
    { case: "WORKERS_CI=1", env: { WORKERS_CI: "1" }, redacted: true },
    { case: "CI=false", env: { CI: "false" }, redacted: false },
  ])("lists several accounts' names only when not under CI — $case", async ({ env, redacted }) => {
    const { fetch } = cloudflare(SEVERAL);
    const { message } = await asyncRefusal(() => resolveWith(fetch, env));
    expect([message.includes("Acme"), message.includes("Beta"), message.includes("acct-acme"), message.includes("acct-beta")]).toEqual([
      !redacted,
      !redacted,
      true,
      true,
    ]);
  });

  it("refuses a token reaching no account, naming the scope to grant", async () => {
    const { fetch } = cloudflare({ accounts: listing(ACME), memberships: memberOf() });
    const error = await asyncRefusal(() => resolveWith(fetch, {}));
    expect([error.kind, error.message]).toEqual([
      "invalid-args",
      `CLOUDFLARE_API_TOKEN reaches no Cloudflare account: give it ${SCOPE} on one at https://dash.cloudflare.com/profile/api-tokens, or ${NAMING}`,
    ]);
  });

  it.each([
    { case: "memberships with a code that is not inaccessibility", listings: { accounts: listing(ACME), memberships: () => refused(9109) } },
    { case: "the accounts listing", listings: { accounts: () => refused(9109), memberships: memberOf(ACME) } },
  ])("refuses a failed lookup of $case as external, naming CLOUDFLARE_API_TOKEN and the scope", async ({ listings }) => {
    const { fetch } = cloudflare(listings);
    const error = await asyncRefusal(() => resolveWith(fetch, {}));
    expect(error.kind).toBe("external");
    expect(error.message).toContain("CLOUDFLARE_API_TOKEN");
    expect(error.message).toContain(SCOPE);
    expect(error.message).not.toContain(TOKEN);
  });
});

describe("readCfApiToken", () => {
  it("answers the token alone", () => {
    expect(readCfApiToken({ CLOUDFLARE_API_TOKEN: "tok" }, SCOPE)).toBe("tok");
  });

  it("refuses an unset or empty token naming the variable and the scope", () => {
    expect(refusal(() => readCfApiToken({ CLOUDFLARE_API_TOKEN: "" }, SCOPE)).message).toBe(
      `CLOUDFLARE_API_TOKEN is not set. Export it; the token needs ${SCOPE}. ${TOKEN_PAGE}`,
    );
  });
});
