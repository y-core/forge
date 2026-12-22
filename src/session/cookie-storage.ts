import type { Session, SessionStorage } from "@remix-run/session";
// warden-allow code-rules-import-alias — this module exports its own `createCookieSessionStorage` wrapping the upstream one
import { createCookieSessionStorage as createUpstreamCookieSessionStorage } from "@remix-run/session/cookie-storage";

function stripDeleteId(session: Session): Session {
  return new Proxy(session, {
    get(target, prop) {
      if (prop === "deleteId") return undefined;
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Session storage holding all session data in the session cookie, logging nothing on `regenerateId(true)`. @public */
export function createCookieSessionStorage(): SessionStorage {
  const storage = createUpstreamCookieSessionStorage();
  // Upstream cookie storage has no record to delete, so on `regenerateId(true)` it can only `console.warn` the old session id.
  return { read: (cookie) => storage.read(cookie), save: (session) => storage.save(stripDeleteId(session)) };
}
