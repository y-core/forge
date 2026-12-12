// Generated from src/testing/webauthn.ts by `bun run gen:bundles` — do not edit.

// src/testing/webauthn.ts
async function addVirtualAuthenticator(page, options = {}) {
  const session = await page.context().newCDPSession(page);
  await session.send("WebAuthn.enable");
  const { authenticatorId } = await session.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      ...options.prf ? { hasPrf: true } : {}
    }
  });
  return { session, authenticatorId };
}
export {
  addVirtualAuthenticator
};
