import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { checkIccProfile, renderIccModule } from "./icc-profile";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function profileOf(over: Partial<{ length: number; device: string; signature: string }> = {}): Uint8Array {
  const bytes = new Uint8Array(128);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, over.length ?? bytes.length);
  bytes.set(
    [...(over.device ?? "mntr")].map((character) => character.charCodeAt(0)),
    12,
  );
  bytes.set(
    [...(over.signature ?? "acsp")].map((character) => character.charCodeAt(0)),
    36,
  );
  return bytes;
}

const CONFIG = { profile: "profile.icc", module: "icc.ts", fixer: "bun run gen:icc" };

function checked(profile: Uint8Array, module?: string): ReturnType<typeof checkIccProfile> {
  const root = mkdtempSync(resolve(tmpdir(), "forge-icc-"));
  roots.push(root);
  writeFileSync(resolve(root, "profile.icc"), profile);
  writeFileSync(resolve(root, "icc.ts"), module ?? renderIccModule(CONFIG, profile));
  return checkIccProfile({ root, ...CONFIG });
}

describe("the committed ICC module is held against the profile beside it", () => {
  test("passes where the module carries the profile's own bytes", () => {
    expect(checked(profileOf()).findings).toEqual([]);
  });

  test("fails where the profile was replaced without regenerating the module", () => {
    const stale = renderIccModule(CONFIG, profileOf());
    expect(checked(profileOf({ device: "prtr" }), stale).findings).not.toEqual([]);
  });

  test("fails where the module carries the profile's bytes but a hand edit beside them", () => {
    const edited = renderIccModule(CONFIG, profileOf()).replace("let decoded", "// edited by hand\nlet decoded");
    expect(checked(profileOf(), edited).findings.at(0)?.message).toBe("the committed ICC module no longer carries the profile beside it");
  });

  test("passes where a formatter rewrapped the module, leaving every literal as generated", () => {
    const rewrapped = renderIccModule(CONFIG, profileOf()).replace("const ENCODED =\n  ", "const ENCODED = ");
    expect(rewrapped).not.toBe(renderIccModule(CONFIG, profileOf()));
    expect(checked(profileOf(), rewrapped).findings).toEqual([]);
  });

  test("names the configured fixer in the failure", () => {
    const stale = renderIccModule(CONFIG, profileOf());
    expect(
      checked(profileOf({ device: "prtr" }), stale)
        .findings.at(0)
        ?.detail?.at(-1),
    ).toBe("run `bun run gen:icc` and review the diff");
  });

  test("fails where the module is missing altogether", () => {
    const root = mkdtempSync(resolve(tmpdir(), "forge-icc-"));
    roots.push(root);
    writeFileSync(resolve(root, "profile.icc"), profileOf());
    expect(checkIccProfile({ root, ...CONFIG, module: "absent.ts" }).findings).not.toEqual([]);
  });
});

describe("the profile itself is one PDF/A can name as an output intent", () => {
  test("rejects a device class PDF/A does not admit", () => {
    expect(
      checked(profileOf({ device: "spac" }))
        .findings.at(0)
        ?.detail?.join(" "),
    ).toContain("device class");
  });

  test("admits the printer class beside the display one", () => {
    expect(checked(profileOf({ device: "prtr" })).findings).toEqual([]);
  });

  test("rejects a header whose declared length is not the file's", () => {
    expect(
      checked(profileOf({ length: 9999 }))
        .findings.at(0)
        ?.detail?.join(" "),
    ).toContain("declares 9999 bytes");
  });

  test("rejects a file carrying no profile signature at all", () => {
    expect(
      checked(profileOf({ signature: "junk" }))
        .findings.at(0)
        ?.detail?.join(" "),
    ).toContain("rather than acsp");
  });
});
