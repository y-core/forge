// `String.fromCharCode` takes a slice at a time: a spread of a whole multi-megabyte file overflows the stack.
const BASE64_CHUNK = 0x8000;

/** Base64 for a byte sequence, stack-safe at any size. @internal */
export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK));
  }
  return btoa(binary);
}

/** The bytes of an attachment's content, viewed without copying. @internal */
export function convertContentToBytes(content: Uint8Array | ArrayBuffer): Uint8Array {
  return content instanceof Uint8Array ? content : new Uint8Array(content);
}
