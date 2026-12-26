/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { renderShell } from "../../app/shell";
import type { AppContext } from "../../context/types";
import { Button } from "../../ui/core/button";
import { AuthViewFrame } from "../web/views/layout";
import type { AuthRelyingFailure } from "./types";

const FAILURE_COPY = {
  400: { heading: "Sign-in didn't finish", description: "It was interrupted or took too long. Start it again from here.", action: "Sign in again" },
  403: {
    heading: "You do not have access",
    description: "Your account cannot use this app. Ask an administrator for access, then try again.",
    action: "Try again",
  },
  503: {
    heading: "Sign-in is unavailable",
    description: "The sign-in service did not answer. Try again in a few minutes.",
    action: "Sign in again",
  },
} as const;

/** The page a callback that could not sign in answers, in the app's shell, its one action linking to `signinHref`. @internal */
export function renderAuthRelyingFailure<Bindings>(
  c: AppContext<Bindings>,
  status: AuthRelyingFailure["status"],
  signinHref: string,
): Promise<Response> {
  const copy = FAILURE_COPY[status];
  const slot = { mount: "auth", page: "signinFailure", meta: { title: copy.heading, robots: "noindex" as const } };
  const body = (
    <AuthViewFrame
      id='auth-signin-failure'
      heading={copy.heading}
      description={copy.description}
      action={
        <Button asChild class='w-full'>
          <a href={signinHref}>{copy.action}</a>
        </Button>
      }
    />
  );
  return renderShell(c, body, slot, { status, headers: { "cache-control": "no-store" } });
}
