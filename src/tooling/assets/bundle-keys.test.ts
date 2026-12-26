import { describe, expect, it } from "bun:test";

import { bundleKey, describeBundleKeyCollisions } from "./bundle-keys";

describe("bundleKey()", () => {
  it("files an entry under its outdir and its name without the extension", () => {
    expect(bundleKey({ entry: "src/client/main.tsx", outdir: "js/app" })).toBe("js/app/main.js");
  });
});

describe("describeBundleKeyCollisions()", () => {
  it("names both entries of each shared key, however the outdir is spelled", () => {
    const bundles = [
      { entry: "a/main.ts", outdir: "js" },
      { entry: "b/main.tsx", outdir: "./js/" },
      { entry: "a/other.ts", outdir: "js" },
    ];
    expect(describeBundleKeyCollisions(bundles)).toBe(
      'js.bundles "a/main.ts" and "b/main.tsx" both build "js/main.js" — rename an entry or give one another outdir',
    );
  });

  it("answers null for one name in two outdirs and two names in one", () => {
    const bundles = [
      { entry: "a/main.ts", outdir: "js" },
      { entry: "b/main.ts", outdir: "admin" },
      { entry: "b/admin.ts", outdir: "js" },
    ];
    expect(describeBundleKeyCollisions(bundles)).toBeNull();
  });
});
