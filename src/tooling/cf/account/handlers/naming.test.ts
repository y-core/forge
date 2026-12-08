import { describe, expect, it } from "bun:test";

import { deriveDnsName, derivePrefixedName, deriveProjectPrefix, dnsNameHead, prefixedNameHead, previewName, sanitizeName } from "./naming";

describe("derivePrefixedName()", () => {
  it("joins the project prefix to the binding", () => {
    expect(derivePrefixedName("NAMING", "MAIN_LIMITER")).toBe("NAMING_MAIN_LIMITER");
  });

  it("returns the binding alone when there is no prefix", () => {
    expect(derivePrefixedName("", "MAIN_KV")).toBe("MAIN_KV");
  });
});

describe("deriveDnsName()", () => {
  it("lowercases the prefix as well as the binding", () => {
    expect(deriveDnsName("MY_WORKER", "MY_BUCKET")).toBe("my-worker-my-bucket");
  });

  it("is the same name as derivePrefixedName, only normalized", () => {
    expect(deriveDnsName("PROJ", "ASSETS")).toBe(derivePrefixedName("PROJ", "ASSETS").toLowerCase().replace(/_/g, "-"));
  });

  it("normalizes a bare binding when there is no prefix", () => {
    expect(deriveDnsName("", "MY_BUCKET")).toBe("my-bucket");
  });
});

describe("previewName()", () => {
  it("suffixes an explicit database_name, whatever the prefix", () => {
    expect(previewName({ binding: "DB", database_name: "app-db" }, "APP")).toBe("app-db-preview");
  });

  it("suffixes the prefixed name when the entry has no database_name, so two Workers binding DB never share one", () => {
    expect(previewName({ binding: "DB" }, "APP")).toBe("APP_DB-preview");
  });

  it("suffixes the bare binding when there is no prefix", () => {
    expect(previewName({ binding: "DB" }, "")).toBe("DB-preview");
  });
});

describe("sanitizeName()", () => {
  it("replaces every non-word character, not merely the hyphen", () => {
    expect(sanitizeName("MY.APP")).toBe("MY_APP");
    expect(sanitizeName("my app")).toBe("my_app");
    expect(sanitizeName("scope/pkg")).toBe("scope_pkg");
  });

  it("leaves an already-safe name untouched", () => {
    expect(sanitizeName("MY_WORKER_1")).toBe("MY_WORKER_1");
  });
});

describe("naming a project whose name is not an identifier", () => {
  it("keeps the prefixed form free of stray punctuation", () => {
    expect(derivePrefixedName("MY.APP", "CACHE")).toBe("MY_APP_CACHE");
  });

  it("produces a legal DNS-shaped name from it", () => {
    expect(deriveDnsName("MY.APP", "ASSETS")).toBe("my-app-assets");
  });

  it("collapses runs and trims the ends", () => {
    expect(deriveDnsName("__PROJ__", "__BUCKET__")).toBe("proj-bucket");
  });
});

describe("deriveProjectPrefix()", () => {
  it("is the project name uppercased in identifier form", () => {
    expect(deriveProjectPrefix("my.app worker")).toBe("MY_APP_WORKER");
  });
});

describe("prefixedNameHead()", () => {
  it("is the identifier form's prefix with its separator", () => {
    expect(prefixedNameHead("SHOP")).toBe("SHOP_");
  });
});

describe("dnsNameHead()", () => {
  it("is the DNS form's prefix with its separator", () => {
    expect(dnsNameHead("MY_APP")).toBe("my-app-");
  });
});
