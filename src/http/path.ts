/** Joins a base path with zero or more segments into a URL path, trimming the slashes at each part's ends so one `/` joins them. @public */
export function joinPath(base: string, ...segments: string[]): string {
  const parts = [base, ...segments].map((s) => s.replace(/^\/+|\/+$/g, "")).filter((s) => s.length > 0);
  const joined = parts.join("/");
  return base.startsWith("/") ? `/${joined}` : joined;
}
