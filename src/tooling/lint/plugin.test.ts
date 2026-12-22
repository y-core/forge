import { describe, expect, it } from "bun:test";

import plugin, { lintPlugin } from "./plugin";
import { suppressionNamesRule } from "./rules/suppression-names-rule.ts";

describe("plugin shape", () => {
  it("is named `forge`, which is the prefix a report carries", () => {
    expect(plugin.meta.name).toBe("forge");
  });

  it("binds every rule to a register id, which each of its messages opens with", () => {
    const unbound = Object.entries(plugin.rules).filter(([, rule]) => typeof rule.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(rule.id));

    expect({ rules: Object.keys(plugin.rules).length > 0, unbound }).toEqual({ rules: true, unbound: [] });
  });

  it("registers the suppression rule under its kebab-case id", () => {
    expect({ legacy: "suppression-needs-reason" in plugin.rules, rule: plugin.rules["suppression-names-rule"] }).toEqual({
      legacy: false,
      rule: suppressionNamesRule,
    });
  });

  it("exports the plugin as its default, the module the lint config's jsPlugins loads", async () => {
    expect((await import("./plugin.ts")).default).toBe(lintPlugin);
  });
});
