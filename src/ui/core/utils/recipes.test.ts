import { describe, expect, it } from "bun:test";

import { cn } from "./cn";
import { pressedPaint } from "./recipes";

describe("pressedPaint", () => {
  it("is the literal unchanged, so wrapping it in cn for the sorter's benefit resolves no conflict", () => {
    expect(pressedPaint).toBe("has-[:checked]:bg-primary has-[:checked]:text-primary-foreground has-[:checked]:hover:bg-primary");
  });

  it("keeps each token in its own cn scope, so a base-scope paint beside it survives", () => {
    expect(cn("bg-transparent text-foreground", pressedPaint)).toBe(
      "bg-transparent text-foreground has-[:checked]:bg-primary has-[:checked]:text-primary-foreground has-[:checked]:hover:bg-primary",
    );
  });
});
