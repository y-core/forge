import { describe, expect, it } from "bun:test";

import { CliError } from "../cli/errors";
import { readCfApiToken, readCfAuth } from "./auth";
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

const auth = (env: CfCredentialEnv) => refusal(() => readCfAuth(env, SCOPE));

describe("readCfAuth", () => {
  it("answers both variables when both are set", () => {
    expect(readCfAuth({ CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "tok" }, SCOPE)).toEqual({ accountId: "acct", apiToken: "tok" });
  });

  it("names the account id alone, and the scope, when only it is missing", () => {
    const error = auth({ CLOUDFLARE_API_TOKEN: "tok" });
    expect(error.kind).toBe("invalid-args");
    expect(error.message).toBe(`CLOUDFLARE_ACCOUNT_ID is not set. Export it; the token needs ${SCOPE}. ${TOKEN_PAGE}`);
  });

  it("names the token alone when only it is missing, and never the account id's value", () => {
    const error = auth({ CLOUDFLARE_ACCOUNT_ID: "acct-value" });
    expect(error.message).toBe(`CLOUDFLARE_API_TOKEN is not set. Export it; the token needs ${SCOPE}. ${TOKEN_PAGE}`);
    expect(error.message).not.toContain("acct-value");
  });

  it("names both in one message when neither is set", () => {
    expect(auth({}).message).toBe(
      `CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are not set. Export both; the token needs ${SCOPE}. ${TOKEN_PAGE}`,
    );
  });

  it("counts an empty string as unset", () => {
    expect(auth({ CLOUDFLARE_ACCOUNT_ID: "", CLOUDFLARE_API_TOKEN: "tok" }).message).toStartWith("CLOUDFLARE_ACCOUNT_ID is not set.");
    expect(auth({ CLOUDFLARE_ACCOUNT_ID: "", CLOUDFLARE_API_TOKEN: "" }).message).toStartWith(
      "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are not set.",
    );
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
