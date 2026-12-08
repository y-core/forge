import type { AdminUserOutcome } from "../types";
import type { AdminUserStore } from "../types";
import type { AuthSessionRotation } from "../types";
import type { AuthStoreResult } from "../types";
import type { AuthUser } from "../types";
import type { AuthUserPage } from "../types";

/** @public */
export interface AdminUserServiceOptions {
  users: AdminUserStore;
}

/** The administrative surface, named per operation so a caller cannot pass the wrong boolean. @public */
export interface AdminUserService {
  list(page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthUser[]>>;
  /** In `emailKey` order; `page.after` is the last `emailKey` shown, not a user id as it is for `list`. */
  search(query: string, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthUser[]>>;
  view(id: string): Promise<AuthStoreResult<AuthUser | null>>;
  /** Admins who could still sign in — what the last-admin controls and the first-admin claim read. */
  countAdmins(): Promise<AuthStoreResult<number>>;
  /** Takes the role while the deployment has none; `admin-exists` is the claim arriving second. */
  claimFirst(id: string, at: number, rotation?: AuthSessionRotation): Promise<AuthStoreResult<AdminUserOutcome>>;
  elevate(id: string, at: number, adminId: string): Promise<AuthStoreResult<AdminUserOutcome>>;
  demote(id: string, at: number, adminId: string): Promise<AuthStoreResult<AdminUserOutcome>>;
  deactivate(id: string, at: number, adminId: string): Promise<AuthStoreResult<AdminUserOutcome>>;
  reactivate(id: string, at: number, adminId: string): Promise<AuthStoreResult<AdminUserOutcome>>;
  remove(id: string): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Clears every second factor and recovery code, ends every session and revokes every bearer token — the last resort, leaving email alone to re-enroll with. */
  resetFactors(id: string, at: number, adminId: string): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Lifts an authenticator-app or emailed-code lock and keeps every factor — the step short of the reset. */
  clearLocks(id: string, at: number, adminId: string): Promise<AuthStoreResult<AdminUserOutcome>>;
}
