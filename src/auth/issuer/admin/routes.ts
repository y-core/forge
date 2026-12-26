import { get, post, route } from "@remix-run/fetch-router/routes";

/** Builds the auth host's admin routes under `basePath`: the overview at the base itself, the sessions and activity of the whole deployment, the registered apps, and the access each user holds to them. @public */
export function defineAuthIssuerAdminRoutes<base extends string>(basePath: base) {
  return route(basePath, {
    overview: get("/"),
    sessions: get("/sessions"),
    activity: get("/activity"),
    clients: {
      list: get("/clients"),
      new: get("/clients/new"),
      create: post("/clients"),
      show: get("/clients/:id"),
      uris: post("/clients/:id/uris"),
      rotate: post("/clients/:id/secret"),
      retire: post("/clients/:id/secret/retire"),
      status: post("/clients/:id/status"),
      access: post("/clients/:id/access"),
      roles: post("/clients/:id/roles"),
      members: get("/clients/:id/members"),
      addMember: post("/clients/:id/members"),
      cancelInvitation: post("/clients/:id/invitations/cancel"),
    },
    grants: { show: get("/users/:id/grants"), put: post("/users/:id/grants"), revoke: post("/users/:id/grants/revoke") },
  });
}
