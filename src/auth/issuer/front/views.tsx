/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { RequestContext } from "../../../context/types";
import type { FC } from "../../../render/jsx/types";
import { Card } from "../../../ui/core/card";
import { Link } from "../../../ui/core/link";
import { renderAuthDocument } from "../../web/render";
import { AuthReturnToApp } from "../../web/views/journey";
import type { AuthIssuerDeniedViewProps, AuthIssuerRefusal, AuthIssuerRefusedViewProps, AuthIssuerViews } from "./types";

// The visitor arrived from an app they trust, so the copy names the request, never the address
// the app asked for: echoing an unregistered URL would lend it the auth host's credibility.
const REFUSALS: Readonly<Record<AuthIssuerRefusal, { readonly title: string; readonly detail: string }>> = {
  malformed: { title: "This sign-in link is not valid", detail: "The app that sent you here built the request wrongly. Go back and try again." },
  "unknown-client": {
    title: "This app cannot sign you in here",
    detail: "The app that sent you here is not registered with this sign-in service.",
  },
  "unregistered-redirect": {
    title: "This sign-in link is not valid",
    detail: "The app that sent you here asked to return to an address it has not registered.",
  },
  "unregistered-post-logout": {
    title: "This sign-out link is not valid",
    detail: "The app that sent you here asked to return to an address it has not registered.",
  },
};

/** The page a front-channel request refused before any app was trusted lands on, sending nobody anywhere. @internal */
export const AuthIssuerRefusedView: FC<AuthIssuerRefusedViewProps> = ({ refusal }) => {
  const copy = REFUSALS[refusal];
  return (
    <Card class='mx-auto w-full max-w-md' data-ref='issuer-refused'>
      <Card.Header>
        <Card.Title>
          <h1 class='text-xl'>{copy.title}</h1>
        </Card.Title>
        <Card.Description>{copy.detail}</Card.Description>
      </Card.Header>
    </Card>
  );
};

/** The page a signed-in visitor holding no grant for the app lands on, with the way out to another account. @internal */
export const AuthIssuerDeniedView: FC<AuthIssuerDeniedViewProps> = ({ clientName, email, signoutPath, returnTo }) => (
  <Card class='mx-auto w-full max-w-md' data-ref='issuer-denied'>
    <Card.Header>
      <Card.Title>
        <h1 class='text-xl'>You do not have access to {clientName}</h1>
      </Card.Title>
      <Card.Description>
        You are signed in as {email}. Ask an administrator of {clientName} for access, or sign in with another account.
      </Card.Description>
    </Card.Header>
    <Card.Content>
      <Link href={signoutPath} data-ref='issuer-switch-account'>
        Sign out
      </Link>
      <AuthReturnToApp returnTo={returnTo} />
    </Card.Content>
  </Card>
);

/** Renders the refusal page, `views.refused` or forge's own, in the auth mount, answering `400`. @internal */
export function renderAuthIssuerRefused(c: RequestContext, refusal: AuthIssuerRefusal, views: AuthIssuerViews | undefined): Promise<Response> {
  const View = views?.refused ?? AuthIssuerRefusedView;
  return renderAuthDocument(c, <View refusal={refusal} />, { page: "issuerRefused", title: REFUSALS[refusal].title, status: 400 });
}

/** Renders the access-denied page, `views.denied` or forge's own, in the auth mount, answering `403`. @internal */
export function renderAuthIssuerDenied(c: RequestContext, props: AuthIssuerDeniedViewProps, views: AuthIssuerViews | undefined): Promise<Response> {
  const View = views?.denied ?? AuthIssuerDeniedView;
  return renderAuthDocument(c, <View {...props} />, { page: "issuerDenied", title: "No access", status: 403 });
}
