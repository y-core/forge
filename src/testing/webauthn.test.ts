import { describe, expect, it } from "bun:test";

import type { Page } from "@playwright/test";

import { addVirtualAuthenticator } from "./webauthn";

const DEFAULT_OPTIONS = { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true };

function createFakePage() {
  const calls: [string, unknown][] = [];
  const targets: unknown[] = [];
  const session = {
    send: async (method: string, params?: unknown) => {
      calls.push([method, params]);
      return method === "WebAuthn.addVirtualAuthenticator" ? { authenticatorId: "auth-1" } : {};
    },
  };
  const page = {
    context: () => ({
      newCDPSession: async (target: unknown) => {
        targets.push(target);
        return session;
      },
    }),
  };
  return { page: page as unknown as Page, session, calls, targets };
}

describe("addVirtualAuthenticator", () => {
  it("opens a CDP session on the page, enables WebAuthn and adds a resident, user-verifying CTAP2 platform key", async () => {
    const fake = createFakePage();
    const added = await addVirtualAuthenticator(fake.page);
    expect({ targets: fake.targets, calls: fake.calls, added }).toStrictEqual({
      targets: [fake.page],
      calls: [
        ["WebAuthn.enable", undefined],
        ["WebAuthn.addVirtualAuthenticator", { options: DEFAULT_OPTIONS }],
      ],
      added: { session: fake.session, authenticatorId: "auth-1" },
    });
  });

  it.each([
    { prf: true, options: { ...DEFAULT_OPTIONS, hasPrf: true } },
    { prf: false, options: DEFAULT_OPTIONS },
  ])("adds PRF support only when prf is $prf", async ({ prf, options }) => {
    const fake = createFakePage();
    await addVirtualAuthenticator(fake.page, { prf });
    expect(fake.calls[1]).toStrictEqual(["WebAuthn.addVirtualAuthenticator", { options }]);
  });
});
