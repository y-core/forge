const SEGMENT_BOUNDARY = /[^\p{L}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u;

/** Lowercases and drops `_` and `-`, so `userEmail`, `user_email` and `USER-EMAIL` match one stem. @internal */
export function normalizeLogKey(key: string): string {
  return key.toLowerCase().replaceAll("_", "").replaceAll("-", "");
}

// An acronym run before a lowercase letter reads two ways: `XMLHttp` is `XML` + `Http`, but `SSNs`
// and `IPv4` are `SSN` + `s` and `IP` + `v`, so the whole run is a candidate segment too.
const ACRONYM_BEFORE_LOWER = /(?<!\p{Lu})\p{Lu}{2,}(?=\p{Ll})/gu;

/** The key's candidate segments, lowercased: the split at every boundary, then each acronym run read whole. @internal */
export function logKeySegments(key: string): string[] {
  const segments = new Set(
    key
      .split(SEGMENT_BOUNDARY)
      .filter((segment) => segment !== "")
      .map((segment) => segment.toLowerCase()),
  );
  for (const [run] of key.matchAll(ACRONYM_BEFORE_LOWER)) segments.add(run.toLowerCase());
  return [...segments];
}
