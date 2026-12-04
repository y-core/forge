/** How many characters one token is counted as, here and wherever a response is held to a budget. @internal */
export const CHARS_PER_TOKEN = 4;

const MAX_TOKENS = 6000;

/** The no-argument map's budget: it is read whole and then held in every later turn, so it is kept small. @internal */
export const MAP_TOKENS = 3_200;

/** One document's sections as the map lists them: read whole, so capped above every other response. @internal */
export const OUTLINE_TOKENS = 7_500;

/** A response's size in tokens, counted as {@link truncate} counts it. @internal */
export function tokensOf(body: string): number {
  return Math.ceil(body.length / CHARS_PER_TOKEN);
}

/** Caps one response at `maxTokens`, naming the narrower path rather than only that it was cut. @public */
export function truncate(
  body: string,
  path: string,
  advice = `Use knowledge_map with path ${path} and knowledge_read the one section you need.`,
  maxTokens = MAX_TOKENS,
): string {
  const maxChars = maxTokens * CHARS_PER_TOKEN;
  if (body.length <= maxChars) return body;
  return `${body.slice(0, maxChars)}\n\n--- TRUNCATED ---\nResponse was ~${tokensOf(body).toLocaleString()} tokens (limit: ${maxTokens.toLocaleString()}). ${advice}`;
}
