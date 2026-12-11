/* dead-code-allow: unreachable-file — dev-boundary.test.ts copies this fixture whole and scans its `src` */
// Three deliberate crossings, one per rule: this file is deployed, imports the development entry,
// and reaches a dev-only subpath whose fakes lose every write in a real deployment.
import { createFakeKV } from "@y-core/forge/testing";

import { devOnly } from "./worker.dev";

export default { fetch: () => new Response(devOnly(createFakeKV())) };
