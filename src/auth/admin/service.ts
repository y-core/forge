import type { AdminUserOutcome } from "../types";
import type { AdminUserService, AdminUserServiceOptions } from "./types";

const LAST_ADMIN_REFUSALS: readonly AdminUserOutcome[] = ["last-admin-deactivate", "last-admin-delete", "last-admin-demote"];

/** Whether an outcome is the last-admin guard refusing, whichever write asked. @public */
export function isLastAdminRefusal(outcome: AdminUserOutcome): boolean {
  return LAST_ADMIN_REFUSALS.includes(outcome);
}

/** Builds the administrative service over the store a sign-in path is not given. @internal */
export function createAdminUserService(options: AdminUserServiceOptions): AdminUserService {
  return {
    list: (page) => options.users.list(page),
    search: (query, page) => options.users.search(query, page),
    view: (id) => options.users.findById(id),
    viewMany: (ids) => options.users.findByIds(ids),
    listLocks: (id) => options.users.listLocks(id),
    countAdmins: () => options.users.countAdmins(),
    claimFirst: (id, at, rotation) => options.users.claimFirstAdmin(id, at, rotation),
    elevate: (write) => options.users.setAdmin({ ...write, isAdmin: true }),
    demote: (write) => options.users.setAdmin({ ...write, isAdmin: false }),
    deactivate: (write) => options.users.setDeactivated({ ...write, deactivated: true }),
    reactivate: (write) => options.users.setDeactivated({ ...write, deactivated: false }),
    revokeSessions: (write) => options.users.revokeSessions(write),
    remove: (write) => options.users.remove(write),
    resetFactors: (write) => options.users.resetFactors(write),
    clearLocks: (write) => options.users.clearLocks(write),
  };
}
