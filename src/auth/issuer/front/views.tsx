/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { RequestContext } from "../../../context/types";
import type { FC } from "../../../render/jsx/types";
import { Button } from "../../../ui/core/button";
import { AUTH_COPY } from "../../web/content";
import { renderAuthDocument } from "../../web/render";
import { authBackToApp } from "../../web/views/journey";
import { AuthViewFrame } from "../../web/views/layout";
import type { AuthBrand } from "../../web/views/types";
import type { AuthIssuerDeniedViewProps, AuthIssuerRefusal, AuthIssuerRefusedViewProps, AuthIssuerViews } from "./types";

/** The page a front-channel request refused before any app was trusted lands on, sending nobody anywhere. @internal */
export const AuthIssuerRefusedView: FC<AuthIssuerRefusedViewProps> = ({ refusal, brand }) => {
  const copy = AUTH_COPY.issuer.refused[refusal];
  return <AuthViewFrame id='issuer-refused' topBar={{ brand }} heading={copy.title} description={copy.detail} />;
};

/** The page a signed-in visitor holding no grant for the app lands on, with the way out to another account. @internal */
export const AuthIssuerDeniedView: FC<AuthIssuerDeniedViewProps> = ({ clientName, email, signoutPath, returnTo, brand }) => (
  <AuthViewFrame
    id='issuer-denied'
    topBar={{ brand, link: authBackToApp(returnTo) }}
    heading={AUTH_COPY.issuer.denied.heading(clientName)}
    description={AUTH_COPY.issuer.denied.description(email, clientName)}
    action={
      <Button asChild class='w-full'>
        <a href={signoutPath} data-ref='issuer-switch-account'>
          {AUTH_COPY.issuer.denied.signOut}
        </a>
      </Button>
    }
  />
);

function brandProp(brand: AuthBrand | undefined): { brand?: AuthBrand } {
  return brand === undefined ? {} : { brand };
}

/** Renders the refusal page, `views.refused` or forge's own, in the auth mount, answering `400`. @internal */
export function renderAuthIssuerRefused(
  c: RequestContext,
  refusal: AuthIssuerRefusal,
  views: AuthIssuerViews | undefined,
  brand?: AuthBrand,
): Promise<Response> {
  const View = views?.refused ?? AuthIssuerRefusedView;
  return renderAuthDocument(c, <View refusal={refusal} {...brandProp(brand)} />, {
    page: "issuerRefused",
    title: AUTH_COPY.issuer.refused[refusal].title,
    status: 400,
  });
}

/** Renders the access-denied page, `views.denied` or forge's own, in the auth mount, answering `403`. @internal */
export function renderAuthIssuerDenied(
  c: RequestContext,
  props: Omit<AuthIssuerDeniedViewProps, "brand">,
  views: AuthIssuerViews | undefined,
  brand?: AuthBrand,
): Promise<Response> {
  const View = views?.denied ?? AuthIssuerDeniedView;
  return renderAuthDocument(c, <View {...props} {...brandProp(brand)} />, {
    page: "issuerDenied",
    title: AUTH_COPY.issuer.denied.heading(props.clientName),
    status: 403,
  });
}
