import type { ResourceType, SyncResult, WranglerConfig } from "../../types";
import type { ReconcileResult, ResourceHandler } from "./types";
import type { Verification } from "./types";

type AnyEntry = { binding?: string; name?: string; [key: string]: unknown };

function getBinding(entry: AnyEntry): string {
  return (entry.binding ?? entry.name ?? "unknown") as string;
}

/** Creates a handler for bindings this tool does not provision, which must state what it checked. @internal */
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
        detail: verification.reason,
      }));
      return { entries, results };
    },
  };
}

/** Reports Durable Object bindings as deployed with the script. @internal */
export const durableObjectsHandler = createDeclarativeHandler(
  "durable_objects",
  "Durable Objects",
  (c) => (c.durable_objects?.bindings ?? []) as unknown as AnyEntry[],
  { kind: "no-remote-object", reason: "bound to a class in the deployed script, with no separate resource" },
);

/** Reports the Workers AI binding as an account capability that deploy pushes, with no resource to check. @internal */
export const aiHandler = createDeclarativeHandler("ai", "Workers AI", (c) => (c.ai ? [c.ai as AnyEntry] : []), {
  kind: "no-remote-object",
  reason: "an account-level capability, not a provisioned resource",
});

/** Reports the Browser Rendering binding as an account capability that deploy pushes, with no resource to check. @internal */
export const browserHandler = createDeclarativeHandler("browser", "Browser Rendering", (c) => (c.browser ? [c.browser as AnyEntry] : []), {
  kind: "no-remote-object",
  reason: "an account-level capability, not a provisioned resource",
});

/** Reports Analytics Engine datasets as deployed by the script. @internal */
export const analyticsEngineHandler = createDeclarativeHandler(
  "analytics_engine_datasets",
  "Analytics Engine",
  (c) => (c.analytics_engine_datasets ?? []) as unknown as AnyEntry[],
  { kind: "no-remote-object", reason: "the dataset is created implicitly on first write" },
);
