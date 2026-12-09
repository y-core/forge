import { describe, expect, it } from "bun:test";

import { createManifest } from "./manifest";
import { createSpriteRegistry } from "./registry";

describe("createSpriteRegistry — get", () => {
  it("returns the manifest path for a registered sprite name", () => {
    const manifest = createManifest({ "icons.svg": "icons.svg" }, "/assets");
    const registry = createSpriteRegistry({ icons: "icons.svg" }, manifest);
    expect(registry.get("icons")).toBe("/assets/icons.svg");
  });

  it("throws an error with the unknown name when the sprite group is not registered", () => {
    const manifest = createManifest({ "icons.svg": "icons.svg" }, "/assets");
    const registry = createSpriteRegistry({ icons: "icons.svg" }, manifest);
    expect(() => registry.get("icons-unknown")).toThrow('Unknown sprite group: "icons-unknown"');
  });

  it("resolves each sprite name independently via the manifest", () => {
    const manifest = createManifest({ "icons.svg": "icons.svg", "avatars.svg": "avatars.svg" }, "/assets");
    const registry = createSpriteRegistry({ icons: "icons.svg", avatars: "avatars.svg" }, manifest);
    expect(registry.get("icons")).toBe("/assets/icons.svg");
    expect(registry.get("avatars")).toBe("/assets/avatars.svg");
  });

  it("throws for a name that exists in manifest but not in sprites config", () => {
    const manifest = createManifest({ "icons.svg": "icons.svg" }, "/assets");
    const registry = createSpriteRegistry({}, manifest);
    expect(() => registry.get("icons")).toThrow('Unknown sprite group: "icons"');
  });

  it("throws for an inherited property name rather than resolving its prototype value", () => {
    const registry = createSpriteRegistry({ ui: "ui.svg" }, createManifest({}, "/assets"));
    expect(() => registry.get("toString")).toThrow('Unknown sprite group: "toString"');
    expect(() => registry.get("constructor")).toThrow('Unknown sprite group: "constructor"');
  });
});
