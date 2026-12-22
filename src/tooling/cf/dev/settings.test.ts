import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { WranglerConfig } from "../types";
import {
  composeDevProfile,
  describeDevSettingsProblem,
  describePortClash,
  findPortClash,
  readDevBlock,
  readDevOverride,
  readDevSettings,
  readServedConfig,
  resolveDevProfile,
} from "./settings";
import type { DevBlock, DevOverride, DevOverrideFlags, DevProfile, DevSettings } from "./types";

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

  const accepted: { key: string; value: string; section?: "dev" | "tests" }[] = [
    { key: "ip", value: "localhost", section: "tests" },
    { key: "ip", value: "0.0.0.0", section: "tests" },
    { key: "ip", value: "255.255.255.255", section: "tests" },
    { key: "persistTo", value: "./.wrangler/x" },
    { key: "persistTo", value: ".wrangler/a/b" },
  ];
  for (const { key, value, section = "dev" } of accepted) {
    it(`accepts \`${section}.${key}\` ${JSON.stringify(value)}`, () => {
      expect(readDevSettings(planted({ [section]: { [key]: value } }))).toEqual({ ok: true, data: { [section]: { [key]: value } } });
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

  const refused: { key: string; value: unknown; section?: "dev" | "tests"; issue: string }[] = [
    { key: "env", value: "", issue: `\`dev.env\` ${ENV}` },
    { key: "port", value: "8788", section: "tests", issue: `\`tests.port\` ${PORT}` },
    { key: "port", value: 0, section: "tests", issue: `\`tests.port\` ${PORT}` },
    { key: "port", value: 65536, section: "tests", issue: `\`tests.port\` ${PORT}` },
    { key: "port", value: 87.5, section: "tests", issue: `\`tests.port\` ${PORT}` },
    { key: "ip", value: "::1", section: "tests", issue: `\`tests.ip\` ${IP}` },
    { key: "ip", value: "256.0.0.1", section: "tests", issue: `\`tests.ip\` ${IP}` },
    { key: "ip", value: "", section: "tests", issue: `\`tests.ip\` ${IP}` },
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
  for (const { key, value, section = "dev", issue } of refused) {
    it(`refuses \`${section}.${key}\` ${JSON.stringify(value)}`, () => {
      expect(readDevSettings(planted({ [section]: { [key]: value } }))).toEqual(invalid(issue));
    });
  }

  it("reports every fault across both sections, one issue each", () => {
    const settings = { dev: { liveReload: 0, origin: "x" }, tests: { port: 0, ip: "x", liveReload: "y", extra: 1 } };
    expect(readDevSettings(planted(settings))).toEqual(
      invalid(
        "`dev.liveReload` must be `true` or `false`",
        `\`dev.origin\` ${ORIGIN}`,
        `\`tests.port\` ${PORT}`,
        `\`tests.ip\` ${IP}`,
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
      dev: { liveReload: SENTINEL, persistTo: SENTINEL, with: SENTINEL, vars: { A: 44174417 }, unknown: SENTINEL },
      tests: { port: SENTINEL, ip: SENTINEL },
    });
    const read = readDevSettings(root);
    const text = read.ok ? "" : describeDevSettingsProblem(read.error);
    expect(read).toEqual(
      invalid(
        "`dev.liveReload` must be `true` or `false`",
        "`dev.persistTo` must be a relative path inside `.wrangler/`",
        "`dev.with` must be a list of paths to wrangler configs",
        "`dev.vars.A` must be a string",
        "`dev.unknown` is not a setting forge cf dev reads",
        "`tests.port` must be a whole number from 1 to 65535",
        "`tests.ip` must be an IPv4 address or `localhost`",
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

describe("readDevSettings — the dev profile's address", () => {
  for (const key of ["port", "ip"]) {
    it(`refuses \`dev.${key}\`, naming the wrangler config's \`dev\` block`, () => {
      expect(readDevSettings(planted({ dev: { [key]: key === "port" ? 8787 : "0.0.0.0" } }))).toEqual(
        invalid(`\`dev.${key}\` is not a setting: set \`${key}\` in the wrangler config's \`dev\` block, which devctl routes by`),
      );
    });
  }

  it("still reads `tests.port` and `tests.ip`", () => {
    expect(readDevSettings(planted({ tests: { port: 9100, ip: "0.0.0.0" } }))).toEqual({
      ok: true,
      data: { tests: { port: 9100, ip: "0.0.0.0" } },
    });
  });
});

const config = (dev?: unknown): WranglerConfig => (dev === undefined ? { name: "app" } : ({ name: "app", dev } as WranglerConfig));

describe("readDevBlock", () => {
  const PROTOCOL =
    'the wrangler config\'s `dev.local_protocol` must be `"https"`: forge cf dev serves only https, and devctl dials the scheme the block names';

  it("reads nothing from a config with no `dev` block", () => {
    expect(readDevBlock(config())).toEqual({ ok: true, data: {} });
  });

  it("reads the block's ip and port, ignoring wrangler's other keys", () => {
    expect(readDevBlock(config({ ip: "0.0.0.0", port: 9000, local_protocol: "https", upstream_protocol: "http" }))).toEqual({
      ok: true,
      data: { ip: "0.0.0.0", port: 9000 },
    });
  });

  it("reads a block that states only the protocol", () => {
    expect(readDevBlock(config({ local_protocol: "https" }))).toEqual({ ok: true, data: {} });
  });

  const refused: { name: string; dev: unknown; issues: string[] }[] = [
    { name: "an http block", dev: { ip: "0.0.0.0", port: 8787, local_protocol: "http" }, issues: [PROTOCOL] },
    { name: "a block with no protocol", dev: { ip: "0.0.0.0", port: 8787 }, issues: [PROTOCOL] },
    { name: "an empty block", dev: {}, issues: [PROTOCOL] },
    {
      name: "an ip forge cannot serve",
      dev: { ip: "::", local_protocol: "https" },
      issues: ["the wrangler config's `dev.ip` must be an IPv4 address or `localhost`"],
    },
    {
      name: "a port out of range",
      dev: { port: 70000, local_protocol: "https" },
      issues: ["the wrangler config's `dev.port` must be a whole number from 1 to 65535"],
    },
    {
      name: "a port as a string",
      dev: { port: "8787", local_protocol: "https" },
      issues: ["the wrangler config's `dev.port` must be a whole number from 1 to 65535"],
    },
    {
      name: "every fault at once",
      dev: { ip: 1, port: 0 },
      issues: [
        "the wrangler config's `dev.ip` must be an IPv4 address or `localhost`",
        "the wrangler config's `dev.port` must be a whole number from 1 to 65535",
        PROTOCOL,
      ],
    },
    { name: "a block that is not an object", dev: [], issues: ["the wrangler config's `dev` must be an object"] },
  ];
  for (const { name, dev, issues } of refused) {
    it(`refuses ${name}`, () => {
      expect(readDevBlock(config(dev))).toEqual({ ok: false, error: issues });
    });
  }
});

describe("findPortClash", () => {
  const cases: { name: string; served: "dev" | "tests"; settings: DevSettings; block: DevBlock; override: DevOverride; expected: unknown }[] = [
    {
      name: "the block's port 8788 against the tests default",
      served: "dev",
      settings: {},
      block: { port: 8788 },
      override: {},
      expected: { port: 8788, dev: "block", tests: "default" },
    },
    {
      name: "the file's tests.port 8787 against the dev default",
      served: "dev",
      settings: { tests: { port: 8787 } },
      block: {},
      override: {},
      expected: { port: 8787, dev: "default", tests: "file" },
    },
    {
      name: "the block and the file on one port",
      served: "tests",
      settings: { tests: { port: 9000 } },
      block: { port: 9000 },
      override: {},
      expected: { port: 9000, dev: "block", tests: "file" },
    },
    {
      name: "a dev flag of 8788",
      served: "dev",
      settings: {},
      block: {},
      override: { port: 8788 },
      expected: { port: 8788, dev: "flag", tests: "default" },
    },
    {
      name: "a tests flag equal to the block's port",
      served: "tests",
      settings: {},
      block: { port: 9100 },
      override: { port: 9100 },
      expected: { port: 9100, dev: "block", tests: "flag" },
    },
    {
      name: "a dev flag moving off the block's clashing port",
      served: "dev",
      settings: {},
      block: { port: 8788 },
      override: { port: 9000 },
      expected: undefined,
    },
    { name: "forge's defaults", served: "dev", settings: {}, block: {}, override: {}, expected: undefined },
  ];
  for (const { name, served, settings, block, override, expected } of cases) {
    it(`answers ${JSON.stringify(expected)} for ${name}`, () => {
      expect(findPortClash(served, settings, block, override)).toEqual(expected);
    });
  }

  it("names the port and where each profile took it from", () => {
    expect(describePortClash({ port: 9100, dev: "block", tests: "flag" })).toBe(
      "`dev` and `tests` would both serve port 9100 (`dev` from the wrangler config's `dev` block, `tests` from `--port`): give one of them another port, so `forge cf dev` and `forge cf dev --tests` can run side by side",
    );
  });

  it("names the settings file and forge's default as sources", () => {
    expect(describePortClash({ port: 8788, dev: "default", tests: "file" })).toBe(
      "`dev` and `tests` would both serve port 8788 (`dev` from forge's default, `tests` from `.forge/settings.json`): give one of them another port, so `forge cf dev` and `forge cf dev --tests` can run side by side",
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

  it("serves the dev profile on the block's ip and port, deriving the origin from them", () => {
    const profile = composeDevProfile("dev", {}, {}, { ip: "10.0.0.2", port: 9001 });
    expect([profile.ip, profile.port, profile.origin]).toEqual(["10.0.0.2", 9001, "https://10.0.0.2:9001"]);
  });

  it("listens on the block's 0.0.0.0 and reports the loopback origin", () => {
    const profile = composeDevProfile("dev", {}, {}, { ip: "0.0.0.0", port: 9000 });
    expect([profile.ip, profile.port, profile.origin]).toEqual(["0.0.0.0", 9000, "https://127.0.0.1:9000"]);
  });

  it("reports a section's origin while serving on the block's ip and port", () => {
    const profile = composeDevProfile("dev", { dev: { origin: "https://app.devbox.test" } }, {}, { ip: "0.0.0.0", port: 9001 });
    expect([profile.ip, profile.port, profile.origin]).toEqual(["0.0.0.0", 9001, "https://app.devbox.test"]);
  });

  it("serves the tests profile on its own section, never the block", () => {
    expect(composeDevProfile("tests", {}, {}, { ip: "0.0.0.0", port: 9000 })).toEqual(TESTS);
  });

  it("takes neither interactive nor clearState from a section that slipped past the reader", () => {
    const settings = { dev: { interactive: false, clearState: true }, tests: { interactive: true, clearState: false } } as DevSettings;
    expect([composeDevProfile("dev", settings), composeDevProfile("tests", settings)]).toEqual([DEV, TESTS]);
  });
});

describe("composeDevProfile — a run's override", () => {
  const LAYER = { ip: "10.0.0.2", port: 9001, origin: "https://app.devbox.test" };
  const OVERRIDE = { ip: "localhost", port: 9300, origin: "https://auth.localhost:9300" };
  const keys = ["ip", "port", "origin"] as const;
  type Key = (typeof keys)[number];
  const DEFAULT: Record<Key, string | number> = { ip: DEV.ip, port: DEV.port, origin: DEV.origin };

  for (const key of keys) {
    // The dev profile's ip and port come from the wrangler config's `dev` block, its origin from the settings section.
    const layer = (on: boolean): [DevSettings, DevBlock] => {
      if (!on) return [{}, {}];
      return key === "origin" ? [{ dev: { origin: LAYER.origin } }, {}] : [{}, { [key]: LAYER[key] }];
    };
    const layers: { name: string; on: boolean; override: DevOverride; expected: string | number }[] = [
      { name: "the default with neither", on: false, override: {}, expected: DEFAULT[key] },
      { name: "its home over the default", on: true, override: {}, expected: LAYER[key] },
      { name: "the override over its home", on: true, override: { [key]: OVERRIDE[key] }, expected: OVERRIDE[key] },
      { name: "the override over the default", on: false, override: { [key]: OVERRIDE[key] }, expected: OVERRIDE[key] },
    ];
    for (const { name, on, override, expected } of layers) {
      it(`serves ${key} from ${name}`, () => {
        const [settings, block] = layer(on);
        expect(composeDevProfile("dev", settings, override, block)[key]).toBe(expected);
      });
    }
  }

  it("derives the origin from the overridden ip and port, reporting loopback for 0.0.0.0", () => {
    const profile = composeDevProfile("tests", { tests: { ip: "10.0.0.2", port: 9001 } }, { ip: "0.0.0.0", port: 9200 });
    expect([profile.ip, profile.port, profile.origin]).toEqual(["0.0.0.0", 9200, "https://127.0.0.1:9200"]);
  });

  it("keeps the file's origin when only the port is overridden", () => {
    const profile = composeDevProfile("dev", { dev: { origin: "https://app.devbox.test" } }, { port: 9300 }, { port: 9001 });
    expect([profile.port, profile.origin]).toEqual([9300, "https://app.devbox.test"]);
  });

  it("changes nothing else in the profile", () => {
    expect(composeDevProfile("tests", {}, OVERRIDE)).toEqual({ ...TESTS, ...OVERRIDE });
  });
});

describe("resolveDevProfile", () => {
  const HTTPS = { local_protocol: "https" };

  const withTest = (dev?: unknown): WranglerConfig => ({ ...config(dev), env: { test: {} } });

  it("resolves each profile as composeDevProfile composes it from the settings and the block", () => {
    const root = planted({ tests: { port: 9100 } });
    const block = { ...HTTPS, port: 9001 };
    expect([resolveDevProfile(root, config(block), "dev"), resolveDevProfile(root, withTest(block), "tests")]).toEqual([
      { ok: true, data: { ...DEV, port: 9001, origin: "https://127.0.0.1:9001" } },
      { ok: true, data: { ...TESTS, port: 9100, origin: "https://127.0.0.1:9100" } },
    ]);
  });

  it("counts the run's override for the profile it serves", () => {
    expect(resolveDevProfile(fresh(), withTest(), "tests", { port: 9200 })).toEqual({
      ok: true,
      data: { ...TESTS, port: 9200, origin: "https://127.0.0.1:9200" },
    });
  });

  it("refuses settings it cannot read with describeDevSettingsProblem's message", () => {
    expect(resolveDevProfile(planted("{ not json"), config(), "tests")).toEqual({
      ok: false,
      error: describeDevSettingsProblem({ kind: "unreadable" }),
    });
  });

  it("refuses a block it cannot serve with each issue on its own line", () => {
    const block = readDevBlock(config({ port: 0, local_protocol: "http" }));
    expect([block.ok, resolveDevProfile(fresh(), config({ port: 0, local_protocol: "http" }), "tests")]).toEqual([
      false,
      { ok: false, error: block.ok ? "" : block.error.join("\n") },
    ]);
  });

  it("refuses dev and tests on one port with describePortClash's message", () => {
    const root = planted({ tests: { port: 9100 } });
    expect(resolveDevProfile(root, config({ ...HTTPS, port: 9100 }), "tests")).toEqual({
      ok: false,
      error: describePortClash({ port: 9100, dev: "block", tests: "file" }),
    });
  });

  it("refuses the tests profile on a config that declares no env.test, and serves the dev profile on it", () => {
    const [tests, dev] = [resolveDevProfile(fresh(), config(), "tests"), resolveDevProfile(fresh(), config(), "dev")];
    expect([tests.ok, !tests.ok && tests.error.startsWith("`forge cf dev --tests` serves `env.test`"), dev.ok]).toEqual([false, true, true]);
  });
});

describe("readServedConfig", () => {
  it("reads the wrangler config under root, by its absolute path", () => {
    const root = fresh();
    writeFileSync(join(root, "wrangler.jsonc"), '{ "name": "app" }');
    expect(readServedConfig(root)).toEqual({ ok: true, data: { path: join(root, "wrangler.jsonc"), config: { name: "app" } } });
  });

  it("refuses a root with no wrangler config with the lines forge cf dev prints", () => {
    const read = readServedConfig(fresh());
    expect([read.ok, !read.ok && read.error.split("\n").length]).toEqual([false, 2]);
  });
});
