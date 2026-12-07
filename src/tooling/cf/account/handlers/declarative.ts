import type { ResourceType, SyncResult, WranglerConfig } from "../../types";
import type { ReconcileResult, ResourceHandler } from "./types";
import type { Verification } from "./types";

type AnyEntry = { binding?: string; name?: string; [key: string]: unknown };

function getBinding(entry: AnyEntry): string {
  return (entry.binding ?? entry.name ?? "unknown") as string;
}

/** The detail every unverified handler emits. */
export const UNVERIFIED_DETAIL = "not verified — no read API";

/** Creates a handler for bindings this tool does not provision, which must state what it checked. */
export function createDeclarativeHandler(
  type: ResourceType,
  displayName: string,
  extractFn: (config: WranglerConfig) => AnyEntry[],
  verification: Verification,
): ResourceHandler<AnyEntry> {
  return {
    type,
    displayName,
    extract: extractFn,
    async reconcile(entries, _ctx): Promise<ReconcileResult<AnyEntry>> {
      const results: SyncResult[] = entries.map((entry) => ({
        resourceType: type,
        binding: getBinding(entry),
        action: "deploy-pushes" as const,
        local: true,
        detail: verification.kind === "no-remote-object" ? verification.reason : UNVERIFIED_DETAIL,
      }));
      return { entries, results };
    },
  };
}

export const durableObjectsHandler = createDeclarativeHandler(
  "durable_objects",
  "Durable Objects",
  (c) => (c.durable_objects?.bindings ?? []) as unknown as AnyEntry[],
  { kind: "no-remote-object", reason: "bound to a class in the deployed script, with no separate resource" },
);

export const aiHandler = createDeclarativeHandler("ai", "Workers AI", (c) => (c.ai ? [c.ai as AnyEntry] : []), {
  kind: "no-remote-object",
  reason: "an account-level capability, not a provisioned resource",
});

export const browserHandler = createDeclarativeHandler("browser", "Browser Rendering", (c) => (c.browser ? [c.browser as AnyEntry] : []), {
  kind: "no-remote-object",
  reason: "an account-level capability, not a provisioned resource",
});

export const analyticsEngineHandler = createDeclarativeHandler(
  "analytics_engine_datasets",
  "Analytics Engine",
  (c) => (c.analytics_engine_datasets ?? []) as unknown as AnyEntry[],
  { kind: "no-remote-object", reason: "the dataset is created implicitly on first write" },
);
