import { CliError } from "../cli/errors";
import type { CfAuth } from "./types";
import type { CfCredentialEnv } from "./types";

const TOKEN_PAGE = "https://dash.cloudflare.com/profile/api-tokens";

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

/** The Cloudflare credentials from `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, as wrangler reads them; an empty variable counts as unset. @internal */
export function readCfAuth(env: CfCredentialEnv, scope: string): CfAuth {
  const accountId = present(env, "CLOUDFLARE_ACCOUNT_ID");
  const apiToken = present(env, "CLOUDFLARE_API_TOKEN");
  if (accountId === null || apiToken === null) {
    refuseMissing(
      [accountId === null ? "CLOUDFLARE_ACCOUNT_ID" : null, apiToken === null ? "CLOUDFLARE_API_TOKEN" : null].filter((name) => name !== null),
      scope,
    );
  }
  return { accountId, apiToken };
}
