import { describe, expect, it } from "bun:test";

import * as httpBarrel from "./mod";

describe("http barrel", () => {
  it("exports createUnsignedCookie, whose cookie round-trips a value", async () => {
    const cookie = httpBarrel.createUnsignedCookie("c");
    const header = await cookie.serialize("café");
    expect(await cookie.parse(header.split(";")[0] as string)).toBe("café");
  });

  it("exports COOKIE_ATTRIBUTES_DEFAULT holding the four shared attributes", () => {
    expect(httpBarrel.COOKIE_ATTRIBUTES_DEFAULT).toEqual({ path: "/", sameSite: "Lax", httpOnly: true, secure: true });
  });
});
