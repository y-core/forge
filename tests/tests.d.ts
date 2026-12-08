// A fixture imports a SQL file as text, which the Worker bundler loads.
declare module "*.sql" {
  const sql: string;
  export default sql;
}

// A fixture serves a named entrypoint, which only a service binding reaches.
declare module "cloudflare:workers" {
  export abstract class WorkerEntrypoint<Env = unknown> {
    protected readonly ctx: ExecutionContext;
    protected readonly env: Env;
    constructor(ctx: ExecutionContext, env: Env);
    fetch?(request: Request): Response | Promise<Response>;
  }
}
