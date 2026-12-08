import { describe, expect, it } from "bun:test";

import { createAuthIssuerClientSchema } from "../../auth/issuer/admin/schemas";
import type { AuthClient } from "../../auth/issuer/types";
import { v } from "../../validation/validation";
import { assertClientName, assertClientSlug, assertClientUris, describeStoreFailure, reportClient } from "./client";

describe("assertClientSlug()", () => {
  it("admits lowercase letters, digits and inner hyphens", () => {
    for (const slug of ["notes", "task-forge", "a", "app2", "9lives"]) expect(() => assertClientSlug(slug)).not.toThrow();
  });

  it("refuses an uppercase, edge-hyphened, spaced or over-long slug", () => {
    for (const slug of ["Notes", "-notes", "notes-", "my notes", "", "a".repeat(65)])
      expect(() => assertClientSlug(slug)).toThrow("is not a client slug");
  });
});

describe("assertClientUris()", () => {
  it("admits https devbox origins with a port", () => {
    expect(() => assertClientUris("--redirect-uri", ["https://task-forge.devbox.test:8443/auth/callback"], true)).not.toThrow();
  });

  it("refuses an empty required list, an http URI, userinfo and a repeat", () => {
    expect(() => assertClientUris("--redirect-uri", [], true)).toThrow("name at least one --redirect-uri");
    expect(() => assertClientUris("--redirect-uri", ["http://localhost:8787/cb"], true)).toThrow("is not https");
    expect(() => assertClientUris("--redirect-uri", ["https://u:p@app.test/cb"], true)).toThrow("without a fragment or userinfo");
    expect(() => assertClientUris("--post-logout-uri", ["https://app.test/", "https://app.test/"], false)).toThrow("is named twice");
  });

  it("admits an empty list that is not required", () => {
    expect(() => assertClientUris("--post-logout-uri", [], false)).not.toThrow();
  });

  it("refuses an eleventh URI and a URI past 2048 characters", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `https://app.test/${i}`);
    expect(() => assertClientUris("--redirect-uri", eleven, true)).toThrow("name at most 10 --redirect-uris; 11 were named");
    expect(() => assertClientUris("--redirect-uri", [`https://app.test/${"x".repeat(2048)}`], true)).toThrow("is longer than 2048 characters");
  });
});

describe("assertClientName()", () => {
  it("refuses a blank name and one past 100 characters", () => {
    expect(() => assertClientName(" ")).toThrow("--name is empty");
    expect(() => assertClientName("n".repeat(101))).toThrow("--name is longer than 100 characters");
    expect(() => assertClientName("n".repeat(100))).not.toThrow();
  });
});

describe("the CLI and the admin registration form", () => {
  const URI = "https://notes.example.test/cb";
  const REGISTRATION = { name: "Notes", slug: "notes", redirectUris: [URI], postLogoutUris: [] as string[] };
  const LONG_URI = `https://notes.example.test/${"x".repeat(2049 - "https://notes.example.test/".length)}`;

  function cliAdmits(registration: typeof REGISTRATION): boolean {
    try {
      assertClientSlug(registration.slug);
      assertClientName(registration.name);
      assertClientUris("--redirect-uri", registration.redirectUris, true);
      assertClientUris("--post-logout-uri", registration.postLogoutUris, false);
      return true;
    } catch {
      return false;
    }
  }

  function adminAdmits(registration: typeof REGISTRATION): boolean {
    return v.is(createAuthIssuerClientSchema(), {
      name: registration.name,
      slug: registration.slug,
      redirect_uris: registration.redirectUris.join("\n"),
      post_logout_uris: registration.postLogoutUris.join("\n"),
    });
  }

  it.each([
    ["a plain registration", {}, true],
    ["slug 9lives", { slug: "9lives" }, true],
    ["slug notes-", { slug: "notes-" }, false],
    ["a 100-character name", { name: "n".repeat(100) }, true],
    ["a 101-character name", { name: "n".repeat(101) }, false],
    ["ten redirect URIs", { redirectUris: Array.from({ length: 10 }, (_, i) => `${URI}/${i}`) }, true],
    ["eleven redirect URIs", { redirectUris: Array.from({ length: 11 }, (_, i) => `${URI}/${i}`) }, false],
    ["eleven post-logout URIs", { postLogoutUris: Array.from({ length: 11 }, (_, i) => `${URI}/${i}`) }, false],
    ["a 2048-character URI", { redirectUris: [LONG_URI.slice(0, 2048)] }, true],
    ["a 2049-character URI", { redirectUris: [LONG_URI] }, false],
  ])("give %s the same verdict", (_name, change, admitted) => {
    const registration = { ...REGISTRATION, ...change };
    expect([cliAdmits(registration), adminAdmits(registration)]).toEqual([admitted, admitted]);
  });
});

describe("reportClient()", () => {
  it("carries no secret hash, only whether a previous secret is still accepted", () => {
    const client: AuthClient = {
      id: "01920000-0000-7000-8000-0000000000c1",
      slug: "notes",
      name: "Notes",
      redirectUris: ["https://notes.test/cb"],
      postLogoutUris: [],
      secretHash: new Uint8Array(32),
      previousSecretHash: new Uint8Array(32),
      disabledAt: null,
      createdAt: 1,
      updatedAt: 1,
    };

    const report = reportClient(client);

    expect(report).toEqual({
      id: client.id,
      slug: "notes",
      name: "Notes",
      redirectUris: ["https://notes.test/cb"],
      postLogoutUris: [],
      disabled: false,
      previousSecretValid: true,
    });
  });
});

describe("describeStoreFailure()", () => {
  it("names the cause after the store's own message", () => {
    expect(describeStoreFailure(new Error("auth store unavailable", { cause: new Error("D1 refused") }))).toBe(
      "auth store unavailable: D1 refused",
    );
    expect(describeStoreFailure(new Error("plain"))).toBe("plain");
  });
});
