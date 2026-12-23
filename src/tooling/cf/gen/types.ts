/** One binding kind: where it lives in config, how its name is read, and its TS type, fixed or read from the entry. @internal */
export interface BindingDef {
  configKey: string;
  nameField: "binding" | "name";
  tsType: string | ((entry: Readonly<Record<string, unknown>>) => string);
  shape: "list" | "object";
  label: string;
  message: string;
}

/** One emitted schema entry: a binding/var key and its valibot expression. @internal */
export interface Entry {
  name: string;
  expr: string;
}

/** Host policy layered over the generated schema. @public */
export interface GenOptions {
  optional: Set<string>;
  refinements: Record<string, { minLength?: number }>;
  bindingCheck: string;
}

/** One rate-limit binding's window, as wrangler's `simple` declares it. @internal */
export interface RateLimitWindow {
  limit: number;
  period: 10 | 60;
}
