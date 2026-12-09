import { describe, expect, it } from "bun:test";

import { callOn, identifier, interpolated, literal, member, other, runRule, template } from "../lint.fixture.ts";
import { vouchedMessageEnvKey } from "./vouched-message-env-key.ts";

const message = (key: string) =>
  `[forge-vouched-message-env-key] \`createVouchedCheck\` message names \`${key}\`, an env key — name the requirement, since the consuming app picks the key and the \`<field>:\` prefix already locates it`;

const createVouchedCheck = (text: ReturnType<typeof literal>) => callOn(identifier("createVouchedCheck"), identifier("requirement"), text);

describe("vouched-message-env-key", () => {
  it("reports a string message naming an env key", () => {
    expect(runRule(vouchedMessageEnvKey, createVouchedCheck(literal("SITE_ORIGIN must use https")))).toEqual([message("SITE_ORIGIN")]);
  });

  it("reports an env key in a template message's literal text", () => {
    expect(runRule(vouchedMessageEnvKey, createVouchedCheck(template("set CSRF_SECRET to 64 hex characters")))).toEqual([message("CSRF_SECRET")]);
  });

  it("leaves a message naming the requirement alone", () => {
    expect(runRule(vouchedMessageEnvKey, createVouchedCheck(literal("must use https")))).toEqual([]);
    expect(runRule(vouchedMessageEnvKey, createVouchedCheck(template("each whsec_ followed by base64")))).toEqual([]);
  });

  it("leaves an interpolated name alone, since only the literal text is the author's spelling", () => {
    const named = interpolated(["", " must be ", ""], [identifier("name"), identifier("label")]);
    expect(runRule(vouchedMessageEnvKey, createVouchedCheck(named))).toEqual([]);
  });

  it("reports a call through an aliased import or a namespace import", () => {
    const specifier = (type: string, local: string, imported?: string): unknown => ({
      type,
      local: identifier(local),
      ...(imported === undefined ? {} : { imported: identifier(imported) }),
    });
    const imports = other("ImportDeclaration");
    Object.assign(imports, {
      specifiers: [specifier("ImportSpecifier", "vouch", "createVouchedCheck"), specifier("ImportNamespaceSpecifier", "config")],
    });
    const aliased = callOn(identifier("vouch"), identifier("f"), literal("SITE_ORIGIN must use https"));
    const namespaced = callOn(member(identifier("config"), "createVouchedCheck"), identifier("f"), literal("CSRF_SECRET is hex"));

    expect(runRule(vouchedMessageEnvKey, other("Program", imports, aliased, namespaced))).toEqual([message("SITE_ORIGIN"), message("CSRF_SECRET")]);
  });

  it("leaves another callee and a method named createVouchedCheck alone", () => {
    expect(runRule(vouchedMessageEnvKey, callOn(identifier("check"), identifier("f"), literal("SITE_ORIGIN must use https")))).toEqual([]);
    expect(runRule(vouchedMessageEnvKey, callOn(member(identifier("v"), "createVouchedCheck"), identifier("f"), literal("SITE_ORIGIN")))).toEqual(
      [],
    );
  });
});
