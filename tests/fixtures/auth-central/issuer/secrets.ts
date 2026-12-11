import { defineSecrets } from "@y-core/forge/config";

/** The auth host's two key roots: `APP_KEY` signs its session and CSRF tokens, `AUTH_KEY` the auth tokens. */
export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "at-rest" }] },
});
