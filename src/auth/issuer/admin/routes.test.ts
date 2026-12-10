import { describe, expect, it } from "bun:test";

import { defineAuthIssuerAdminRoutes } from "./routes";

describe("defineAuthIssuerAdminRoutes", () => {
  it("places the app pages and the access pages under the base path", () => {
    const { clients, grants } = defineAuthIssuerAdminRoutes("/admin");
    const id = "c1";
    expect([
      [clients.list.method, clients.list.href()],
      [clients.new.method, clients.new.href()],
      [clients.create.method, clients.create.href()],
      [clients.show.method, clients.show.href({ id })],
      [clients.uris.method, clients.uris.href({ id })],
      [clients.rotate.method, clients.rotate.href({ id })],
      [clients.retire.method, clients.retire.href({ id })],
      [clients.status.method, clients.status.href({ id })],
      [clients.access.method, clients.access.href({ id })],
      [clients.members.method, clients.members.href({ id })],
      [clients.addMember.method, clients.addMember.href({ id })],
      [grants.show.method, grants.show.href({ id: "u1" })],
      [grants.put.method, grants.put.href({ id: "u1" })],
      [grants.revoke.method, grants.revoke.href({ id: "u1" })],
    ]).toEqual([
      ["GET", "/admin/clients"],
      ["GET", "/admin/clients/new"],
      ["POST", "/admin/clients"],
      ["GET", "/admin/clients/c1"],
      ["POST", "/admin/clients/c1/uris"],
      ["POST", "/admin/clients/c1/secret"],
      ["POST", "/admin/clients/c1/secret/retire"],
      ["POST", "/admin/clients/c1/status"],
      ["POST", "/admin/clients/c1/access"],
      ["GET", "/admin/clients/c1/members"],
      ["POST", "/admin/clients/c1/members"],
      ["GET", "/admin/users/u1/grants"],
      ["POST", "/admin/users/u1/grants"],
      ["POST", "/admin/users/u1/grants/revoke"],
    ]);
  });

  it("mounts at the host's root with no doubled slash", () => {
    expect(defineAuthIssuerAdminRoutes("/").clients.list.href()).toBe("/clients");
  });
});
