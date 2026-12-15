import { describe, expect, it } from "bun:test";

import { isOtpauthTotpUri, OtpauthTotpUri, parseOtpauthTotpUri } from "./otpauth";

const SECRET = "JBSWY3DPEHPK3PXP";

const EMITTED = `otpauth://totp/Forge%20Demo:person%40example.com?secret=${SECRET}&issuer=Forge%20Demo&algorithm=SHA1&digits=6&period=30`;

describe("parseOtpauthTotpUri", () => {
  it.each([
    { shape: "the factor's default enrollment", uri: EMITTED },
    {
      shape: "an account holding an encoded colon",
      uri: `otpauth://totp/Issuer%20from%20env:ops%20desk%3Aada%40example.test?secret=${SECRET}&issuer=Issuer%20from%20env&algorithm=SHA1&digits=6&period=30`,
    },
    { shape: "the widest code and longest period", uri: `otpauth://totp/A:b?secret=${SECRET}&issuer=A&algorithm=SHA1&digits=8&period=120` },
    {
      shape: "an issuer encodeURIComponent leaves its unreserved marks in",
      uri: `otpauth://totp/Ada's_(ops)-~.!*:b?secret=${SECRET}&issuer=Ada's_(ops)-~.!*&algorithm=SHA1&digits=7&period=15`,
    },
  ])("admits $shape, reading back the URI it was given", ({ uri }) => {
    const parsed = parseOtpauthTotpUri(uri);
    expect([isOtpauthTotpUri(parsed), String(parsed)]).toEqual([true, uri]);
  });

  it.each([
    { refused: "an https URL", uri: "https://example.com/" },
    { refused: "a javascript: URL", uri: "javascript:alert(1)" },
    { refused: "a javascript: URL carrying the shape after it", uri: `javascript:alert(1)//${EMITTED}` },
    { refused: "an HOTP URI", uri: EMITTED.replace("otpauth://totp/", "otpauth://hotp/") },
    { refused: "an uppercase scheme", uri: EMITTED.replace("otpauth:", "OTPAUTH:") },
    { refused: "a leading space", uri: ` ${EMITTED}` },
    { refused: "a trailing newline", uri: `${EMITTED}\n` },
    { refused: "a second secret appended", uri: `${EMITTED}&secret=AAAAAAAAAAAAAAAA` },
    { refused: "an extra parameter", uri: `${EMITTED}&image=https://evil.example/x.png` },
    { refused: "a fragment", uri: `${EMITTED}#x` },
    { refused: "the parameters reordered", uri: `otpauth://totp/A:b?issuer=A&secret=${SECRET}&algorithm=SHA1&digits=6&period=30` },
    {
      refused: "a label issuer the parameter does not match",
      uri: `otpauth://totp/Bank:b?secret=${SECRET}&issuer=Forge&algorithm=SHA1&digits=6&period=30`,
    },
    { refused: "another algorithm", uri: EMITTED.replace("algorithm=SHA1", "algorithm=SHA256") },
    { refused: "nine digits", uri: EMITTED.replace("digits=6", "digits=9") },
    { refused: "a zero-led period", uri: EMITTED.replace("period=30", "period=030") },
    { refused: "a lowercase secret", uri: EMITTED.replace(SECRET, SECRET.toLowerCase()) },
    { refused: "a padded secret", uri: EMITTED.replace(SECRET, `${SECRET}====`) },
    { refused: "an empty secret", uri: EMITTED.replace(SECRET, "") },
    { refused: "an unencoded space in the label", uri: EMITTED.replace("Forge%20Demo:", "Forge Demo:") },
    { refused: "a quote in the label", uri: EMITTED.replace("person%40", 'person"><script>') },
    { refused: "a lowercase percent escape", uri: EMITTED.replace("%40", "%4a") },
    { refused: "no account in the label", uri: `otpauth://totp/A:?secret=${SECRET}&issuer=A&algorithm=SHA1&digits=6&period=30` },
    { refused: "the empty string", uri: "" },
  ])("refuses $refused", ({ uri }) => {
    expect(parseOtpauthTotpUri(uri)).toBeNull();
  });
});

describe("OtpauthTotpUri", () => {
  it("is not counted as one when copied off its prototype", () => {
    expect([isOtpauthTotpUri(Object.create(OtpauthTotpUri.prototype)), isOtpauthTotpUri(EMITTED), isOtpauthTotpUri(null)]).toEqual([
      false,
      false,
      false,
    ]);
  });
});
