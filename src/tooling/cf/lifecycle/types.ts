/** When a lifecycle transition applies: an age in seconds, a date the dashboard can set, or a shape this version does not know. @internal */
export type R2LifecycleCondition =
  | { readonly type: "Age"; readonly maxAge: number }
  | { readonly type: "Date"; readonly date: string }
  | { readonly type: string; readonly [field: string]: unknown };

/** One R2 object lifecycle rule as the bucket's lifecycle API carries it, foreign fields kept. @internal */
export interface R2LifecycleRule {
  readonly id: string;
  readonly enabled: boolean;
  readonly conditions: { readonly prefix: string; readonly [field: string]: unknown };
  readonly deleteObjectsTransition?: { readonly condition: R2LifecycleCondition };
  readonly storageClassTransitions?: readonly { readonly condition: R2LifecycleCondition; readonly storageClass: string }[];
  readonly [field: string]: unknown;
}

/** The retention forge's rule asks for under one prefix, in days. @internal */
export interface LifecycleRetention {
  readonly prefix: string;
  readonly expireAfterDays: number | null;
  readonly infrequentAccessAfterDays: number | null;
}

/** What one lifecycle sync would do to a bucket: the rule list to write, and whether it differs from what is there. @internal */
export interface LifecyclePlan {
  readonly bucket: string;
  readonly rule: R2LifecycleRule;
  readonly before: R2LifecycleRule | null;
  readonly rules: readonly R2LifecycleRule[];
  readonly action: "in-sync" | "would-create" | "would-update";
}

/** The bucket a lifecycle or backup verb addresses, and the jurisdiction its binding declares. @internal */
export interface LifecycleBucket {
  readonly name: string;
  readonly jurisdiction?: string;
}
