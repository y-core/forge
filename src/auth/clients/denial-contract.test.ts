import { expect, it } from "bun:test";

import { AUTHORIZE_DENIAL } from "./denial-contract";

it("spells the parameter and value deployed apps and auth hosts exchange", () => {
  expect(AUTHORIZE_DENIAL).toEqual({ param: "denial", value: "redirect" });
});
