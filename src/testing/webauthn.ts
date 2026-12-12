import type { CDPSession, Page } from "@playwright/test";

/** What the virtual authenticator offers beyond a resident, user-verifying CTAP2 platform key. @public */
export interface VirtualAuthenticatorOptions {
  readonly prf?: boolean | undefined;
}

/** The CDP session the authenticator lives on, and its id for later `WebAuthn.*` calls. @public */
export interface VirtualAuthenticator {
  readonly session: CDPSession;
  readonly authenticatorId: string;
}

/** Attaches a CDP virtual authenticator to `page`; Chromium only, since Firefox and WebKit expose no CDP WebAuthn domain. @public */
export async function addVirtualAuthenticator(page: Page, options: VirtualAuthenticatorOptions = {}): Promise<VirtualAuthenticator> {
  const session = await page.context().newCDPSession(page);
  await session.send("WebAuthn.enable");
  const { authenticatorId } = await session.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      ...(options.prf ? { hasPrf: true } : {}),
    },
  });
  return { session, authenticatorId };
}
