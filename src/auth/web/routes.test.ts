import { describe, expect, it } from "bun:test";

import { Route } from "@remix-run/fetch-router/routes";
import type { RouteMap } from "@remix-run/fetch-router/routes";

import { createApp } from "../../app/app";
import { listRoutePaths } from "../../router/filter";
import { AUTH_ROUTE_GROUPS, defineAccountRoutes, defineAdminRoutes, defineAuthRoutes } from "./routes";
import type { AuthGuardName, AuthRouteGroup } from "./types";

function nestedGroups(routeMap: RouteMap, prefix: readonly string[]): string[][] {
  const found: string[][] = [[...prefix]];
  for (const [name, value] of Object.entries(routeMap)) {
    if (value instanceof Route) continue;
    found.push(...nestedGroups(value, [...prefix, name]));
  }
  return found;
}

function builtGroups(): string[][] {
  return [
    ...nestedGroups(defineAuthRoutes("/auth"), ["auth"]),
    ...nestedGroups(defineAccountRoutes("/account"), ["account"]),
    ...nestedGroups(defineAdminRoutes("/admin"), ["admin"]),
  ];
}

function groupAt(path: readonly string[]): AuthRouteGroup | undefined {
  return AUTH_ROUTE_GROUPS.find((group) => group.path.join(".") === path.join("."));
}

function sameStack(a: AuthRouteGroup, b: AuthRouteGroup): boolean {
  return a.guards.join(",") === b.guards.join(",") && (a.clearsStepUp === true) === (b.clearsStepUp === true);
}

describe("AUTH_ROUTE_GROUPS", () => {
  it("names every group the three builders produce, and no group they do not", () => {
    const built = builtGroups()
      .map((path) => path.join("."))
      .sort();
    const declared = AUTH_ROUTE_GROUPS.map((group) => group.path.join(".")).sort();
    expect(declared).toEqual(built);
  });

  it("runs `resolve-auth` alone on `auth`, so the sign-in page can see a visitor who is already signed in", () => {
    expect(groupAt(["auth"])?.guards).toEqual(["resolve-auth"]);
  });

  it("nests a group only where its middleware stack, its step-up exemption or its response medium differs from its parent's", () => {
    for (const group of AUTH_ROUTE_GROUPS) {
      if (group.path.length < 2) continue;
      const parent = groupAt(group.path.slice(0, -1));
      expect(parent).toBeDefined();
      const differs = !sameStack(group, parent as AuthRouteGroup) || group.medium !== (parent as AuthRouteGroup).medium;
      expect({ group: group.path.join("."), differs }).toEqual({ group: group.path.join("."), differs: true });
    }
  });

  it("declares no group at `auth.passkey`, because no ceremony signs anybody in", () => {
    expect(groupAt(["auth", "passkey"])).toBeUndefined();
  });

  it("leaves `admin.elevate` un-admin-gated, because it creates the first admin, and holds it to an administrator approval instead", () => {
    const holds = (path: readonly string[], guard: AuthGuardName) => groupAt(path)?.guards.includes(guard) ?? null;
    expect({
      usersAdmin: holds(["admin", "users"], "require-admin"),
      elevateAdmin: holds(["admin", "elevate"], "require-admin"),
      elevateApproval: holds(["admin", "elevate"], "require-approval"),
    }).toEqual({ usersAdmin: true, elevateAdmin: false, elevateApproval: true });
  });

  it("holds `account.emailChangeConfirm` to no guard of its parent's, because holding the mailed link is what authorizes the change", () => {
    expect(groupAt(["account", "emailChangeConfirm"])).toEqual({ path: ["account", "emailChangeConfirm"], guards: [], medium: "html" });
  });

  it("admits `auth.enroll` only on an owed enrollment, so the group that makes the factor is not reachable without owing one", () => {
    const gates = (path: readonly string[]) => {
      const guards = groupAt(path)?.guards ?? [];
      return { pending: guards.includes("require-pending-enrollment"), settled: guards.includes("require-enrollment") };
    };
    expect([gates(["auth", "enroll"]), gates(["auth", "enroll", "ceremony"]), gates(["account"])]).toEqual([
      { pending: true, settled: false },
      { pending: true, settled: false },
      { pending: false, settled: true },
    ]);
  });

  it("exempts `auth.verify` and its ceremony from the step-up refusal, and exempts nothing else", () => {
    const exempt = AUTH_ROUTE_GROUPS.filter((group) => group.clearsStepUp === true).map((group) => group.path.join("."));

    expect(exempt).toEqual(["auth.verify", "auth.verify.ceremony"]);
  });

  it("defines the verify page and the passkey verify finish, the routes the exemption exists for", () => {
    const paths = listRoutePaths(defineAuthRoutes("/auth"));

    expect(paths).toContain("/auth/verify");
    expect(paths).toContain("/auth/verify/passkey/finish");
  });

  it("orders `require-auth` before every guard that reads the identity it establishes", () => {
    for (const group of AUTH_ROUTE_GROUPS) {
      const dependents = group.guards.filter((guard) => guard !== "require-auth" && guard !== "resolve-auth");
      if (dependents.length === 0) continue;
      expect({ group: group.path.join("."), first: group.guards[0] }).toEqual({ group: group.path.join("."), first: "require-auth" });
    }
  });
});

describe("defineAuthRoutes", () => {
  it("produces every unauthenticated, verification and enrollment path", () => {
    expect(listRoutePaths(defineAuthRoutes("/auth")).sort()).toEqual(
      [
        "/auth/signin",
        "/auth/signin",
        "/auth/signup",
        "/auth/signup",
        "/auth/verify",
        "/auth/verify",
        "/auth/verify/resend",
        "/auth/verify/passkey/begin",
        "/auth/verify/passkey/finish",
        "/auth/signout",
        "/auth/signout",
        "/auth/signout/site-data",
        "/auth/unlock",
        "/auth/unlock",
        "/auth/enroll/passkey",
        "/auth/enroll/totp",
        "/auth/enroll/totp",
        "/auth/enroll/totp/begin",
        "/auth/enroll/passkey/register/begin",
        "/auth/enroll/passkey/register/finish",
      ].sort(),
    );
  });

  it("moves every path with the mount point", () => {
    expect(listRoutePaths(defineAuthRoutes("/login")).every((path) => path.startsWith("/login/"))).toBe(true);
  });
});

describe("defineAccountRoutes", () => {
  it("produces every self-service path", () => {
    expect(listRoutePaths(defineAccountRoutes("/account")).sort()).toEqual(
      [
        "/account",
        "/account/passkeys",
        "/account/passkeys/new",
        "/account/passkeys/register/begin",
        "/account/passkeys/register/finish",
        "/account/passkeys/:id",
        "/account/passkeys/:id/edit",
        "/account/passkeys/:id",
        "/account/passkeys/:id/remove",
        "/account/totp",
        "/account/totp",
        "/account/totp/remove",
        "/account/totp/replace",
        "/account/totp/replace",
        "/account/totp/begin",
        "/account/totp/replace/begin",
        "/account/email-change",
        "/account/email-change",
        "/account/email-change/confirm",
        "/account/email-change/confirm",
        "/account/factors",
        "/account/recovery-codes",
        "/account/recovery-codes",
        "/account/recovery-codes/confirm",
        "/account/sessions",
        "/account/sessions/revoke",
        "/account/sessions/revoke-others",
        "/account/activity",
      ].sort(),
    );
  });
  it("reads an email-change link with a GET and answers it with a POST, at one path", () => {
    const { show, submit } = defineAccountRoutes("/account").emailChangeConfirm;
    expect([
      { method: show.method, pattern: show.pattern.source },
      { method: submit.method, pattern: submit.pattern.source },
    ]).toEqual([
      { method: "GET", pattern: "/account/email-change/confirm" },
      { method: "POST", pattern: "/account/email-change/confirm" },
    ]);
  });
});

describe("defineAdminRoutes", () => {
  it("produces every user-management and elevation path", () => {
    expect(listRoutePaths(defineAdminRoutes("/admin")).sort()).toEqual(
      [
        "/admin/users",
        "/admin/users/:id",
        "/admin/users/:id/edit",
        "/admin/users/:id/factors",
        "/admin/users/:id/factors/reset",
        "/admin/users/:id/factors/unlock",
        "/admin/users/:id",
        "/admin/users/:id/remove",
        "/admin/elevate",
        "/admin/elevate",
      ].sort(),
    );
  });

  it("posts the lock clearing to its own leaf beside the reset", () => {
    const { clearLocks } = defineAdminRoutes("/admin").users;
    expect({ method: clearLocks.method, pattern: clearLocks.pattern.source }).toEqual({
      method: "POST",
      pattern: "/admin/users/:id/factors/unlock",
    });
  });

  it("registers each group on its own, which is what a per-group middleware stack requires", async () => {
    const app = createApp();
    const routes = defineAdminRoutes("/admin");
    app.map(routes.users, {
      actions: {
        list: () => new Response("users"),
        show: () => new Response("user"),
        edit: () => new Response("edit"),
        factors: () => new Response("factors"),
        resetFactors: () => new Response("reset"),
        clearLocks: () => new Response("unlocked"),
        update: () => new Response("updated"),
        remove: () => new Response("removed"),
      },
    });
    app.map(routes.elevate, { actions: { show: () => new Response("elevate"), submit: () => new Response("elevated") } });

    expect(await (await app.request("/admin/users")).text()).toBe("users");
    expect(await (await app.request("/admin/elevate")).text()).toBe("elevate");
  });
});
