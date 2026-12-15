const URI_COMPONENT = String.raw`(?:[A-Za-z0-9\-_.!~*'()]|%[0-9A-F]{2})+`;

const TOTP_URI = new RegExp(
  String.raw`^otpauth://totp/(${URI_COMPONENT}):${URI_COMPONENT}\?secret=[A-Z2-7]+&issuer=(${URI_COMPONENT})&algorithm=SHA1&digits=[6-8]&period=[1-9][0-9]{0,2}$`,
);

/** An `otpauth://totp/` provisioning URI in exactly the shape forge's authenticator-app factor emits; the JSX renderer admits it on an `<a href>` alone. Built only by `parseOtpauthTotpUri`. @public */
export class OtpauthTotpUri {
  readonly #uri: string;

  private constructor(uri: string) {
    this.#uri = uri;
  }

  toString(): string {
    return this.#uri;
  }

  static parse(value: string): OtpauthTotpUri | null {
    const match = TOTP_URI.exec(value);
    return match !== null && match[1] === match[2] ? new OtpauthTotpUri(value) : null;
  }

  /** Whether `value` was built by `parse`, which a prototype copy cannot fake. */
  static isParsed(value: unknown): value is OtpauthTotpUri {
    return typeof value === "object" && value !== null && #uri in value;
  }
}

/** `value` as an `OtpauthTotpUri` when it is an `otpauth://totp/` URI of the factor's own shape — label, secret, issuer, algorithm, digits and period in that order, the label's issuer matching the parameter — or `null`. @public */
export function parseOtpauthTotpUri(value: string): OtpauthTotpUri | null {
  return OtpauthTotpUri.parse(value);
}

/** Type guard for an {@link OtpauthTotpUri} that `parseOtpauthTotpUri` built. @internal */
export function isOtpauthTotpUri(value: unknown): value is OtpauthTotpUri {
  return OtpauthTotpUri.isParsed(value);
}
