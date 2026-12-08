import { WorkerEntrypoint } from "cloudflare:workers";

import { answerSiteverify } from "../../turnstile-stand-in";
import { backChannel, createIssuerApp } from "./app";
import type { IssuerEnv } from "./app";

globalThis.fetch = answerSiteverify(globalThis.fetch);

const app = createIssuerApp();

/** The public Worker: the auth host's pages, `/authorize` and `/signout`. It never serves the back channel. */
export default { fetch: (request: Request, env: IssuerEnv, ctx: ExecutionContext): Promise<Response> => app.fetch(request, env, ctx) };

// It declares no `fetch`, so nothing reaches it over HTTP: only an app's `AUTH` service binding calls its methods.
/** The back channel's entrypoint, each RPC method delegating to the service with this call's `env` and `waitUntil`. */
export class AuthBackChannel extends WorkerEntrypoint<IssuerEnv> {
  token(input: unknown) {
    return backChannel.token(input, this.#call());
  }

  resolve(input: unknown) {
    return backChannel.resolve(input, this.#call());
  }

  revoke(input: unknown) {
    return backChannel.revoke(input, this.#call());
  }

  deletions(input: unknown) {
    return backChannel.deletions(input, this.#call());
  }

  userExists(input: unknown) {
    return backChannel.userExists(input, this.#call());
  }

  #call() {
    return { env: this.env, waitUntil: (work: Promise<unknown>) => this.ctx.waitUntil(work) };
  }
}
