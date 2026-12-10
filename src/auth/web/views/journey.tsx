/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { isSerializedHttpsOrigin } from "../../../security/url";
import { Card } from "../../../ui/core/card";
import { Link } from "../../../ui/core/link";
import type { AuthJourneyProps, AuthReturnToAppProps } from "./types";

/** The line naming the registered app a sign-in journey continues to, or nothing when none was resolved. @internal */
export const AuthJourneyApp: FC<AuthJourneyProps> = ({ appName }) =>
  appName === undefined ? null : (
    <Card.Description data-ref='journey-app'>
      Continue to{" "}
      <span data-ref='journey-app-name' class='font-semibold text-foreground'>
        {appName}
      </span>
    </Card.Description>
  );

/** The link back to a registered app, or nothing when none was resolved or its `href` is not an https origin. @public */
export const AuthReturnToApp: FC<AuthReturnToAppProps> = ({ returnTo }) =>
  returnTo === null || !isSerializedHttpsOrigin(returnTo.href) ? null : (
    <Link href={returnTo.href} data-ref='auth-return-to-app'>
      Return to {returnTo.name}
    </Link>
  );
