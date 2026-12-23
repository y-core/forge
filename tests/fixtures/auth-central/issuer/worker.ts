import { createAuthBackChannelEntrypoint } from "@y-core/forge/auth/issuer";
import { WorkerEntrypoint } from "cloudflare:workers";

import { answerSiteverify } from "../../turnstile-stand-in";
import { backChannel, createIssuerApp } from "./app";
import type { IssuerEnv } from "./app";

// Stated here and not read from the env, so a Worker bound to another secret is refused, as Cloudflare would.
globalThis.fetch = answerSiteverify(globalThis.fetch, "auth-central-secret-key");

const app = createIssuerApp();

/** The public Worker: the auth host's pages, `/authorize` and `/signout`. It never serves the back channel. */
export default { fetch: (request: Request, env: IssuerEnv, ctx: ExecutionContext): Promise<Response> => app.fetch(request, env, ctx) };

/** The back channel's entrypoint, which only an app's `AUTH` service binding reaches. */
/* dead-code-allow: unused-export — workerd loads it by name, as the `entrypoint` the apps' wrangler.jsonc service bindings name */
export const AuthBackChannel = createAuthBackChannelEntrypoint(WorkerEntrypoint<IssuerEnv>, backChannel);
