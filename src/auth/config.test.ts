import { describe, expect, it } from "bun:test";

import { assertKVSessionTtl, KV_MIN_TTL_SECONDS } from "../session/kv-storage";
import { AUTH_KV_MIN_TTL_SECONDS, AUTH_PASSKEY_ASSERTION_ID_SHAPE, AUTH_UUID_SHAPE } from "./config";

describe("AUTH_KV_MIN_TTL_SECONDS", () => {
  it("is session storage's KV floor, not a second copy of it", () => {
    expect(AUTH_KV_MIN_TTL_SECONDS).toBe(KV_MIN_TTL_SECONDS);
  });

  it("sits exactly on the 60-second minimum expirationTtl Workers KV accepts, as session storage enforces it", () => {
    expect(() => assertKVSessionTtl({ operation: "op", knob: "ttl", ttlSeconds: AUTH_KV_MIN_TTL_SECONDS })).not.toThrow();
    expect(() => assertKVSessionTtl({ operation: "op", knob: "ttl", ttlSeconds: AUTH_KV_MIN_TTL_SECONDS - 1 })).toThrow(
      "op: ttl is 59, below the 60-second floor — the shortest expirationTtl Workers KV accepts, so every save would throw.",
    );
  });
});

describe("AUTH_UUID_SHAPE", () => {
  const ID = "01a08574-257c-71bd-8eb7-f399ec130d3b";

  it("takes the canonical form in either case", () => {
    expect([ID, ID.toUpperCase()].map((id) => AUTH_UUID_SHAPE.test(id))).toEqual([true, true]);
  });

  it("refuses a stray character on either side, and any group one digit short or long", () => {
    const groups = ID.split("-");
    const resized = groups.flatMap((group, index) => [group.slice(1), `${group}0`].map((other) => groups.with(index, other).join("-")));
    const admitted = [`x${ID}`, ` ${ID}`, `0${ID}`, `${ID}x`, ...resized].filter((id) => AUTH_UUID_SHAPE.test(id));
    expect({ tried: resized.length, admitted }).toEqual({ tried: 10, admitted: [] });
  });
});

describe("AUTH_PASSKEY_ASSERTION_ID_SHAPE", () => {
  it("takes base64url alone, refusing a stray character on either side", () => {
    expect(["Ab-_9", "+Ab-_9", " Ab-_9", "Ab-_9=", ""].map((id) => AUTH_PASSKEY_ASSERTION_ID_SHAPE.test(id))).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});
