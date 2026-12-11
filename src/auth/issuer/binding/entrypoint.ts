import type {
  AuthBackChannelCall,
  AuthBackChannelEntrypoint,
  AuthBackChannelEntrypointBase,
  AuthBackChannelEntrypointMethods,
  AuthBackChannelService,
} from "./types";

/** Builds the back channel's entrypoint class over `Base`, each RPC method handing its input, `env` and `waitUntil` to `service`. @public */
export function createAuthBackChannelEntrypoint<Bindings = Record<string, unknown>>(
  Base: AuthBackChannelEntrypointBase<Bindings>,
  service: AuthBackChannelService<Bindings>,
): AuthBackChannelEntrypoint<Bindings> {
  return class extends Base implements AuthBackChannelEntrypointMethods<Bindings> {
    readonly #call: AuthBackChannelCall<Bindings>;

    constructor(ctx: ExecutionContext, env: Bindings) {
      super(ctx, env);
      this.#call = { env, waitUntil: (work) => ctx.waitUntil(work) };
    }

    token(input: unknown) {
      return service.token(input, this.#call);
    }

    resolve(input: unknown) {
      return service.resolve(input, this.#call);
    }

    revoke(input: unknown) {
      return service.revoke(input, this.#call);
    }

    deletions(input: unknown) {
      return service.deletions(input, this.#call);
    }

    userExists(input: unknown) {
      return service.userExists(input, this.#call);
    }
  };
}
