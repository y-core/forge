import { describe, expect, it } from "bun:test";

import { err, ok } from "../../result/result";
import { generateUuidv7 } from "../../storage/db/uuid";
import { AuthStoreError } from "../errors";
import { normalizeEmail } from "../stores/email";
import type { AdminUserOutcome, AdminUserStore, AuthUser, AuthUserPage } from "../types";
import { createAdminUserService, isLastAdminRefusal } from "./service";
import type { AdminUserService } from "./types";

const AT = 1_700_000_000_000;

const actor = generateUuidv7();

function userRow(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: generateUuidv7(),
    email: "person@example.com",
    emailKey: "person@example.com",
    emailVerifiedAt: 1_600_000_000_000,
    webauthnId: null,
    isAdmin: false,
    deactivatedAt: null,
    createdAt: 1,
    updatedAt: 1,
    emailChangeRequestedAt: null,
    ...overrides,
  };
}

function createFakeAdminUsers(seed: readonly AuthUser[]) {
  const rows = [...seed];
  const resets: { id: string; at: number }[] = [];
  const unlocks: { id: string; at: number }[] = [];
  const ended: { id: string; sessionId: string | undefined }[] = [];
  const actors: string[] = [];

  const activeAdmins = () => rows.filter((row) => row.isAdmin && row.deactivatedAt === null).length;
  const indexOf = (id: string) => rows.findIndex((row) => row.id === id);

  function write(id: string, change: (row: AuthUser) => AuthUser): AdminUserOutcome {
    const index = indexOf(id);
    const row = rows[index];
    if (index < 0 || !row) return "not-found";
    rows[index] = change(row);
    return "changed";
  }

  const store: AdminUserStore = {
    findById: (id) => Promise.resolve(ok(rows.find((row) => row.id === id) ?? null)),
    listLocks: () => Promise.resolve(ok([])),
    findByIds: (ids) => Promise.resolve(ok(new Map(ids.map((id) => [id, rows.find((row) => row.id === id) ?? null])))),
    list: (page: AuthUserPage = {}) => Promise.resolve(ok(rows.slice(0, page.limit ?? rows.length))),
    search: (query) => Promise.resolve(ok(rows.filter((row) => row.emailKey.includes(normalizeEmail(query))))),
    countAdmins: () => Promise.resolve(ok(activeAdmins())),
    claimFirstAdmin: (id, at) => {
      const index = indexOf(id);
      const row = rows[index];
      if (index < 0 || !row) return Promise.resolve(ok("not-found" as const));
      if (activeAdmins() > 0) return Promise.resolve(ok("admin-exists" as const));
      rows[index] = { ...row, isAdmin: true, updatedAt: at };
      return Promise.resolve(ok("changed" as const));
    },
    setAdmin: ({ id, isAdmin, at, adminId }) => {
      actors.push(adminId);
      return Promise.resolve(ok(write(id, (row) => ({ ...row, isAdmin, updatedAt: at }))));
    },
    setDeactivated: ({ id, deactivated, at, adminId }) => {
      actors.push(adminId);
      return Promise.resolve(ok(write(id, (row) => ({ ...row, deactivatedAt: deactivated ? at : null, updatedAt: at }))));
    },
    remove: ({ id, adminId }) => {
      actors.push(adminId);
      const index = indexOf(id);
      const row = rows[index];
      if (index < 0 || !row) return Promise.resolve(ok("not-found" as const));
      rows.splice(index, 1);
      return Promise.resolve(ok("changed" as const));
    },
    revokeSessions: ({ id, sessionId, adminId }) => {
      actors.push(adminId);
      if (indexOf(id) < 0) return Promise.resolve(ok("not-found" as const));
      ended.push({ id, sessionId });
      return Promise.resolve(ok("changed" as const));
    },
    resetFactors: ({ id, at, adminId }) => {
      actors.push(adminId);
      if (indexOf(id) < 0) return Promise.resolve(ok("not-found" as const));
      resets.push({ id, at });
      return Promise.resolve(ok("changed" as const));
    },
    clearLocks: ({ id, at, adminId }) => {
      actors.push(adminId);
      if (indexOf(id) < 0) return Promise.resolve(ok("not-found" as const));
      unlocks.push({ id, at });
      return Promise.resolve(ok("changed" as const));
    },
  };
  return { store, rows, resets, unlocks, ended, actors };
}

function service(seed: readonly AuthUser[]) {
  const users = createFakeAdminUsers(seed);
  return { users, admin: createAdminUserService({ users: users.store }) };
}

describe("createAdminUserService — reads", () => {
  it("lists, views and searches through the store the sign-in path is not given", async () => {
    const alice = userRow({ email: "Alice@Example.com", emailKey: "alice@example.com", isAdmin: true });
    const bob = userRow({ email: "bob@example.com", emailKey: "bob@example.com" });
    const built = service([alice, bob]);

    expect((await built.admin.list()).ok).toBe(true);
    expect(await built.admin.view(alice.id)).toEqual({ ok: true, data: alice });
    const unknown = generateUuidv7();
    expect(await built.admin.viewMany([bob.id, unknown])).toEqual({
      ok: true,
      data: new Map([
        [bob.id, bob],
        [unknown, null],
      ]),
    });
    const found = await built.admin.search("ALICE@example.com");
    expect(found.ok && found.data.map((row) => row.emailKey)).toEqual(["alice@example.com"]);
  });

  it("reports a user it does not hold as ok(null), never as an error", async () => {
    expect(await service([]).admin.view(generateUuidv7())).toEqual({ ok: true, data: null });
  });

  it("passes a store outage through as the AuthStoreError it was", async () => {
    const built = service([]);
    built.users.store.list = () => Promise.resolve(err(new AuthStoreError("unavailable", "adminUsers.list")));
    const listed = await built.admin.list();
    expect(listed.ok).toBe(false);
    expect(listed.ok === false && listed.error).toBeInstanceOf(AuthStoreError);
  });
});

describe("createAdminUserService — named writes", () => {
  it("ends one session or all of them, whichever the write names", async () => {
    const alice = userRow();
    const { users, admin } = service([alice]);
    await admin.revokeSessions({ id: alice.id, sessionId: "s1", at: AT, adminId: actor });
    await admin.revokeSessions({ id: alice.id, at: AT, adminId: actor });
    expect([users.ended, users.actors]).toEqual([
      [
        { id: alice.id, sessionId: "s1" },
        { id: alice.id, sessionId: undefined },
      ],
      [actor, actor],
    ]);
  });

  it("elevates and demotes without a caller ever passing a boolean", async () => {
    const alice = userRow({ isAdmin: true });
    const bob = userRow({ emailKey: "bob@example.com" });
    const built = service([alice, bob]);

    expect(await built.admin.elevate({ id: bob.id, at: AT, adminId: actor })).toEqual({ ok: true, data: "changed" });
    expect(built.users.rows[1]?.isAdmin).toBe(true);
    expect(await built.admin.demote({ id: bob.id, at: AT, adminId: actor })).toEqual({ ok: true, data: "changed" });
    expect(built.users.rows[1]?.isAdmin).toBe(false);
  });

  it("hands every write the acting administrator's id, which its guard and its event read", async () => {
    const bob = userRow({ emailKey: "bob@example.com" });
    const built = service([userRow({ isAdmin: true }), bob]);
    await built.admin.elevate({ id: bob.id, at: AT, adminId: actor });
    await built.admin.demote({ id: bob.id, at: AT, adminId: actor });
    await built.admin.deactivate({ id: bob.id, at: AT, adminId: actor });
    await built.admin.reactivate({ id: bob.id, at: AT, adminId: actor });
    await built.admin.resetFactors({ id: bob.id, at: AT, adminId: actor });
    await built.admin.clearLocks({ id: bob.id, at: AT, adminId: actor });
    await built.admin.remove({ id: bob.id, adminId: actor });
    expect(built.users.actors).toEqual([actor, actor, actor, actor, actor, actor, actor]);
  });

  it("deactivates and reactivates, stamping and clearing the column", async () => {
    const alice = userRow({ isAdmin: true });
    const bob = userRow({ emailKey: "bob@example.com" });
    const built = service([alice, bob]);

    expect(await built.admin.deactivate({ id: bob.id, at: AT, adminId: actor })).toEqual({ ok: true, data: "changed" });
    expect(built.users.rows[1]?.deactivatedAt).toBe(AT);
    expect(await built.admin.reactivate({ id: bob.id, at: AT, adminId: actor })).toEqual({ ok: true, data: "changed" });
    expect(built.users.rows[1]?.deactivatedAt).toBeNull();
  });

  it("reports a missing id from every write, rather than claiming a change", async () => {
    const built = service([]);
    const absent = generateUuidv7();
    const outcomes = [
      await built.admin.elevate({ id: absent, at: AT, adminId: actor }),
      await built.admin.demote({ id: absent, at: AT, adminId: actor }),
      await built.admin.deactivate({ id: absent, at: AT, adminId: actor }),
      await built.admin.reactivate({ id: absent, at: AT, adminId: actor }),
      await built.admin.remove({ id: absent, adminId: actor }),
    ];
    expect(outcomes.map((outcome) => outcome.ok && outcome.data)).toEqual(["not-found", "not-found", "not-found", "not-found", "not-found"]);
  });
});

describe("createAdminUserService — resetFactors", () => {
  it("hands the reset to the store for the named user at the given instant, and leaves the account in place", async () => {
    const alice = userRow({ isAdmin: true });
    const bob = userRow({ emailKey: "bob@example.com" });
    const built = service([alice, bob]);
    expect(await built.admin.resetFactors({ id: bob.id, at: AT, adminId: actor })).toEqual({ ok: true, data: "changed" });
    expect({ resets: built.users.resets, rows: built.users.rows }).toEqual({ resets: [{ id: bob.id, at: AT }], rows: [alice, bob] });
  });

  it("reports an id it does not hold as `not-found`", async () => {
    expect(await service([]).admin.resetFactors({ id: generateUuidv7(), at: AT, adminId: actor })).toEqual({ ok: true, data: "not-found" });
  });

  it("passes a store outage through as the AuthStoreError it was", async () => {
    const built = service([]);
    built.users.store.resetFactors = () => Promise.resolve(err(new AuthStoreError("unavailable", "adminUsers.resetFactors")));
    const outcome = await built.admin.resetFactors({ id: generateUuidv7(), at: AT, adminId: actor });
    expect(outcome.ok === false && outcome.error).toBeInstanceOf(AuthStoreError);
  });
});

describe("createAdminUserService — clearLocks", () => {
  it("hands the lock clearing to the store for the named user, instant and acting administrator, removing nothing", async () => {
    const bob = userRow({ emailKey: "bob@example.com" });
    const built = service([bob]);
    expect(await built.admin.clearLocks({ id: bob.id, at: AT, adminId: actor })).toEqual({ ok: true, data: "changed" });
    expect({ unlocks: built.users.unlocks, actors: built.users.actors, resets: built.users.resets, rows: built.users.rows }).toEqual({
      unlocks: [{ id: bob.id, at: AT }],
      actors: [actor],
      resets: [],
      rows: [bob],
    });
  });

  it("reports an id it does not hold as `not-found`", async () => {
    expect(await service([]).admin.clearLocks({ id: generateUuidv7(), at: AT, adminId: actor })).toEqual({ ok: true, data: "not-found" });
  });
});

describe("createAdminUserService — forwarding", () => {
  it("hands each write to the one store method that guards it, with every argument, and answers that method's outcome unchanged", async () => {
    const calls: unknown[][] = [];
    const outcomes: Record<string, AdminUserOutcome> = {
      setAdmin: "last-admin-demote",
      setDeactivated: "last-admin-deactivate",
      remove: "last-admin-delete",
    };
    const recorded =
      (method: string) =>
      (...args: unknown[]) => {
        calls.push([method, ...args]);
        return Promise.resolve(ok(outcomes[method] ?? "changed"));
      };
    const store = {
      ...createFakeAdminUsers([]).store,
      setAdmin: recorded("setAdmin"),
      setDeactivated: recorded("setDeactivated"),
      remove: recorded("remove"),
    } as AdminUserStore;
    const admin = createAdminUserService({ users: store });
    const id = generateUuidv7();
    const answers = [
      await admin.elevate({ id, at: AT, adminId: actor }),
      await admin.demote({ id, at: AT, adminId: actor }),
      await admin.deactivate({ id, at: AT, adminId: actor }),
      await admin.reactivate({ id, at: AT, adminId: actor }),
      await admin.remove({ id, adminId: actor }),
    ].map((outcome) => outcome.ok && outcome.data);
    expect({ calls, answers }).toEqual({
      calls: [
        ["setAdmin", { id, isAdmin: true, at: AT, adminId: actor }],
        ["setAdmin", { id, isAdmin: false, at: AT, adminId: actor }],
        ["setDeactivated", { id, deactivated: true, at: AT, adminId: actor }],
        ["setDeactivated", { id, deactivated: false, at: AT, adminId: actor }],
        ["remove", { id, adminId: actor }],
      ],
      answers: ["last-admin-demote", "last-admin-demote", "last-admin-deactivate", "last-admin-deactivate", "last-admin-delete"],
    });
  });
});

describe("isLastAdminRefusal", () => {
  it("names the three guard refusals and nothing else, so a view need not repeat the list", () => {
    const rows: readonly [AdminUserOutcome, boolean][] = [
      ["last-admin-demote", true],
      ["last-admin-deactivate", true],
      ["last-admin-delete", true],
      ["not-found", false],
      ["referenced", false],
      ["changed", false],
    ];
    for (const [outcome, expected] of rows) expect(`${outcome}: ${isLastAdminRefusal(outcome)}`).toBe(`${outcome}: ${expected}`);
  });
});

describe("AdminUserService writes", () => {
  it("each take one named object, so a call swapping the account and the acting administrator does not type-check", () => {
    type Arity = [
      Parameters<AdminUserService["elevate"]>["length"],
      Parameters<AdminUserService["demote"]>["length"],
      Parameters<AdminUserService["deactivate"]>["length"],
      Parameters<AdminUserService["reactivate"]>["length"],
      Parameters<AdminUserService["resetFactors"]>["length"],
      Parameters<AdminUserService["clearLocks"]>["length"],
    ];
    const arity: Arity = [1, 1, 1, 1, 1, 1];
    expect(arity).toEqual([1, 1, 1, 1, 1, 1]);
  });
});
