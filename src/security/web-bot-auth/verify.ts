import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { assertWholeAtLeastOne, readEpochSeconds } from "../signature-limits";
import { deriveJwkThumbprint, importEd25519Jwk, verifyEd25519Signature } from "./key";
import { composeSignatureBase, createFieldDictionaryReader } from "./signature-base";
import { parseStructuredDictionary, parseStructuredItem, serializeStructuredItem } from "./structured-field";
import type {
  FieldDictionaryReader,
  StructuredBareItem,
  StructuredDictionary,
  StructuredFieldError,
  StructuredInnerList,
  StructuredItem,
  StructuredParameters,
  VerifyWebBotAuthOptions,
  WebBotAuthInvalidReason,
  WebBotAuthKeyLookup,
  WebBotAuthLabelResult,
  WebBotAuthSignature,
} from "./types";

const WEB_BOT_AUTH_TAG = "web-bot-auth";
const ED25519_ALG = "ed25519";
const ALLOWED_DERIVED = ["@authority", "@target-uri", "@method", "@path", "@query"] as const;
const SIGNATURE_AGENT_FIELD = "signature-agent";
const LEGACY_AGENT_COMPONENT = '"signature-agent"';
const WEB_BOT_AUTH_TOLERANCE_SECONDS_DEFAULT = 300;

/** How many labels one call decides, in wire order; each label past it is invalid `too-many-labels`, with no base composed and no lookup. @internal */
export const MAX_WEB_BOT_AUTH_LABELS = 8;

interface LabelFailure {
  readonly reason: WebBotAuthInvalidReason;
  readonly detail?: string;
}

interface SignedParams {
  readonly keyid: string;
  readonly created: number;
  readonly expires: number;
  readonly nonce: string | undefined;
}

type AgentForm = "dictionary" | "legacy";

interface Coverage {
  readonly components: readonly string[];
  readonly agentForm: AgentForm;
}

interface SignatureAgent {
  readonly agent: string;
  readonly agentUrl: string;
}

interface LabelMembers {
  readonly input: StructuredItem | StructuredInnerList | undefined;
  readonly signature: StructuredItem | StructuredInnerList | undefined;
}

interface ValidityClock {
  readonly nowSeconds: number;
  readonly toleranceSeconds: number;
}

interface VerifyCall {
  readonly request: Request;
  readonly clock: ValidityClock;
  readonly readDictionary: FieldDictionaryReader;
  readonly readLegacyAgent: () => Result<StructuredItem, string>;
  readonly lookupKey: WebBotAuthKeyLookup;
}

function refuse(label: string, failure: LabelFailure): WebBotAuthLabelResult {
  return failure.detail === undefined
    ? { label, outcome: "invalid", reason: failure.reason }
    : { label, outcome: "invalid", reason: failure.reason, detail: failure.detail };
}

function readStringParam(params: StructuredParameters, name: string): string | undefined {
  const value = params.get(name);
  return value?.type === "string" ? value.value : undefined;
}

function readIntegerParam(params: StructuredParameters, name: string): number | undefined {
  const value = params.get(name);
  return value?.type === "integer" ? value.value : undefined;
}

function isStringValue(value: StructuredBareItem | undefined, expected: string): boolean {
  return value?.type === "string" && value.value === expected;
}

function readSignedParams(params: StructuredParameters): Result<SignedParams, LabelFailure> {
  if (!isStringValue(params.get("tag"), WEB_BOT_AUTH_TAG)) return err({ reason: "tag-mismatch" });
  const alg = params.get("alg");
  if (alg !== undefined && !isStringValue(alg, ED25519_ALG)) return err({ reason: "unsupported-algorithm" });
  const keyid = readStringParam(params, "keyid");
  if (keyid === undefined) return err({ reason: "missing-keyid" });
  const created = readIntegerParam(params, "created");
  if (created === undefined) return err({ reason: "missing-created" });
  const expires = readIntegerParam(params, "expires");
  if (expires === undefined) return err({ reason: "missing-expires" });
  return ok({ keyid, created, expires, nonce: readStringParam(params, "nonce") });
}

function checkValidityWindow(params: SignedParams, clock: ValidityClock): Result<SignedParams, LabelFailure> {
  if (params.expires < params.created) return err({ reason: "expires-before-created" });
  if (clock.nowSeconds - params.expires > clock.toleranceSeconds) return err({ reason: "expired" });
  if (params.created - clock.nowSeconds > clock.toleranceSeconds) return err({ reason: "not-yet-valid" });
  return ok(params);
}

function readValidityClock(options: VerifyWebBotAuthOptions): ValidityClock {
  const toleranceSeconds = options.toleranceSeconds ?? WEB_BOT_AUTH_TOLERANCE_SECONDS_DEFAULT;
  assertWholeAtLeastOne(
    "verifyWebBotAuth",
    "toleranceSeconds",
    toleranceSeconds,
    "second",
    "a zero window refuses every label from a clock not in step",
  );
  return { nowSeconds: readEpochSeconds(options.now), toleranceSeconds };
}

function isSupportedComponent(item: StructuredItem): boolean {
  if (item.value.type !== "string") return false;
  const name = item.value.value;
  if (ALLOWED_DERIVED.some((derived) => derived === name)) return item.params.size === 0;
  if (name !== SIGNATURE_AGENT_FIELD) return false;
  return item.params.size === 0 || (item.params.size === 1 && item.params.get("key")?.type === "string");
}

function readCoverage(label: string, items: readonly StructuredItem[]): Result<Coverage, LabelFailure> {
  const components: string[] = [];
  for (const item of items) {
    const id = serializeStructuredItem(item);
    if (!isSupportedComponent(item)) return err({ reason: "unsupported-component", detail: id });
    if (components.includes(id)) return err({ reason: "duplicate-component", detail: id });
    components.push(id);
  }
  if (!components.includes('"@authority"') && !components.includes('"@target-uri"')) return err({ reason: "authority-not-covered" });
  if (components.includes(`"${SIGNATURE_AGENT_FIELD}";key="${label}"`)) return ok({ components, agentForm: "dictionary" });
  if (components.includes(LEGACY_AGENT_COMPONENT)) return ok({ components, agentForm: "legacy" });
  return err({ reason: "signature-agent-not-covered" });
}

function createLegacyAgentReader(request: Request): () => Result<StructuredItem, string> {
  let parsed: Result<StructuredItem, string> | undefined;
  return () => {
    if (parsed !== undefined) return parsed;
    const item = parseStructuredItem("Signature-Agent", request.headers.get(SIGNATURE_AGENT_FIELD) ?? "");
    parsed = item.ok ? item : err(item.error.message);
    return parsed;
  };
}

function createSharedKeyLookup(lookupKey: WebBotAuthKeyLookup): WebBotAuthKeyLookup {
  const pending = new Map<string, Promise<JsonWebKey | undefined>>();
  return ({ agent, keyid }) => {
    const key = JSON.stringify([agent, keyid]);
    const known = pending.get(key);
    if (known !== undefined) return known;
    const answer = lookupKey({ agent, keyid });
    pending.set(key, answer);
    return answer;
  };
}

function readAgentMember(call: VerifyCall, label: string, form: AgentForm): Result<StructuredItem, string> {
  if (form === "legacy") return call.readLegacyAgent();
  const member = call.readDictionary(SIGNATURE_AGENT_FIELD)?.get(label);
  return member?.kind === "item" ? ok(member) : err("member is not a string");
}

function readSignatureAgent(call: VerifyCall, label: string, form: AgentForm): Result<SignatureAgent, string> {
  const member = readAgentMember(call, label, form);
  if (!member.ok) return member;
  if (member.data.params.size !== 0) return err("member carries parameters");
  if (member.data.value.type !== "string") return err("member is not a string");
  const agentUrl = member.data.value.value;
  const url = URL.parse(agentUrl);
  if (url?.protocol !== "https:") return err("not an absolute https URL");
  url.search = "";
  url.hash = "";
  return ok({ agent: url.href, agentUrl });
}

function describeSignature(agent: SignatureAgent, params: SignedParams, coverage: Coverage): WebBotAuthSignature {
  const signature = { ...agent, keyid: params.keyid, created: params.created, expires: params.expires, components: coverage.components };
  return params.nonce === undefined ? signature : { ...signature, nonce: params.nonce };
}

async function decideSignature(
  label: string,
  signature: WebBotAuthSignature,
  signatureBytes: Uint8Array<ArrayBuffer>,
  base: string,
  lookupKey: WebBotAuthKeyLookup,
): Promise<WebBotAuthLabelResult> {
  const jwk = await lookupKey({ agent: signature.agent, keyid: signature.keyid });
  if (jwk === undefined) return { label, outcome: "unverified", reason: "unknown-key", signature };
  const key = await importEd25519Jwk(jwk);
  if (!key.ok) return { label, outcome: "unverified", reason: "unsupported-key", signature };
  const thumbprint = await deriveJwkThumbprint(jwk);
  if (!thumbprint.ok || thumbprint.data !== signature.keyid) return { label, outcome: "unverified", reason: "key-mismatch", signature };
  if (!(await verifyEd25519Signature(key.data, signatureBytes, base))) return refuse(label, { reason: "signature-mismatch" });
  return { label, outcome: "verified", signature };
}

async function verifyLabel(call: VerifyCall, label: string, members: LabelMembers): Promise<WebBotAuthLabelResult> {
  const { input, signature } = members;
  if (input === undefined || signature === undefined) return refuse(label, { reason: "unpaired-label" });
  if (input.kind !== "inner-list") return refuse(label, { reason: "malformed-signature-input" });
  if (signature.kind !== "item" || signature.value.type !== "bytes") return refuse(label, { reason: "malformed-signature" });
  const params = readSignedParams(input.params);
  if (!params.ok) return refuse(label, params.error);
  const timely = checkValidityWindow(params.data, call.clock);
  if (!timely.ok) return refuse(label, timely.error);
  const coverage = readCoverage(label, input.items);
  if (!coverage.ok) return refuse(label, coverage.error);
  const base = composeSignatureBase(call.request, input, call.readDictionary);
  if (!base.ok) return refuse(label, { reason: base.error.reason, detail: base.error.component });
  const agent = readSignatureAgent(call, label, coverage.data.agentForm);
  if (!agent.ok) return refuse(label, { reason: "malformed-signature-agent", detail: agent.error });
  const described = describeSignature(agent.data, params.data, coverage.data);
  return decideSignature(label, described, signature.value.value, base.data, call.lookupKey);
}

function listLabels(inputs: StructuredDictionary, signatures: StructuredDictionary): readonly string[] {
  return [...new Set([...inputs.keys(), ...signatures.keys()])];
}

/** Verifies the first `MAX_WEB_BOT_AUTH_LABELS` Web Bot Auth signature labels on a request per draft-ietf-webbotauth-httpsig-protocol-01, refusing a label outside its `created`–`expires` window beyond the clock skew, and looking each distinct agent and keyid up once. @public */
export async function verifyWebBotAuth(
  request: Request,
  options: VerifyWebBotAuthOptions,
): Promise<Result<readonly WebBotAuthLabelResult[], StructuredFieldError>> {
  const clock = readValidityClock(options);
  const inputs = parseStructuredDictionary("Signature-Input", request.headers.get("signature-input") ?? "");
  if (!inputs.ok) return inputs;
  const signatures = parseStructuredDictionary("Signature", request.headers.get("signature") ?? "");
  if (!signatures.ok) return signatures;
  const labels = listLabels(inputs.data, signatures.data);
  const members = (label: string): LabelMembers => ({ input: inputs.data.get(label), signature: signatures.data.get(label) });
  const call: VerifyCall = {
    request,
    clock,
    readDictionary: createFieldDictionaryReader(request),
    readLegacyAgent: createLegacyAgentReader(request),
    lookupKey: createSharedKeyLookup(options.lookupKey),
  };
  const decide = (label: string, index: number): Promise<WebBotAuthLabelResult> =>
    index < MAX_WEB_BOT_AUTH_LABELS ? verifyLabel(call, label, members(label)) : Promise.resolve(refuse(label, { reason: "too-many-labels" }));
  return ok(await Promise.all(labels.map(decide)));
}
