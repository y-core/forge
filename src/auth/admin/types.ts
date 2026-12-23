import type { AdminUserOutcome, AdminUserStore, AdminUserWrite, AuthSessionRotation, AuthStoreResult, AuthUser, AuthUserPage } from "../types";

/** The store `createAdminUserService` manages accounts through. @internal */
export interface AdminUserServiceOptions {
  users: AdminUserStore;
}

/** The administrative surface, one method per operation. @public */
export interface AdminUserService {
  list(page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthUser[]>>;
  /** In `emailKey` order; `page.after` is the last `emailKey` shown, not a user id as it is for `list`. */
  search(query: string, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthUser[]>>;
  view(id: string): Promise<AuthStoreResult<AuthUser | null>>;
  /** Admins who could still sign in — what the last-admin controls and the first-admin claim read. */
  countAdmins(): Promise<AuthStoreResult<number>>;
  /** Takes the role while the deployment has none; `admin-exists` is the claim arriving second. */
  claimFirst(id: string, at: number, rotation?: AuthSessionRotation): Promise<AuthStoreResult<AdminUserOutcome>>;
  elevate(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  demote(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  deactivate(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  reactivate(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  remove(write: Omit<AdminUserWrite, "at">): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Clears every second factor and recovery code, ends every session and revokes every bearer token — the last resort, leaving email alone to re-enroll with. */
  resetFactors(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Lifts an authenticator-app or emailed-code lock and keeps every factor — the step short of the reset. */
  clearLocks(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
}
