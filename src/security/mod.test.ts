import { describe, expect, it } from "bun:test";

import { judgeCrossOrigin } from "./cop";
import { addFormActionOrigin } from "./headers";
import * as securityBarrel from "./mod";
import { appendExtraOrigins } from "./origin";
import { deriveRouteKeySuffix, limitRequests, createRateLimitCheck } from "./rate-limit";
import { UNSAFE_CSP_SOURCES } from "./unsafe";

describe("the security barrel", () => {
  it("publishes none of the relaxation seams, so no consumer reaches one", () => {
    const published = Object.values<unknown>(securityBarrel);
    expect([judgeCrossOrigin, appendExtraOrigins, limitRequests, createRateLimitCheck].filter((seam) => published.includes(seam))).toEqual([]);
  });

  it("publishes deriveRouteKeySuffix as the rate-limit module defines it", () => {
    expect(securityBarrel.deriveRouteKeySuffix).toBe(deriveRouteKeySuffix);
  });

  it("publishes addFormActionOrigin as the headers module defines it", () => {
    expect(securityBarrel.addFormActionOrigin).toBe(addFormActionOrigin);
  });

  it("exports each unsafe CSP placeholder under the exportName its table entry names", () => {
    const barrel = securityBarrel as unknown as Record<string, unknown>;
    expect(UNSAFE_CSP_SOURCES.map(({ exportName }) => barrel[exportName])).toEqual(UNSAFE_CSP_SOURCES.map(({ placeholder }) => placeholder));
  });
});
