/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { isSerializedHttpsOrigin } from "../../../security/url";
import { Button } from "../../../ui/core/button";
import { AUTH_COPY } from "../content";
import type { AuthContinueProps, AuthJourneyProps, AuthReturnLink, AuthTopBarLink } from "./types";

/** The registered app's name inside a sentence or heading, marked as the app's name. @internal */
export const AuthJourneyAppName: FC<{ readonly appName: string }> = ({ appName }) => <span data-ref='journey-app-name'>{appName}</span>;

/** "Continue to {app}" above an `AuthLayout` column, centered under no card, or nothing when no registered app was resolved. @internal */
export const AuthJourneyLine: FC<AuthJourneyProps> = ({ appName }) =>
  appName === undefined ? null : (
    <p data-ref='journey-app' class='text-center text-sm text-muted-foreground'>
      {AUTH_COPY.journey.continueTo}{" "}
      <span data-ref='journey-app-name' class='font-semibold text-foreground'>
        {appName}
      </span>
    </p>
  );

/** The top bar's "Back to {app}" link, or none where no app was resolved or its `href` is not an https origin. @internal */
export function authBackToApp(returnTo: AuthReturnLink | null): AuthTopBarLink | undefined {
  if (returnTo === null || !isSerializedHttpsOrigin(returnTo.href)) return undefined;
  return { href: returnTo.href, label: AUTH_COPY.topBar.backToApp(returnTo.name), kind: "app" };
}

/** The primary button that sends the visitor on to `onward`, naming its app where one is known. @internal */
export const AuthContinue: FC<AuthContinueProps> = ({ onward, class: cls }) => (
  <Button asChild class={cls}>
    <a href={onward.href} data-ref='auth-continue'>
      {AUTH_COPY.journey.continue(onward.appName)}
    </a>
  </Button>
);
