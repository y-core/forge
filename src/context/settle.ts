/** Resolves to `pending`'s value, or to `undefined` once `timeoutMs` passes first; a rejection of `pending` passes through. @internal */
export function settleWithin<T>(pending: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  return Promise.race([pending, expired]).finally(() => clearTimeout(timer));
}
