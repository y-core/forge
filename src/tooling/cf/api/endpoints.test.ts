import { describe, expect, it } from "bun:test";

import {
  CF_ERROR_CODES,
  d1DatabasePath,
  d1Path,
  dispatchNamespacesPath,
  EMAIL_ADDRESSES_PERMISSION,
  emailAddressesPath,
  HYPERDRIVE_PERMISSION,
  hyperdriveConfigsPath,
  kvNamespacePath,
  kvNamespacesPath,
  MTLS_PERMISSION,
  mtlsCertificatesPath,
  PIPELINES_PERMISSION,
  pipelineStreamsPath,
  queuePath,
  queuesPath,
  r2BucketPath,
  r2BucketsPath,
  r2ObjectPath,
  r2ObjectsPath,
  VECTORIZE_PERMISSION,
  vectorizeIndexesPath,
  workerBuildSettings,
  workerDeployments,
  workerPreview,
  workerPreviews,
  workerScript,
  workerScripts,
  workerSecrets,
  workerSecretsBulk,
  workerSettings,
  workerSubdomain,
  workerVersion,
  workflowsPath,
  ZONE_PHASES,
  zoneRulesetEntrypoint,
} from "./endpoints";

describe("workerSettings", () => {
  it("builds the settings path", () => {
    expect(workerSettings("acc-1", "my-worker")).toBe("/accounts/acc-1/workers/scripts/my-worker/settings");
  });

  it("encodes a slash in the account id, so it cannot open a second path segment", () => {
    expect(workerSettings("acc/../other", "my-worker")).toBe("/accounts/acc%2F..%2Fother/workers/scripts/my-worker/settings");
  });

  it("encodes a slash in the script name", () => {
    expect(workerSettings("acc-1", "a/b")).toBe("/accounts/acc-1/workers/scripts/a%2Fb/settings");
  });

  it("encodes a space in the script name", () => {
    expect(workerSettings("acc-1", "my worker")).toBe("/accounts/acc-1/workers/scripts/my%20worker/settings");
  });

  it("encodes a query introducer, so a name cannot append parameters", () => {
    expect(workerSettings("acc-1", "w?x=1&y=2")).toBe("/accounts/acc-1/workers/scripts/w%3Fx%3D1%26y%3D2/settings");
  });

  it("encodes a non-ASCII name", () => {
    expect(workerSettings("acc-1", "wörker")).toBe("/accounts/acc-1/workers/scripts/w%C3%B6rker/settings");
  });

  it.each(["", ".", ".."])("refuses %j as a segment, which would resolve the path elsewhere", (segment) => {
    expect(() => workerSettings(segment, "w")).toThrow("is not an account id this tool addresses");
    expect(() => workerSettings("acc-1", segment)).toThrow("is not a path segment this tool addresses");
  });
});

describe("every builder that takes a name", () => {
  it.each([
    ["workerBuildSettings", () => workerBuildSettings("acc", "..")],
    ["workerPreview", () => workerPreview("acc", "t", "..")],
    ["workerVersion", () => workerVersion("acc", "w", "..")],
    ["d1DatabasePath", () => d1DatabasePath("acc", "..")],
    ["kvNamespacePath", () => kvNamespacePath("acc", "..")],
    ["queuePath", () => queuePath("acc", "..")],
    ["r2BucketPath", () => r2BucketPath("acc", "..")],
    ["zoneRulesetEntrypoint", () => zoneRulesetEntrypoint("..", ZONE_PHASES.firewall)],
  ])("%s refuses a .. segment", (_name, build) => {
    expect(build).toThrow("this tool addresses");
  });
});

describe("workerScripts", () => {
  it("builds the account's script list path", () => {
    expect(workerScripts("acc-1")).toBe("/accounts/acc-1/workers/scripts");
  });

  it("encodes a slash in the account id, so it cannot open a second path segment", () => {
    expect(workerScripts("acc/../other")).toBe("/accounts/acc%2F..%2Fother/workers/scripts");
  });
});

describe("the Worker script paths a secrets write addresses", () => {
  const cases = [
    { build: workerScript, input: "my-worker", expected: "/accounts/acc-1/workers/scripts/my-worker" },
    { build: workerScript, input: "a/b c", expected: "/accounts/acc-1/workers/scripts/a%2Fb%20c" },
    { build: workerSecrets, input: "a/b c", expected: "/accounts/acc-1/workers/scripts/a%2Fb%20c/secrets" },
    { build: workerSecretsBulk, input: "my-worker", expected: "/accounts/acc-1/workers/scripts/my-worker/secrets-bulk" },
    { build: workerSecretsBulk, input: "a/b c", expected: "/accounts/acc-1/workers/scripts/a%2Fb%20c/secrets-bulk" },
    { build: workerSubdomain, input: "my-worker", expected: "/accounts/acc-1/workers/scripts/my-worker/subdomain" },
    { build: workerSubdomain, input: "a/b c", expected: "/accounts/acc-1/workers/scripts/a%2Fb%20c/subdomain" },
  ];
  for (const { build, input, expected } of cases) {
    it(`${build.name} builds ${expected}`, () => {
      expect(build("acc-1", input)).toBe(expected);
    });
  }

  it("encodes a slash in the account id of the bulk path, so it cannot open a second path segment", () => {
    expect(workerSecretsBulk("acc/../other", "w")).toBe("/accounts/acc%2F..%2Fother/workers/scripts/w/secrets-bulk");
  });
});

describe("the Worker paths a rotation reads", () => {
  const cases = [
    { path: workerDeployments("acc-1", "my-worker"), expected: "/accounts/acc-1/workers/scripts/my-worker/deployments" },
    { path: workerDeployments("acc-1", "a/b c"), expected: "/accounts/acc-1/workers/scripts/a%2Fb%20c/deployments" },
    { path: workerVersion("acc-1", "my-worker", "v-1"), expected: "/accounts/acc-1/workers/scripts/my-worker/versions/v-1" },
    { path: workerVersion("acc-1", "a/b c", "v-1"), expected: "/accounts/acc-1/workers/scripts/a%2Fb%20c/versions/v-1" },
    { path: workerVersion("acc-1", "w", "../secrets"), expected: "/accounts/acc-1/workers/scripts/w/versions/..%2Fsecrets" },
    { path: workerVersion("acc-1", "w", "v?x=1"), expected: "/accounts/acc-1/workers/scripts/w/versions/v%3Fx%3D1" },
  ];
  for (const { path, expected } of cases) {
    it(`builds ${expected}`, () => {
      expect(path).toBe(expected);
    });
  }
});

describe("workerBuildSettings", () => {
  it("builds the Workers Builds settings path for a script tag", () => {
    expect(workerBuildSettings("acc-1", "0a1b2c")).toBe("/accounts/acc-1/builds/workers/0a1b2c");
  });

  it("encodes a slash in the tag, so it cannot reach a sibling operation", () => {
    expect(workerBuildSettings("acc-1", "t/../triggers")).toBe("/accounts/acc-1/builds/workers/t%2F..%2Ftriggers");
  });

  it("encodes a query introducer in the tag, so a tag cannot append parameters", () => {
    expect(workerBuildSettings("acc-1", "t?patch_existing_previews=true")).toBe(
      "/accounts/acc-1/builds/workers/t%3Fpatch_existing_previews%3Dtrue",
    );
  });

  it("encodes both interpolated segments", () => {
    expect(workerBuildSettings("a c", "t 1")).toBe("/accounts/a%20c/builds/workers/t%201");
  });
});

describe("workerPreviews", () => {
  it("builds a Worker's Previews path under its Workers Builds settings", () => {
    expect(workerPreviews("acc", "t1")).toBe("/accounts/acc/builds/workers/t1/previews");
  });
});

describe("workerPreview", () => {
  it("builds one Preview's path under the Previews path", () => {
    expect(workerPreview("acc", "t1", "p1")).toBe("/accounts/acc/builds/workers/t1/previews/p1");
  });

  it("encodes a slash or query introducer in the preview id", () => {
    expect(workerPreview("acc", "t1", "p/../x?y=1")).toBe("/accounts/acc/builds/workers/t1/previews/p%2F..%2Fx%3Fy%3D1");
  });
});

describe("workerSecrets", () => {
  it("builds the secrets path", () => {
    expect(workerSecrets("acc-1", "my-worker")).toBe("/accounts/acc-1/workers/scripts/my-worker/secrets");
  });

  it("encodes both interpolated segments", () => {
    expect(workerSecrets("a c/1", "my worker")).toBe("/accounts/a%20c%2F1/workers/scripts/my%20worker/secrets");
  });
});

describe("d1Path", () => {
  it("builds the account's D1 database path", () => {
    expect(d1Path("acc-1")).toBe("/accounts/acc-1/d1/database");
  });

  it("encodes a slash in the account id, so it cannot open a second path segment", () => {
    expect(d1Path("acc/../other")).toBe("/accounts/acc%2F..%2Fother/d1/database");
  });
});

describe("zoneRulesetEntrypoint", () => {
  it("builds the entrypoint path for a phase", () => {
    expect(zoneRulesetEntrypoint("zone-1", ZONE_PHASES.redirect)).toBe("/zones/zone-1/rulesets/phases/http_request_dynamic_redirect/entrypoint");
  });

  it("builds the entrypoint path for the firewall phase", () => {
    expect(zoneRulesetEntrypoint("zone-1", ZONE_PHASES.firewall)).toBe("/zones/zone-1/rulesets/phases/http_request_firewall_custom/entrypoint");
  });

  it("encodes both interpolated segments", () => {
    expect(zoneRulesetEntrypoint("zone/1", "a phase")).toBe("/zones/zone%2F1/rulesets/phases/a%20phase/entrypoint");
  });
});

describe("CF_ERROR_CODES", () => {
  it("keeps the two failure classes disjoint, so classification cannot depend on which is tested first", () => {
    expect(CF_ERROR_CODES.notFound.filter((c) => (CF_ERROR_CODES.auth as readonly number[]).includes(c))).toEqual([]);
  });
});

describe.each([
  ["kvNamespacePath", kvNamespacePath, "/accounts/acc-1/storage/kv/namespaces/x%2F..%2Fy"],
  ["queuePath", queuePath, "/accounts/acc-1/queues/x%2F..%2Fy"],
  ["r2BucketPath", r2BucketPath, "/accounts/acc-1/r2/buckets/x%2F..%2Fy"],
] as const)("%s", (_name, build, expected) => {
  it("encodes a slash in the id, so it cannot reach a sibling operation", () => {
    expect(build("acc-1", "x/../y")).toBe(expected);
  });
});

describe.each([
  ["kvNamespacesPath", kvNamespacesPath, "/accounts/acc%2F..%2Fother/storage/kv/namespaces"],
  ["queuesPath", queuesPath, "/accounts/acc%2F..%2Fother/queues"],
  ["r2BucketsPath", r2BucketsPath, "/accounts/acc%2F..%2Fother/r2/buckets"],
] as const)("%s", (_name, build, expected) => {
  it("encodes a slash in the account id, so it cannot open a second path segment", () => {
    expect(build("acc/../other")).toBe(expected);
  });
});

describe("d1DatabasePath", () => {
  it("addresses one database under the account's D1 path", () => {
    expect(d1DatabasePath("acc-1", "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a")).toBe(
      "/accounts/acc-1/d1/database/0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
    );
  });

  it("encodes a slash in the database id, so it cannot reach a sibling operation", () => {
    expect(d1DatabasePath("acc-1", "x/../y")).toBe("/accounts/acc-1/d1/database/x%2F..%2Fy");
  });
});

describe("r2ObjectPath", () => {
  it("builds a bucket's object listing path", () => {
    expect(r2ObjectsPath("acc-1", "app-backups")).toBe("/accounts/acc-1/r2/buckets/app-backups/objects");
  });

  it("keeps each slash of the key as a path separator and encodes every segment", () => {
    expect(r2ObjectPath("acc-1", "app-backups", "d1-backups/db 1/2026-09-11T09:00:00.000Z-b?.sql")).toBe(
      "/accounts/acc-1/r2/buckets/app-backups/objects/d1-backups/db%201/2026-09-11T09%3A00%3A00.000Z-b%3F.sql",
    );
  });

  for (const key of ["d1-backups/../other", "./d1-backups/a.sql", "d1-backups//a.sql", "d1-backups/a.sql/"]) {
    it(`refuses ${JSON.stringify(key)}, whose empty, . or .. segment a URL would resolve away`, () => {
      expect(() => r2ObjectPath("acc-1", "app-backups", key)).toThrow("a key holds no empty, . or .. segment");
    });
  }
});

describe("the account listings a presence read sends", () => {
  const cases = [
    { build: hyperdriveConfigsPath, suffix: "hyperdrive/configs" },
    { build: vectorizeIndexesPath, suffix: "vectorize/v2/indexes" },
    { build: dispatchNamespacesPath, suffix: "workers/dispatch/namespaces" },
    { build: mtlsCertificatesPath, suffix: "mtls_certificates" },
    { build: pipelineStreamsPath, suffix: "pipelines/v1/streams" },
    { build: workflowsPath, suffix: "workflows" },
    { build: emailAddressesPath, suffix: "email/routing/addresses" },
  ];
  for (const { build, suffix } of cases) {
    it(`${build.name} builds /accounts/acc-1/${suffix}`, () => {
      expect(build("acc-1")).toBe(`/accounts/acc-1/${suffix}`);
    });

    it(`${build.name} encodes a slash in the account id, so it cannot open a second path segment`, () => {
      expect(build("acc/../other")).toBe(`/accounts/acc%2F..%2Fother/${suffix}`);
    });
  }

  it("names each presence read's permission as Cloudflare's token catalog does", () => {
    expect(
      [HYPERDRIVE_PERMISSION, VECTORIZE_PERMISSION, MTLS_PERMISSION, PIPELINES_PERMISSION, EMAIL_ADDRESSES_PERMISSION].map((p) => p.name),
    ).toEqual(["Hyperdrive", "Vectorize", "SSL and Certificates", "Pipelines", "Email Routing Addresses"]);
  });
});
