import type { PasskeyMode } from "../types";

/** Everything a ceremony needs, read once off the scope root's contract attributes. @internal */
export interface PasskeyContract {
  mode: PasskeyMode;
  optionsPath: string;
  verifyPath: string;
  optionsToken: string;
  verifyToken: string;
  csrfHeader: string;
  redirect: string;
}

/** The `navigator.credentials` slice a ceremony calls. @internal */
export interface PasskeyCredentials {
  create(options: CredentialCreationOptions): Promise<Credential | null>;
  get(options: CredentialRequestOptions): Promise<Credential | null>;
}

/** The realm capabilities a ceremony needs, taken as an argument so the core is DOM-free. @internal */
export interface PasskeyRealm {
  /** Whether the realm exposes WebAuthn at all — checked before any network call is made. */
  supported: boolean;
  credentials: PasskeyCredentials | undefined;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  navigate: (path: string) => void;
  requestTimeoutMs: number;
}

/** What a verified ceremony's PRF evaluation handed the page. @public */
export interface PasskeyPrfResult {
  readonly mode: PasskeyMode;
  /** base64url — the key the step-up salts were given under. */
  readonly credentialId: string;
  /** Exactly 32 bytes, or `null` when the authenticator returned no real result. */
  readonly output: Uint8Array<ArrayBuffer> | null;
}

/** Receives a verified ceremony's PRF result in the page. @public */
export type PasskeyPrfHandler = (result: PasskeyPrfResult) => void | Promise<void>;

/** The elements and path a popup sign-in runs with, read once off the scope root. @internal */
export interface SigninPopupContract {
  trigger: HTMLAnchorElement;
  dialog: HTMLDialogElement;
  retry: HTMLElement | null;
  path: string;
}

/** The slice of an opened popup the controller reads before the auth host's COOP cuts it off. @internal */
export interface SigninPopupWindow {
  readonly closed: boolean;
  focus(): void;
}

/** The realm capabilities a popup sign-in needs, taken as an argument so the controller can run on a fake window. @internal */
export interface SigninPopupRealm {
  open(url: string): SigninPopupWindow | null;
  /** Listens for the callback page's signal, answering the function that stops listening. */
  subscribe(onSignedIn: () => void): () => void;
  navigate(url: string): void;
  reload(): void;
}
