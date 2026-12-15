import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { composeDevProfile, describeDevSettingsProblem, readDevOverride, readDevSettings } from "./settings";
import type { DevOverride, DevOverrideFlags, DevProfile, DevSettings } from "./types";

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
      tests: { port: 9002, ip: "0.0.0.0", liveReload: true, persistTo: ".wrangler/theirs", with: ["b.jsonc"], origin: "https://tests.devbox.test" },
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

  it("refuses `tests.vars`, naming `env.test.vars` in the wrangler config", () => {
    expect(readDevSettings(planted({ tests: { vars: { A: "b" } } }))).toEqual(
      invalid(
        "`tests.vars` is not a setting: declare each var a test run needs under `env.test.vars` in the wrangler config, where every checkout and CI reads it",
      ),
    );
  });

  it("refuses `tests.env`, naming `env.test` in the wrangler config", () => {
    expect(readDevSettings(planted({ tests: { env: "dev" } }))).toEqual(
      invalid(
        "`tests.env` is not a setting: `forge cf dev --tests` serves `env.test` alone, so declare what a test run needs there in the wrangler config",
      ),
    );
  });

  it("refuses `tests.constructor` as any unread key, never as a prototype member's refusal", () => {
    expect(readDevSettings(planted('{"tests":{"constructor":1}}'))).toEqual(invalid("`tests.constructor` is not a setting forge cf dev reads"));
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

describe("readDevSettings — dev and tests on one port", () => {
  const clash = (port: number, dev: string, tests: string) => ({ ok: false, error: { kind: "port-clash", port, dev, tests } });

  const cases: { name: string; root: () => string; flags: { dev?: number; tests?: number }; expected: unknown }[] = [
    {
      name: "file dev.port 8788 against the tests default",
      root: () => planted({ dev: { port: 8788 } }),
      flags: {},
      expected: clash(8788, "file", "default"),
    },
    {
      name: "file tests.port 8787 against the dev default",
      root: () => planted({ tests: { port: 8787 } }),
      flags: {},
      expected: clash(8787, "default", "file"),
    },
    {
      name: "both ports equal in the file",
      root: () => planted({ dev: { port: 9000 }, tests: { port: 9000 } }),
      flags: {},
      expected: clash(9000, "file", "file"),
    },
    { name: "a dev flag of 8788 with no file", root: fresh, flags: { dev: 8788 }, expected: clash(8788, "flag", "default") },
    {
      name: "a tests flag equal to the file's dev.port",
      root: () => planted({ dev: { port: 9100 } }),
      flags: { tests: 9100 },
      expected: clash(9100, "file", "flag"),
    },
    {
      name: "a dev flag moving off the file's clashing dev.port",
      root: () => planted({ dev: { port: 8788 } }),
      flags: { dev: 9000 },
      expected: { ok: true, data: { dev: { port: 8788 } } },
    },
    { name: "forge's defaults", root: fresh, flags: {}, expected: { ok: true, data: {} } },
  ];
  for (const { name, root, flags, expected } of cases) {
    it(`answers ${JSON.stringify(expected)} for ${name}`, () => {
      expect(readDevSettings(root(), flags)).toEqual(expected);
    });
  }

  it("names the port and where each profile took it from", () => {
    const read = readDevSettings(planted({ dev: { port: 9100 } }), { tests: 9100 });
    expect(read.ok ? "" : describeDevSettingsProblem(read.error)).toBe(
      "`dev` and `tests` would both serve port 9100 (`dev` from `.forge/settings.json`, `tests` from `--port`): give one of them another port, so `forge cf dev` and `forge cf dev --tests` can run side by side",
    );
  });

  it("names forge's default as a source", () => {
    expect(describeDevSettingsProblem({ kind: "port-clash", port: 8788, dev: "flag", tests: "default" })).toBe(
      "`dev` and `tests` would both serve port 8788 (`dev` from `--port`, `tests` from forge's default): give one of them another port, so `forge cf dev` and `forge cf dev --tests` can run side by side",
    );
  });
});

describe("readDevOverride", () => {
  const NONE: DevOverrideFlags = { ip: undefined, port: undefined, origin: undefined };
  const PORT = "`--port` must be a whole number from 1 to 65535";
  const IP = "`--ip` must be an IPv4 address or `localhost`";
  const ORIGIN = "`--origin` must be an https origin, with no path, query, fragment or userinfo";

  it("reads no override when no flag is given", () => {
    expect(readDevOverride(NONE)).toEqual({ ok: true, data: {} });
  });

  const accepted: { flags: Partial<DevOverrideFlags>; expected: DevOverride }[] = [
    { flags: { port: "8790" }, expected: { port: 8790 } },
    { flags: { port: "1" }, expected: { port: 1 } },
    { flags: { port: "65535" }, expected: { port: 65535 } },
    { flags: { origin: "https://Auth.Localhost:8790/" }, expected: { origin: "https://auth.localhost:8790" } },
    { flags: { ip: "0.0.0.0" }, expected: { ip: "0.0.0.0" } },
    { flags: { ip: "localhost" }, expected: { ip: "localhost" } },
    {
      flags: { ip: "127.0.0.1", port: "9100", origin: "https://auth.localhost:9100" },
      expected: { ip: "127.0.0.1", port: 9100, origin: "https://auth.localhost:9100" },
    },
  ];
  for (const { flags, expected } of accepted) {
    it(`reads ${JSON.stringify(flags)} as ${JSON.stringify(expected)}`, () => {
      expect(readDevOverride({ ...NONE, ...flags })).toEqual({ ok: true, data: expected });
    });
  }

  const refused: { flags: Partial<DevOverrideFlags>; issue: string }[] = [
    ...["0", "65536", "80a", "", "+80", "8.5"].map((port) => ({ flags: { port }, issue: PORT })),
    { flags: { ip: "example.com" }, issue: IP },
    ...["http://x.test", "https://x.test/p", "https://u@x.test", "https://x.test?q"].map((origin) => ({ flags: { origin }, issue: ORIGIN })),
  ];
  for (const { flags, issue } of refused) {
    it(`refuses ${JSON.stringify(flags)}, naming the flag`, () => {
      expect(readDevOverride({ ...NONE, ...flags })).toEqual({ ok: false, error: [issue] });
    });
  }

  it("reports every bad flag at once", () => {
    expect(readDevOverride({ ip: "example.com", port: "0", origin: "http://x.test" })).toEqual({ ok: false, error: [IP, PORT, ORIGIN] });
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
  env: "test",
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

describe("composeDevProfile", () => {
  it("serves forge's dev profile with no settings", () => {
    expect(composeDevProfile("dev", {})).toEqual(DEV);
  });

  it("serves forge's tests profile with no settings", () => {
    expect(composeDevProfile("tests", {})).toEqual(TESTS);
  });

  it("applies a tests section to the tests profile alone", () => {
    const settings: DevSettings = { tests: { port: 9100 } };
    expect([composeDevProfile("dev", settings), composeDevProfile("tests", settings)]).toEqual([
      DEV,
      { ...TESTS, port: 9100, origin: "https://127.0.0.1:9100" },
    ]);
  });

  it("keeps a dev section's env and vars on the dev profile", () => {
    expect(composeDevProfile("dev", { dev: { env: "staging", vars: { A: "b" } } })).toEqual({ ...DEV, env: "staging", vars: { A: "b" } });
  });

  it("serves env test and no settings var on the tests profile under a dev section's env and vars", () => {
    expect(composeDevProfile("tests", { dev: { env: "staging", vars: { A: "b" } } })).toEqual(TESTS);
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
      expect(composeDevProfile("dev", { dev: settings })).toEqual(expected);
    });
  }

  it("reports `localhost` as the origin's host", () => {
    expect(composeDevProfile("tests", { tests: { ip: "localhost" } }).origin).toBe("https://localhost:8788");
  });

  it("listens on 0.0.0.0 but reports the loopback origin", () => {
    const profile = composeDevProfile("tests", { tests: { ip: "0.0.0.0", port: 9100 } });
    expect([profile.ip, profile.origin]).toEqual(["0.0.0.0", "https://127.0.0.1:9100"]);
  });

  it("defaults the origin to the served one", () => {
    const profile = composeDevProfile("dev", { dev: { ip: "10.0.0.2", port: 9001 } });
    expect([profile.ip, profile.port, profile.origin]).toEqual(["10.0.0.2", 9001, "https://10.0.0.2:9001"]);
  });

  it("reports a section's origin while serving on its own ip and port", () => {
    const profile = composeDevProfile("dev", { dev: { ip: "0.0.0.0", port: 9001, origin: "https://app.devbox.test" } });
    expect([profile.ip, profile.port, profile.origin]).toEqual(["0.0.0.0", 9001, "https://app.devbox.test"]);
  });

  it("takes neither interactive nor clearState from a section that slipped past the reader", () => {
    const settings = { dev: { interactive: false, clearState: true }, tests: { interactive: true, clearState: false } } as DevSettings;
    expect([composeDevProfile("dev", settings), composeDevProfile("tests", settings)]).toEqual([DEV, TESTS]);
  });
});

describe("composeDevProfile — a run's override", () => {
  const SECTION = { ip: "10.0.0.2", port: 9001, origin: "https://app.devbox.test" };
  const OVERRIDE = { ip: "localhost", port: 9300, origin: "https://auth.localhost:9300" };
  const keys = ["ip", "port", "origin"] as const;
  type Key = (typeof keys)[number];
  const DEFAULT: Record<Key, string | number> = { ip: DEV.ip, port: DEV.port, origin: DEV.origin };

  for (const key of keys) {
    const layers: { name: string; section: DevSettings["dev"]; override: DevOverride; expected: string | number }[] = [
      { name: "the default with neither", section: {}, override: {}, expected: DEFAULT[key] },
      { name: "the section over the default", section: { [key]: SECTION[key] }, override: {}, expected: SECTION[key] },
      { name: "the override over the section", section: { [key]: SECTION[key] }, override: { [key]: OVERRIDE[key] }, expected: OVERRIDE[key] },
      { name: "the override over the default", section: {}, override: { [key]: OVERRIDE[key] }, expected: OVERRIDE[key] },
    ];
    for (const { name, section, override, expected } of layers) {
      it(`serves ${key} from ${name}`, () => {
        expect(composeDevProfile("dev", { dev: section }, override)[key]).toBe(expected);
      });
    }
  }

  it("derives the origin from the overridden ip and port, reporting loopback for 0.0.0.0", () => {
    const profile = composeDevProfile("tests", { tests: { ip: "10.0.0.2", port: 9001 } }, { ip: "0.0.0.0", port: 9200 });
    expect([profile.ip, profile.port, profile.origin]).toEqual(["0.0.0.0", 9200, "https://127.0.0.1:9200"]);
  });

  it("keeps the file's origin when only the port is overridden", () => {
    const profile = composeDevProfile("dev", { dev: { port: 9001, origin: "https://app.devbox.test" } }, { port: 9300 });
    expect([profile.port, profile.origin]).toEqual([9300, "https://app.devbox.test"]);
  });

  it("changes nothing else in the profile", () => {
    expect(composeDevProfile("tests", {}, OVERRIDE)).toEqual({ ...TESTS, ...OVERRIDE });
  });
});
