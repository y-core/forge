import type { CheckResult, ImportBoundaryCheckOptions } from "@y-core/forge/tooling/gate/types";

export type CheckImportBoundary = (config: ImportBoundaryCheckOptions) => CheckResult;
