import { get, post, route } from "@remix-run/fetch-router/routes";

/** Builds an app's central-mode routes under `basePath`: the sign-in, the sign-up, the callback the auth host returns to, the step-up and the sign-out. @public */
export function defineAuthRelyingRoutes<base extends string>(basePath: base) {
  return route(basePath, {
    signin: get("/signin"),
    signup: get("/signup"),
    callback: get("/callback"),
    stepUp: get("/step-up"),
    signout: post("/signout"),
  });
}
