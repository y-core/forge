import { describe, expect, it } from "bun:test";

import {
  CF_ERROR_CODES,
  D1_WRITE_PERMISSION,
  d1DatabasePath,
  d1Path,
  dispatchNamespacesPath,
  EMAIL_ADDRESSES_PERMISSION,
  emailAddressesPath,
  HYPERDRIVE_PERMISSION,
  hyperdriveConfigsPath,
  MTLS_PERMISSION,
  mtlsCertificatesPath,
  PIPELINES_PERMISSION,
  pipelineStreamsPath,
  r2ObjectPath,
  r2ObjectsPath,
  VECTORIZE_PERMISSION,
  vectorizeIndexesPath,
  WORKER_PERMISSION,
  workerBuildSettings,
  workerDeployments,
  workerPreview,
  workerPreviews,
  WORKERS_CI_PERMISSION,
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

  it("builds a path from empty segments rather than dropping them", () => {
    expect(workerSettings("", "")).toBe("/accounts//workers/scripts//settings");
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

describe("the constant tables", () => {
  it("names the two zone phases this tool writes", () => {
    expect(ZONE_PHASES).toEqual({ redirect: "http_request_dynamic_redirect", firewall: "http_request_firewall_custom" });
  });

  it("lists the codes each failure class is recognized by", () => {
    expect(CF_ERROR_CODES).toEqual({
      notFound: [7000, 7003, 10009],
      auth: [9106, 9107, 9109, 10000],
      workerMissing: [10007],
      versionNotDeployed: [10214, 10215],
      membershipsInaccessible: [9106, 10000],
    });
  });

  it("names the permission the Worker surface needs", () => {
    expect(WORKER_PERMISSION).toEqual({ name: "Workers Scripts", grants: "Read to report, Edit to change" });
  });

  it("names the Workers Builds permission by its API name, with the user-scoped token it requires", () => {
    expect(WORKERS_CI_PERMISSION).toEqual({
      name: "Workers CI",
      grants: "Read to report, Write to change, on a user-scoped token — an account-scoped one is refused as invalid",
    });
  });

  it("names the permission a D1 write needs as the dashboard spells it", () => {
    expect(D1_WRITE_PERMISSION).toBe("Account → D1 → Edit");
  });

  it("keeps the two failure classes disjoint, so classification cannot depend on which is tested first", () => {
    expect(CF_ERROR_CODES.notFound.filter((c) => (CF_ERROR_CODES.auth as readonly number[]).includes(c))).toEqual([]);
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
