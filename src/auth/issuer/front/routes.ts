import { get, post, route } from "@remix-run/fetch-router/routes";

/** Builds the auth host's browser-facing routes under `basePath`: `/authorize`, and the sign-out page and its submission. @public */
export function defineAuthIssuerRoutes<base extends string>(basePath: base) {
  return route(basePath, { authorize: get("/authorize"), signout: { show: get("/signout"), submit: post("/signout") } });
}
