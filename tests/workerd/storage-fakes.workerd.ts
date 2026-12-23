import { expect, harnessTest } from "./harness.fixture";

const test = harnessTest({ config: new URL("../fixtures/workers-storage-fakes/wrangler.jsonc", import.meta.url).pathname });

interface Answers {
  real: Record<string, unknown>;
  fake: Record<string, unknown>;
}

const UNKNOWN_LENGTH = "TypeError: Provided readable stream must have a known length (request/response body or readable half of FixedLengthStream)";
const NOT_A_VALUE =
  "TypeError: Failed to execute 'put' on 'R2Bucket': parameter 2 is not of type 'JsReadableStream or ArrayBuffer or ArrayBufferView or string or Blob'.";
const METADATA = "Error: put: Your metadata headers exceed the maximum allowed metadata size. (10012)";
const UNSATISFIABLE = "Error: get: The requested range is not satisfiable (10039)";
const USED = "TypeError: Body has already been used. It can only be used once. Use tee() first if you need to read it twice.";
const badKey = (operation: string): string => `Error: ${operation}: The specified object name is not valid. (10020)`;

const R2_ANSWERS = {
  "stream of unknown length": UNKNOWN_LENGTH,
  "number value": NOT_A_VALUE,
  "object value": NOT_A_VALUE,
  "number value on a long key": NOT_A_VALUE,
  "malformed digest on a long key": "TypeError: SHA-256 is 64 hex characters, not 1",
  "malformed digest of a stream": "TypeError: SHA-256 is 64 hex characters, not 1",
  "null value": { answer: 0 },
  "put long key": badKey("put"),
  "put long key in fewer characters": badKey("put"),
  "put 1024-byte key": { answer: 1 },
  "get long key": badKey("get"),
  "head long key": badKey("head"),
  "delete long key": badKey("delete"),
  "metadata 9000": METADATA,
  "metadata 8193": METADATA,
  "metadata 8192": { answer: 1 },
  "metadata over the limit in two-byte characters": METADATA,
  "metadata at the limit in two-byte characters": { answer: 1 },
  "range zero length": UNSATISFIABLE,
  "range zero suffix": UNSATISFIABLE,
  "range negative offset": "RangeError: Invalid range. Starting offset (-1) must be greater than or equal to 0.",
  "range negative length": "RangeError: Invalid range. Length (-1) must be greater than or equal to 0.",
  "range negative suffix": "RangeError: Invalid suffix. Suffix (-1) must be greater than or equal to 0.",
  "range NaN offset": "RangeError: Invalid range. Starting offset (nan) must be greater than or equal to 0.",
  "range fractional offset": "RangeError: Invalid range. Starting offset (1.5) must be an integer, not floating point.",
  "range fractional length": "RangeError: Invalid range. Length (2.5) must be an integer, not floating point.",
  "range fractional suffix": "RangeError: Invalid range. Suffix (2.5) must be an integer, not floating point.",
  "range suffix with offset": "TypeError: Suffix is incompatible with offset.",
  "range suffix with length": "TypeError: Suffix is incompatible with length.",
  "range past the end": UNSATISFIABLE,
  "range overrun": { answer: "ij" },
  "range suffix overrun": { answer: "abcdefghij" },
  "range infinite length": { answer: "abcdefghij" },
  "range infinite offset": { answer: "abcdefghij" },
  "range infinite suffix": { answer: "abcdefghij" },
  "range malformed on a missing key": "RangeError: Invalid range. Starting offset (-1) must be greater than or equal to 0.",
  "range past the end of a missing key": { answer: null },
  "range offset on an empty object": UNSATISFIABLE,
  "range suffix on an empty object": UNSATISFIABLE,
  "range naming nothing on an empty object": UNSATISFIABLE,
  "text after text": USED,
  "text after arrayBuffer": USED,
  "text after blob": USED,
  "text after reading body": USED,
  "text after canceling body": USED,
  "text after looking at body": { answer: "abcdefghij" },
  "text while a reader holds body": "TypeError: This ReadableStream is currently locked to a reader.",
  "object kept after every refusal": { answer: "abcdefghij" },
};

const KV_ANSWERS = {
  "ttl shorter than expiration": { answer: "expirationTtl" },
  "ttl longer than expiration": { answer: "expirationTtl" },
  "ttl beside a past expiration": { answer: "expirationTtl" },
};

test("the R2 and KV fakes answer each row as the real bindings do", async ({ served }) => {
  const { r2, kv } = (await (await fetch(served.origin)).json()) as { r2: Answers; kv: Answers };
  expect(r2.real).toEqual(R2_ANSWERS);
  expect(r2.fake).toEqual(R2_ANSWERS);
  expect(kv.real).toEqual(KV_ANSWERS);
  expect(kv.fake).toEqual(KV_ANSWERS);
});
