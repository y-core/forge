import { resolveAuthServices } from "../../../src/auth/keys/ring";
import { decodeCosePublicKey } from "../../../src/auth/passkey/cose";
import { verifyPasskeySignature } from "../../../src/auth/passkey/signature";
import { hexToBytes } from "../../../src/crypto/primitives/bytes";
import { createTestContext } from "../../../src/testing/context";
import vector from "./ml-dsa-65.vector.json";

const fixedKey = hexToBytes("0f328854bb8d3fe151893c6bb80e0298d42b867e556a95190618a51b75d8b8e9");

async function services(request: Request, env: Record<string, unknown>): Promise<Response> {
  try {
    const resolved = await resolveAuthServices(createTestContext(request, { env }), {
      ring: () => ({ activeKeyId: "k1", keys: { k1: fixedKey } }),
      algorithms: [-48, -49, -50],
    });
    return Response.json({ algorithms: resolved.algorithms });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

async function verify(): Promise<Response> {
  const { key } = decodeCosePublicKey(hexToBytes(vector.cosePublicKey));
  const signature = hexToBytes(vector.signature);
  const signed = hexToBytes(vector.signed);
  const tampered = signed.slice();
  tampered[0] = (tampered[0] ?? 0) ^ 1;
  return Response.json({
    genuine: await verifyPasskeySignature(key, signature, signed),
    tampered: await verifyPasskeySignature(key, signature, tampered),
  });
}

export default {
  async fetch(request: Request, env: Record<string, unknown>): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/services") return services(request, env);
    if (pathname === "/verify") return verify();
    return new Response("Not Found", { status: 404 });
  },
};
