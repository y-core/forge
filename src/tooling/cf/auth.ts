import { CliError } from "../cli/errors";
import { createCfClient } from "./api/client";
import { ACCOUNTS_PATH, CF_ERROR_CODES, MEMBERSHIPS_PATH } from "./api/endpoints";
import { classifyCfError } from "./api/errors";
import { CF_OPERATIONS } from "./api/operations";
import type { CfApiClientError } from "./api/types";
import type { CfAuth } from "./types";
import type { CfAuthRequest } from "./types";
import type { CfCredentialEnv } from "./types";

const TOKEN_PAGE = "https://dash.cloudflare.com/profile/api-tokens";

const ACCOUNT_ID = /^[A-Za-z0-9_-]+$/;

const NAME_ONE = "name the one to use as `account_id` in the wrangler config or as CLOUDFLARE_ACCOUNT_ID";

interface CfAccount {
  readonly id: string;
  readonly name: string;
}

function present(env: CfCredentialEnv, name: string): string | null {
  const value = env[name];
  return value === undefined || value === "" ? null : value;
}

function refuseMissing(missing: readonly string[], scope: string): never {
  const names = missing.join(" and ");
  const verb = missing.length === 1 ? "is" : "are";
  throw new CliError(
    "invalid-args",
    `${names} ${verb} not set. Export ${missing.length === 1 ? "it" : "both"}; the token needs ${scope}. Make it at ${TOKEN_PAGE}`,
  );
}

/** The Cloudflare API token from `CLOUDFLARE_API_TOKEN`, refused naming the variable and the `scope` the token needs, never a value. @internal */
export function readCfApiToken(env: CfCredentialEnv, scope: string): string {
  const apiToken = present(env, "CLOUDFLARE_API_TOKEN");
  if (apiToken === null) refuseMissing(["CLOUDFLARE_API_TOKEN"], scope);
  return apiToken;
}

function checkedAccountId(accountId: string, source: string): string {
  if (ACCOUNT_ID.test(accountId)) return accountId;
  throw new CliError("invalid-args", `${source} is not a Cloudflare account id: it holds a character other than a letter, a digit, - or _`);
}

function describeLookupFailure(e: CfApiClientError, scope: string): string {
  const code = e.cfErrors?.[0]?.code;
  const coded = code === undefined ? "" : ` · code ${code}`;
  switch (classifyCfError(e)) {
    case "auth":
      return `Cloudflare refused CLOUDFLARE_API_TOKEN: it is invalid, or cannot list accounts (it needs ${scope})${coded}`;
    case "network":
      return `network error — ${e.message}; the token needs ${scope}`;
    case "not-found":
    case "other":
      return `${e.message}${code === undefined ? "" : ` (Cloudflare error ${code})`}; the token needs ${scope}`;
  }
}

function refuseLookup(e: CfApiClientError, scope: string): never {
  throw new CliError("external", `listing the accounts CLOUDFLARE_API_TOKEN reaches failed: ${describeLookupFailure(e, scope)}; or ${NAME_ONE}`, {
    cause: e,
  });
}

function membershipsInaccessible(e: CfApiClientError): boolean {
  return (e.cfErrors ?? []).some((entry) => (CF_ERROR_CODES.membershipsInaccessible as readonly number[]).includes(entry.code));
}

async function lookUpAccounts(apiToken: string, scope: string, fetch: typeof globalThis.fetch | undefined): Promise<readonly CfAccount[]> {
  const client = createCfClient({ apiToken }, fetch);
  const [accounts, memberships] = await Promise.all([
    client.list(ACCOUNTS_PATH, CF_OPERATIONS.listAccounts),
    client.list(MEMBERSHIPS_PATH, CF_OPERATIONS.listMemberships),
  ]);
  if (!accounts.ok) refuseLookup(accounts.error, scope);
  if (memberships.ok) {
    const member = new Set(memberships.data.map((membership) => membership.account.id));
    return accounts.data.filter((account) => member.has(account.id));
  }
  if (membershipsInaccessible(memberships.error) && accounts.data.length > 0) return accounts.data;
  return refuseLookup(memberships.error, scope);
}

function underCi(env: CfCredentialEnv): boolean {
  return env.CI !== "false" && (present(env, "CI") !== null || present(env, "WORKERS_CI") !== null);
}

function chooseAccount(accounts: readonly CfAccount[], env: CfCredentialEnv, scope: string): string {
  const [only, ...others] = accounts;
  if (only !== undefined && others.length === 0) return only.id;
  if (only === undefined) {
    throw new CliError(
      "invalid-args",
      `CLOUDFLARE_API_TOKEN reaches no Cloudflare account: give it ${scope} on one at ${TOKEN_PAGE}, or ${NAME_ONE}`,
    );
  }
  const redact = underCi(env);
  const lines = accounts.map((account) => `  ${redact ? "(name withheld under CI)" : account.name}: ${account.id}`);
  throw new CliError(
    "invalid-args",
    [`CLOUDFLARE_API_TOKEN reaches ${accounts.length} Cloudflare accounts; ${NAME_ONE}. The token needs ${scope}:`, ...lines].join("\n"),
  );
}

/** The Cloudflare credentials as wrangler resolves them: the token from `CLOUDFLARE_API_TOKEN`, and the account from the config's `account_id`, else `CLOUDFLARE_ACCOUNT_ID`, else the one account the token reaches. @internal */
export async function resolveCfAuth(request: CfAuthRequest): Promise<CfAuth> {
  const { env, scope } = request;
  const apiToken = readCfApiToken(env, scope);
  if (request.accountId !== undefined && request.accountId !== "") {
    return { apiToken, accountId: checkedAccountId(request.accountId, "the wrangler config's `account_id`") };
  }
  const fromEnv = present(env, "CLOUDFLARE_ACCOUNT_ID");
  if (fromEnv !== null) return { apiToken, accountId: checkedAccountId(fromEnv, "CLOUDFLARE_ACCOUNT_ID") };
  return { apiToken, accountId: chooseAccount(await lookUpAccounts(apiToken, scope, request.fetch), env, scope) };
}
