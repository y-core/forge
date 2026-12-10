import { get, post, route } from "@remix-run/fetch-router/routes";

/** Builds the auth host's admin routes for registered apps and for the access each user holds to them, under `basePath`. @public */
export function defineAuthIssuerAdminRoutes<base extends string>(basePath: base) {
  return route(basePath, {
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
      members: get("/clients/:id/members"),
      addMember: post("/clients/:id/members"),
    },
    grants: { show: get("/users/:id/grants"), put: post("/users/:id/grants"), revoke: post("/users/:id/grants/revoke") },
  });
}
