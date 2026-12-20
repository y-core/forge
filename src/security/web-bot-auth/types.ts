/** One RFC 8941 bare item, in the subset Web Bot Auth reads. @internal */
export type StructuredBareItem =
  | { readonly type: "integer"; readonly value: number }
  | { readonly type: "string"; readonly value: string }
  | { readonly type: "token"; readonly value: string }
  | { readonly type: "bytes"; readonly value: Uint8Array<ArrayBuffer> }
  | { readonly type: "boolean"; readonly value: boolean };

/** RFC 8941 parameters, in wire order. @internal */
export type StructuredParameters = ReadonlyMap<string, StructuredBareItem>;

/** An RFC 8941 Item: a bare item and its parameters. @internal */
export interface StructuredItem {
  readonly kind: "item";
  readonly value: StructuredBareItem;
  readonly params: StructuredParameters;
}

/** An RFC 8941 Inner List: items and the list's own parameters. @internal */
export interface StructuredInnerList {
  readonly kind: "inner-list";
  readonly items: readonly StructuredItem[];
  readonly params: StructuredParameters;
}

/** An RFC 8941 Dictionary, members in wire order. @internal */
export type StructuredDictionary = ReadonlyMap<string, StructuredItem | StructuredInnerList>;

/** Answers a request field parsed as a Dictionary, or `undefined` when the field is absent or does not parse as one. @internal */
export type FieldDictionaryReader = (name: string) => StructuredDictionary | undefined;

/** Where a structured header failed to parse: the header, the member being read, and the offset into the field value. @public */
export interface StructuredFieldError {
  /** `Signature-Input`, `Signature` or `Signature-Agent`. */
  readonly header: string;
  /** The dictionary member whose value failed, or `undefined` when the failure is at a member key or outside a dictionary. */
  readonly member: string | undefined;
  /** Zero-based index into the field value. */
  readonly offset: number;
  /** `<header>: member "<member>": <problem> at offset <offset>`, the member clause omitted when there is none. */
  readonly message: string;
}

/** Why a covered component could not enter the signature base. @internal */
export interface SignatureBaseFailure {
  readonly reason: "unsupported-component" | "duplicate-component" | "component-missing" | "malformed-component";
  /** The component identifier as serialized, such as `"signature-agent";key="sig1"`. */
  readonly component: string;
}

/** What `verifyWebBotAuth` asks the caller's key lookup: the Signature-Agent URL and the keyid, never the keyid alone. @public */
export interface WebBotAuthKeyQuery {
  /** The Signature-Agent URL the label covers, query and fragment dropped, as `URL.href` serializes it. */
  readonly agent: string;
  readonly keyid: string;
}

/** Answers the JWK that `agent` publishes under `keyid`, or `undefined` when it has none or cannot be resolved. @public */
export type WebBotAuthKeyLookup = (query: WebBotAuthKeyQuery) => Promise<JsonWebKey | undefined>;

/** Options for `verifyWebBotAuth`: the key lookup that resolves every label's key, and the clock each label's validity window is judged by. @public */
export interface VerifyWebBotAuthOptions {
  readonly lookupKey: WebBotAuthKeyLookup;
  /** Allowed clock skew in seconds, in either direction; defaults to 300. */
  readonly toleranceSeconds?: number;
  /** Milliseconds since the epoch; defaults to `Date.now`. */
  readonly now?: () => number;
}

/** A structurally valid Web Bot Auth signature: who it names, under which key, and its unjudged validity window. @public */
export interface WebBotAuthSignature {
  /** The Signature-Agent URL as the key lookup received it, query and fragment dropped. */
  readonly agent: string;
  /** The Signature-Agent URL as sent. */
  readonly agentUrl: string;
  readonly keyid: string;
  /** Seconds since the epoch, as signed; no later than the clock plus the tolerance. */
  readonly created: number;
  /** Seconds since the epoch, as signed; no earlier than the clock minus the tolerance. */
  readonly expires: number;
  readonly nonce?: string;
  /** Every covered component identifier, serialized, in signed order. */
  readonly components: readonly string[];
}

/** Why a label is malformed, lies outside its validity window, covers a component it may not, fails its signature check, or lies past the per-call label cap (`too-many-labels`). @public */
export type WebBotAuthInvalidReason =
  | "too-many-labels"
  | "unpaired-label"
  | "malformed-signature-input"
  | "malformed-signature"
  | "tag-mismatch"
  | "unsupported-algorithm"
  | "missing-keyid"
  | "missing-created"
  | "missing-expires"
  | "expired"
  | "not-yet-valid"
  | "expires-before-created"
  | "unsupported-component"
  | "duplicate-component"
  | "authority-not-covered"
  | "signature-agent-not-covered"
  | "component-missing"
  | "malformed-component"
  | "malformed-signature-agent"
  | "signature-mismatch";

/** Why a well-formed label could not be decided: no key, a key of another type, or a key whose thumbprint is not the keyid. @public */
export type WebBotAuthUnverifiedReason = "unknown-key" | "unsupported-key" | "key-mismatch";

/** One signature label's outcome, per draft-ietf-webbotauth-httpsig-protocol-01 App. C.1. @public */
export type WebBotAuthLabelResult =
  | { readonly label: string; readonly outcome: "verified"; readonly signature: WebBotAuthSignature }
  | { readonly label: string; readonly outcome: "unverified"; readonly reason: WebBotAuthUnverifiedReason; readonly signature: WebBotAuthSignature }
  | { readonly label: string; readonly outcome: "invalid"; readonly reason: WebBotAuthInvalidReason; readonly detail?: string };
