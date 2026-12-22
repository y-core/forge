import { utf8Encode } from "../crypto/primitives/bytes";
import { composeSignatureBase, createFieldDictionaryReader } from "../security/web-bot-auth/signature-base";
import { serializeStructuredInnerList, serializeStructuredItem } from "../security/web-bot-auth/structured-field";
import type { StructuredInnerList, StructuredItem, StructuredParameters } from "../security/web-bot-auth/types";
import type { SignWebBotAuthOptions, WebBotAuthTestKey } from "./types";

const SIGNATURE_AGENT_FIELD = "signature-agent";

/** RFC 9421 App. B.1.4 test-key-ed25519 as JWKs, keyid its RFC 7638 thumbprint; the private half is published, so it signs only tests. @public */
export const WEB_BOT_AUTH_TEST_KEY: WebBotAuthTestKey = {
  keyid: "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U",
  publicJwk: { kty: "OKP", crv: "Ed25519", x: "JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs" },
  privateJwk: { kty: "OKP", crv: "Ed25519", x: "JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs", d: "n4Ni-HpISpVObnQMW0wOhCKROaIKqKtW_2ZYb2p9KcU" },
};

function readStringItem(value: string, params: StructuredParameters = new Map()): StructuredItem {
  return { kind: "item", value: { type: "string", value }, params };
}

function buildSignatureParams(options: SignWebBotAuthOptions): StructuredInnerList {
  return {
    kind: "inner-list",
    items: [readStringItem("@authority"), readStringItem(SIGNATURE_AGENT_FIELD, new Map([["key", { type: "string", value: options.label }]]))],
    params: new Map([
      ["created", { type: "integer", value: options.created }],
      ["keyid", { type: "string", value: options.key.keyid }],
      ["alg", { type: "string", value: "ed25519" }],
      ["expires", { type: "integer", value: options.expires }],
      ["tag", { type: "string", value: "web-bot-auth" }],
    ]),
  };
}

/** Signs `request` as one Web Bot Auth label over `@authority` and its dictionary Signature-Agent, replacing any Signature, Signature-Input and Signature-Agent; throws when a component cannot enter the base. @public */
export async function signWebBotAuth(request: Request, options: SignWebBotAuthOptions): Promise<Request> {
  const headers = new Headers(request.headers);
  headers.set(SIGNATURE_AGENT_FIELD, `${options.label}=${serializeStructuredItem(readStringItem(options.agent))}`);
  const covered = new Request(request.url, { method: request.method, headers });
  const params = buildSignatureParams(options);
  const base = composeSignatureBase(covered, params, createFieldDictionaryReader(covered));
  if (!base.ok) throw new Error(`signWebBotAuth: ${base.error.reason} ${base.error.component}`);
  const key = await crypto.subtle.importKey("jwk", options.key.privateJwk, { name: "Ed25519" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, utf8Encode(base.data)));
  headers.set("signature-input", `${options.label}=${serializeStructuredInnerList(params)}`);
  headers.set(
    "signature",
    `${options.label}=${serializeStructuredItem({ kind: "item", value: { type: "bytes", value: signature }, params: new Map() })}`,
  );
  return new Request(request, { headers });
}
