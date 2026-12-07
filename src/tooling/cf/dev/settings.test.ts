import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildDevProfile, describeDevSettingsProblem, readDevSettings } from "./settings";
import type { DevProfile, DevSettings } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fresh(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-dev-settings-"));
  roots.push(root);
  return root;
}

function planted(contents: unknown): string {
  const root = fresh();
  mkdirSync(join(root, ".forge"));
  writeFileSync(join(root, ".forge", "settings.json"), typeof contents === "string" ? contents : JSON.stringify(contents));
  return root;
}

const invalid = (...issues: string[]) => ({ ok: false, error: { kind: "invalid", issues } });

const NOT_AN_OBJECT = "the file must be a JSON object whose keys are `dev` and `tests`";
const OVERLAP = "`tests.persistTo` shares a directory with `dev`'s state, which `forge cf dev --tests` clears at start";

describe("readDevSettings — what it accepts", () => {
  it("reads no settings when the file is absent", () => {
    expect(readDevSettings(fresh())).toEqual({ ok: true, data: {} });
  });

  it("reads no settings from an empty object", () => {
    expect(readDevSettings(planted({}))).toEqual({ ok: true, data: {} });
  });

  it("reads both sections with every key as written", () => {
    const settings = {
      dev: {
        env: "staging",
        port: 9001,
        ip: "localhost",
        liveReload: false,
        persistTo: ".wrangler/mine",
        with: ["../auth/wrangler.jsonc"],
        vars: { FORGE_DEV_ORIGINS: "https://localhost:9001" },
        origin: "https://app.devbox.test",
      },
      tests: {
        env: "ci",
        port: 9002,
        ip: "0.0.0.0",
        liveReload: true,
        persistTo: ".wrangler/theirs",
        with: ["b.jsonc"],
        vars: { TURNSTILE_SITE_KEY: "1x00000000000000000000AA" },
      },
    };
    expect(readDevSettings(planted(settings))).toEqual({ ok: true, data: settings });
  });

  const accepted: { key: string; value: string }[] = [
    { key: "ip", value: "localhost" },
    { key: "ip", value: "0.0.0.0" },
    { key: "ip", value: "255.255.255.255" },
    { key: "persistTo", value: "./.wrangler/x" },
    { key: "persistTo", value: ".wrangler/a/b" },
  ];
  for (const { key, value } of accepted) {
    it(`accepts \`dev.${key}\` ${JSON.stringify(value)}`, () => {
      expect(readDevSettings(planted({ dev: { [key]: value } }))).toEqual({ ok: true, data: { dev: { [key]: value } } });
    });
  }

  const origins: { value: string; origin: string }[] = [
    { value: "https://app.devbox.test", origin: "https://app.devbox.test" },
    { value: "https://App.Devbox.Test/", origin: "https://app.devbox.test" },
    { value: "https://app.devbox.test:8443", origin: "https://app.devbox.test:8443" },
    { value: "https://app.devbox.test:443", origin: "https://app.devbox.test" },
  ];
  for (const { value, origin } of origins) {
    it(`accepts \`dev.origin\` ${JSON.stringify(value)} as ${origin}`, () => {
      expect(readDevSettings(planted({ dev: { origin: value } }))).toEqual({ ok: true, data: { dev: { origin } } });
    });
  }

  it("accepts state directories that share only a name prefix", () => {
    const settings = { dev: { persistTo: ".wrangler/a" }, tests: { persistTo: ".wrangler/ab" } };
    expect(readDevSettings(planted(settings))).toEqual({ ok: true, data: settings });
  });
});

describe("readDevSettings — a file it cannot read", () => {
  it("refuses a file that is not JSON", () => {
    expect(readDevSettings(planted("{ not json"))).toEqual({ ok: false, error: { kind: "unreadable" } });
  });

  it("refuses a directory at the settings path", () => {
    const root = fresh();
    mkdirSync(join(root, ".forge", "settings.json"), { recursive: true });
    expect(readDevSettings(root)).toEqual({ ok: false, error: { kind: "unreadable" } });
  });
});

describe("readDevSettings — the shape it refuses", () => {
  for (const contents of ["[]", '"s"', "null"]) {
    it(`refuses ${contents} as the whole file`, () => {
      expect(readDevSettings(planted(contents))).toEqual(invalid(NOT_AN_OBJECT));
    });
  }

  for (const section of [1, []]) {
    it(`refuses the section ${JSON.stringify(section)}, which is not an object`, () => {
      expect(readDevSettings(planted({ dev: section }))).toEqual(invalid("`dev` must be an object of settings"));
    });
  }

  it("refuses a section it does not read", () => {
    expect(readDevSettings(planted({ other: {} }))).toEqual(invalid("`other` is not a setting forge cf dev reads"));
  });

  it("refuses a key it does not read inside a section", () => {
    expect(readDevSettings(planted({ dev: { prot: 1 } }))).toEqual(invalid("`dev.prot` is not a setting forge cf dev reads"));
  });

  for (const key of ["interactive", "clearState"]) {
    it(`refuses \`${key}\`, which no section may override`, () => {
      expect(readDevSettings(planted({ tests: { [key]: true } }))).toEqual(invalid(`\`tests.${key}\` is not a setting forge cf dev reads`));
    });
  }
});

describe("readDevSettings — each value it refuses", () => {
  const ENV = "must be a non-empty string naming a wrangler environment";
  const PORT = "must be a whole number from 1 to 65535";
  const IP = "must be an IPv4 address or `localhost`";
  const PERSIST = "must be a relative path inside `.wrangler/`";
  const WITH = "must be a list of paths to wrangler configs";
  const ORIGIN = "must be an https origin, with no path, query, fragment or userinfo";

  const refused: { key: string; value: unknown; issue: string }[] = [
    { key: "env", value: "", issue: `\`dev.env\` ${ENV}` },
    { key: "port", value: "8788", issue: `\`dev.port\` ${PORT}` },
    { key: "port", value: 0, issue: `\`dev.port\` ${PORT}` },
    { key: "port", value: 65536, issue: `\`dev.port\` ${PORT}` },
    { key: "port", value: 87.5, issue: `\`dev.port\` ${PORT}` },
    { key: "ip", value: "::1", issue: `\`dev.ip\` ${IP}` },
    { key: "ip", value: "256.0.0.1", issue: `\`dev.ip\` ${IP}` },
    { key: "ip", value: "", issue: `\`dev.ip\` ${IP}` },
    { key: "liveReload", value: "yes", issue: "`dev.liveReload` must be `true` or `false`" },
    { key: "persistTo", value: ".", issue: `\`dev.persistTo\` ${PERSIST}` },
    { key: "persistTo", value: ".wrangler", issue: `\`dev.persistTo\` ${PERSIST}` },
    { key: "persistTo", value: "/tmp/x", issue: `\`dev.persistTo\` ${PERSIST}` },
    { key: "persistTo", value: ".wrangler/../src", issue: `\`dev.persistTo\` ${PERSIST}` },
    { key: "persistTo", value: "state", issue: `\`dev.persistTo\` ${PERSIST}` },
    { key: "with", value: "x", issue: `\`dev.with\` ${WITH}` },
    { key: "with", value: [""], issue: `\`dev.with.0\` ${WITH}` },
    { key: "vars", value: [], issue: "`dev.vars` must be an object of var names to string values" },
    { key: "vars", value: { "A:B": "x" }, issue: "`dev.vars.A:B` is not a binding name" },
    { key: "vars", value: { "1A": "x" }, issue: "`dev.vars.1A` is not a binding name" },
    { key: "vars", value: { "A-B": "x" }, issue: "`dev.vars.A-B` is not a binding name" },
    { key: "vars", value: { A: 1 }, issue: "`dev.vars.A` must be a string" },
    { key: "origin", value: "http://app.devbox.test", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: "app.devbox.test", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: "https://app.devbox.test/app", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: "https://app.devbox.test/?a=1", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: "https://app.devbox.test?", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: "https://app.devbox.test#top", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: "https://me:pw@app.devbox.test", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: "https://me@app.devbox.test", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: "https://:pw@app.devbox.test", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: "https://app.devbox.test#", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: "", issue: `\`dev.origin\` ${ORIGIN}` },
    { key: "origin", value: 443, issue: `\`dev.origin\` ${ORIGIN}` },
  ];
  for (const { key, value, issue } of refused) {
    it(`refuses \`dev.${key}\` ${JSON.stringify(value)}`, () => {
      expect(readDevSettings(planted({ dev: { [key]: value } }))).toEqual(invalid(issue));
    });
  }

  it("reports every fault across both sections, one issue each", () => {
    const settings = { dev: { port: 0, ip: "x" }, tests: { liveReload: "y", extra: 1 } };
    expect(readDevSettings(planted(settings))).toEqual(
      invalid(
        `\`dev.port\` ${PORT}`,
        `\`dev.ip\` ${IP}`,
        "`tests.liveReload` must be `true` or `false`",
        "`tests.extra` is not a setting forge cf dev reads",
      ),
    );
  });
});

describe("readDevSettings — the state directory `--tests` clears", () => {
  const overlapping = [
    { tests: { persistTo: ".wrangler/state" } },
    { dev: { persistTo: ".wrangler/test-state/x" } },
    { dev: { persistTo: ".wrangler/a" }, tests: { persistTo: ".wrangler/a/b" } },
    { dev: { persistTo: ".wrangler/a/b" }, tests: { persistTo: "./.wrangler/a" } },
  ];
  for (const settings of overlapping) {
    it(`refuses ${JSON.stringify(settings)}, whose tests state shares a directory with dev's`, () => {
      expect(readDevSettings(planted(settings))).toEqual(invalid(OVERLAP));
    });
  }
});

describe("readDevSettings — no value is printed", () => {
  const SENTINEL = "SENTINEL4417";

  it("names each wrong-typed key and none of the values", () => {
    const root = planted({
      dev: { port: SENTINEL, ip: SENTINEL, liveReload: SENTINEL, persistTo: SENTINEL, with: SENTINEL, vars: { A: 44174417 }, unknown: SENTINEL },
    });
    const read = readDevSettings(root);
    const text = read.ok ? "" : describeDevSettingsProblem(read.error);
    expect(read).toEqual(
      invalid(
        "`dev.port` must be a whole number from 1 to 65535",
        "`dev.ip` must be an IPv4 address or `localhost`",
        "`dev.liveReload` must be `true` or `false`",
        "`dev.persistTo` must be a relative path inside `.wrangler/`",
        "`dev.with` must be a list of paths to wrangler configs",
        "`dev.vars.A` must be a string",
        "`dev.unknown` is not a setting forge cf dev reads",
      ),
    );
    expect([
      JSON.stringify(read).includes(SENTINEL),
      JSON.stringify(read).includes("4417"),
      text.includes(SENTINEL),
      text.includes("4417"),
    ]).toEqual([false, false, false, false]);
  });

  it("prints nothing of a file that is not JSON", () => {
    const read = readDevSettings(planted(`{ "dev": { "port": ${SENTINEL} } }`));
    expect(read.ok ? "" : describeDevSettingsProblem(read.error)).toBe(
      "`.forge/settings.json` cannot be read as JSON: fix it, or delete it to serve forge's defaults",
    );
  });
});

describe("describeDevSettingsProblem", () => {
  it("describes an unreadable file in one line", () => {
    expect(describeDevSettingsProblem({ kind: "unreadable" })).toBe(
      "`.forge/settings.json` cannot be read as JSON: fix it, or delete it to serve forge's defaults",
    );
  });

  it("lists each issue indented between the header and the fix", () => {
    expect(describeDevSettingsProblem({ kind: "invalid", issues: ["`dev.port` a", "`tests.ip` b"] })).toBe(
      [
        "`.forge/settings.json` holds settings forge cf dev cannot use:",
        "  `dev.port` a",
        "  `tests.ip` b",
        "fix them, or delete the file to serve forge's defaults",
      ].join("\n"),
    );
  });
});

const DEV: DevProfile = {
  name: "dev",
  env: "dev",
  ip: "127.0.0.1",
  port: 8787,
  liveReload: true,
  interactive: true,
  persistTo: ".wrangler/state",
  clearState: false,
  with: [],
  vars: {},
  origin: "https://127.0.0.1:8787",
};

const TESTS: DevProfile = {
  name: "tests",
  env: "dev",
  ip: "127.0.0.1",
  port: 8788,
  liveReload: false,
  interactive: false,
  persistTo: ".wrangler/test-state",
  clearState: true,
  with: [],
  vars: {},
  origin: "https://127.0.0.1:8788",
};

describe("buildDevProfile", () => {
  it("serves forge's dev profile with no settings", () => {
    expect(buildDevProfile("dev", {})).toEqual(DEV);
  });

  it("serves forge's tests profile with no settings", () => {
    expect(buildDevProfile("tests", {})).toEqual(TESTS);
  });

  it("applies a tests section to the tests profile alone", () => {
    const settings: DevSettings = { tests: { port: 9100 } };
    expect([buildDevProfile("dev", settings), buildDevProfile("tests", settings)]).toEqual([
      DEV,
      { ...TESTS, port: 9100, origin: "https://127.0.0.1:9100" },
    ]);
  });

  const overrides: { settings: DevSettings["dev"]; expected: DevProfile }[] = [
    { settings: { env: "staging" }, expected: { ...DEV, env: "staging" } },
    { settings: { port: 9001 }, expected: { ...DEV, port: 9001, origin: "https://127.0.0.1:9001" } },
    { settings: { ip: "10.0.0.2" }, expected: { ...DEV, ip: "10.0.0.2", origin: "https://10.0.0.2:8787" } },
    { settings: { liveReload: false }, expected: { ...DEV, liveReload: false } },
    { settings: { persistTo: ".wrangler/mine" }, expected: { ...DEV, persistTo: ".wrangler/mine" } },
    { settings: { with: ["../auth/wrangler.jsonc"] }, expected: { ...DEV, with: ["../auth/wrangler.jsonc"] } },
    { settings: { vars: { MODE: "x" } }, expected: { ...DEV, vars: { MODE: "x" } } },
  ];
  for (const { settings, expected } of overrides) {
    it(`overrides only ${JSON.stringify(settings)}`, () => {
      expect(buildDevProfile("dev", { dev: settings })).toEqual(expected);
    });
  }

  it("reports `localhost` as the origin's host", () => {
    expect(buildDevProfile("tests", { tests: { ip: "localhost" } }).origin).toBe("https://localhost:8788");
  });

  it("listens on 0.0.0.0 but reports the loopback origin", () => {
    const profile = buildDevProfile("tests", { tests: { ip: "0.0.0.0", port: 9100 } });
    expect([profile.ip, profile.origin]).toEqual(["0.0.0.0", "https://127.0.0.1:9100"]);
  });

  it("defaults the origin to the served one", () => {
    const profile = buildDevProfile("dev", { dev: { ip: "10.0.0.2", port: 9001 } });
    expect([profile.ip, profile.port, profile.origin]).toEqual(["10.0.0.2", 9001, "https://10.0.0.2:9001"]);
  });

  it("reports a section's origin while serving on its own ip and port", () => {
    const profile = buildDevProfile("dev", { dev: { ip: "0.0.0.0", port: 9001, origin: "https://app.devbox.test" } });
    expect([profile.ip, profile.port, profile.origin]).toEqual(["0.0.0.0", 9001, "https://app.devbox.test"]);
  });

  it("takes neither interactive nor clearState from a section that slipped past the reader", () => {
    const settings = { dev: { interactive: false, clearState: true }, tests: { interactive: true, clearState: false } } as DevSettings;
    expect([buildDevProfile("dev", settings), buildDevProfile("tests", settings)]).toEqual([DEV, TESTS]);
  });
});
