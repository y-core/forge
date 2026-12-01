/** The resolution conditions wrangler bundles a module Worker under. @internal */
export const WRANGLER_CONDITIONS: readonly string[] = ["workerd", "worker", "browser"];

/** The build condition that resolves each `#relax/*` import to its development module. @internal */
export const DEV_CONDITION = "forge-dev";

/** A `WRANGLER_BUILD_CONDITIONS` value carrying `forge-dev` once, built on wrangler's defaults when `current` is unset. @internal */
export function appendForgeDev(current: string | undefined): string {
  const listed = current === undefined ? [...WRANGLER_CONDITIONS] : current.split(",").map((condition) => condition.trim());
  const kept = listed.filter((condition) => condition.length > 0 && condition !== DEV_CONDITION);
  return [...kept, DEV_CONDITION].join(",");
}

/** The build-time define that arms forge's development modules: `__FORGE_DEV__` replaced by `true`. @internal */
export const FORGE_DEV_DEFINE = { name: "__FORGE_DEV__", value: "true" } as const;

/** `FORGE_DEV_DEFINE` as the value of wrangler's `--define` flag. @internal */
export const FORGE_DEV_DEFINE_ARG = `${FORGE_DEV_DEFINE.name}:${FORGE_DEV_DEFINE.value}`;

/** The filename suffix that marks a development module — an entry point, or a relaxation beside its concern. @internal */
export const DEV_MODULE = /\.dev\.tsx?$/;

/** Whether `file` is a development module by its `*.dev.ts` suffix. @public */
export function isDevModule(file: string): boolean {
  return DEV_MODULE.test(file);
}
