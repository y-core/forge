import type {
  AdminUserOutcome,
  AdminUserPage,
  AdminUserRemoval,
  AdminUserStore,
  AdminUserWrite,
  AuthFactorKind,
  AuthSessionRotation,
  AuthStoreResult,
  AuthUser,
  AuthUserPage,
} from "../types";

/** The store `createAdminUserService` manages accounts through. @internal */
export interface AdminUserServiceOptions {
  users: AdminUserStore;
}

/** The administrative surface, one method per operation. @public */
export interface AdminUserService {
  /** In time order, newest first, narrowed to `page.filter` where one is given. */
  list(page?: AdminUserPage): Promise<AuthStoreResult<readonly AuthUser[]>>;
  /** In `emailKey` order; `page.after` is the last `emailKey` shown, not a user id as it is for `list`. */
  search(query: string, page?: AuthUserPage): Promise<AuthStoreResult<readonly AuthUser[]>>;
  view(id: string): Promise<AuthStoreResult<AuthUser | null>>;
  /** Each id mapped to its account, or to `null` where it names none, in one query. */
  viewMany(ids: readonly string[]): Promise<AuthStoreResult<ReadonlyMap<string, AuthUser | null>>>;
  /** The factor kinds locked on the account, which `clearLocks` lifts. */
  listLocks(id: string): Promise<AuthStoreResult<readonly AuthFactorKind[]>>;
  /** Admins who could still sign in — what the last-admin controls and the first-admin claim read. */
  countAdmins(): Promise<AuthStoreResult<number>>;
  /** Takes the role while the deployment has none; `admin-exists` is the claim arriving second. */
  claimFirst(id: string, at: number, rotation?: AuthSessionRotation): Promise<AuthStoreResult<AdminUserOutcome>>;
  elevate(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  demote(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  deactivate(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  reactivate(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Ends one browser session, or every one where no `sessionId` is given; `self` refuses the administrator's own account. */
  revokeSessions(write: AdminUserWrite & { readonly sessionId?: string }): Promise<AuthStoreResult<AdminUserOutcome>>;
  remove(write: AdminUserRemoval): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Clears every second factor and recovery code, ends every session and revokes every bearer token — the last resort, leaving email alone to re-enroll with. */
  resetFactors(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
  /** Lifts an authenticator-app or emailed-code lock and keeps every factor — the step short of the reset. */
  clearLocks(write: AdminUserWrite): Promise<AuthStoreResult<AdminUserOutcome>>;
}
