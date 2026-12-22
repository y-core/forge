/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { RequestContext } from "@remix-run/fetch-router";

import { createContextVar } from "../context/accessor";
import type { AppContext } from "../context/types";
import { renderPage } from "../render/jsx/render-to-string";
import type { JSXNode } from "../render/jsx/types";
import { getNonce } from "../security/headers";
import { DARK_CLASS, DARK_THEME_PREF, DEFAULT_THEME_PREF, THEME_ATTR } from "../ui/contracts/theme-toggle-contract";
import type { ThemePref } from "../ui/contracts/types";
import { renderMetaTags } from "./meta";
import type { MetaOptions, PageShell, ShellDocument, ShellSlot } from "./types";

/** Set by `Forge` for an app built with a shell; `renderShell` falls back to the bare shell where it is unset. @internal */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are the app's, not this slot's
export const shellCtx = createContextVar<PageShell<any>>("pageShell");

const COLOR_SCHEMES: Readonly<Record<ThemePref, string>> = { light: "light", dark: "dark", system: "light dark" };

function themePref<Bindings>(c: AppContext<Bindings>, document: ShellDocument<Bindings>): ThemePref | null {
  if (document.theme !== undefined) return document.theme(c);
  return document.colorScheme === "system" ? DEFAULT_THEME_PREF : null;
}

function rootAttrs(pref: ThemePref | null): Record<string, string> {
  if (pref === null) return {};
  return pref === DARK_THEME_PREF ? { [THEME_ATTR]: pref, class: DARK_CLASS } : { [THEME_ATTR]: pref };
}

function hrefs(value: string | readonly string[] | undefined): readonly string[] {
  if (value === undefined) return [];
  return typeof value === "string" ? [value] : value;
}

// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for nonce access
function metaOptions(c: RequestContext<any, any>): MetaOptions {
  const nonce = getNonce(c);
  return nonce === "" ? {} : { nonce };
}

/** Builds a shell for a deployment whose whole chrome is a stylesheet and a script; its scripts and `meta.jsonLd` carry `createSecurityHeaders`' nonce where one is set. @public */
export function createPageShell<Bindings = Record<string, unknown>>(document: ShellDocument<Bindings> = {}): PageShell<Bindings> {
  return (c, content, slot) => {
    const pref = themePref(c, document);
    const nonced = metaOptions(c);
    return (
      <html lang={document.lang ?? "en"} {...rootAttrs(pref)}>
        <head>
          <meta charset='utf-8' />
          <meta name='viewport' content='width=device-width, initial-scale=1' />
          {pref !== null && <meta name='color-scheme' content={COLOR_SCHEMES[pref]} />}
          {renderMetaTags(slot.meta, nonced)}
          {hrefs(document.stylesheet).map((href) => (
            <link rel='stylesheet' href={href} />
          ))}
          {hrefs(document.script).map((src) => (
            <script type='module' src={src} {...nonced} />
          ))}
        </head>
        <body>{content}</body>
      </html>
    );
  };
}

// The floor, not a placeholder: content handed straight to `renderPage` puts a doctype in front of a
// `<div>`, leaving an unregistered app no `<head>`, and so no title and no stylesheet.
const bareShell = createPageShell();

/** Renders content as a full document through the app's shell — the one place `<html>` is written. @public */
export async function renderShell(
  // eslint-disable-next-line typescript/no-explicit-any -- bindings and params are the mount's, not this seam's
  c: RequestContext<any, any>,
  content: JSXNode,
  slot: ShellSlot,
  init?: { status?: number; headers?: Record<string, string> },
): Promise<Response> {
  const shell = shellCtx.getOptional(c) ?? bareShell;
  // A mount only renders from a routed handler, where `env` and `config` are already on the context.
  return renderPage(await shell(c as unknown as AppContext<never>, content, slot), init);
}
