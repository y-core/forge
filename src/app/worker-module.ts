import { Forge } from "./forge-app";
import { answerFailuresAsMaintenance } from "./maintenance";
import type { AppOptions, WorkerModule, WorkerModuleOptions } from "./types";

function createRefusingApp<Bindings extends object>(thrown: unknown, logger: AppOptions<Bindings>["logger"]): Forge<Bindings> {
  const app = new Forge<Bindings>(logger);
  answerFailuresAsMaintenance(app);
  app.use("*", () => {
    throw thrown;
  });
  return app;
}

/** Wraps a synchronous `build` as a Workers module, building the app once from the first request's `env`; a build that throws answers the hardened `500`, or the `503` while `MAINTENANCE_MODE` is set, and runs again on the next request. @public */
export function createWorkerModule<Bindings extends object>(
  build: (env: Bindings) => Forge<Bindings>,
  options?: WorkerModuleOptions<Bindings>,
): WorkerModule<Bindings> {
  let app: Forge<Bindings> | undefined;
  return {
    async fetch(request, env, executionCtx) {
      try {
        app ??= build(env);
      } catch (thrown) {
        return createRefusingApp(thrown, options?.logger).fetch(request, env, executionCtx);
      }
      return app.fetch(request, env, executionCtx);
    },
  };
}
