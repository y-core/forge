/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { RequestContext } from "@remix-run/fetch-router";

import { createContextVar } from "../context/accessor";
import type { AppContext } from "../context/types";
import { renderPage } from "../render/jsx/render-to-string";
import type { JSXNode } from "../render/jsx/types";
import { renderMetaTags } from "./meta";
import type { PageShell, ShellDocument, ShellSlot } from "./types";

// `setShell` is the only writer, so absence means the app registered none — read with `getOptional`.
/** This request's shell. @internal */
// oxlint-disable-next-line typescript/no-explicit-any -- bindings are the app's, not this slot's
export const shellCtx = createContextVar<PageShell<any>>("pageShell");

/** One entry of a `string | readonly string[]` option as a list, so a single value needs no array. */
function hrefs(value: string | readonly string[] | undefined): readonly string[] {
  if (value === undefined) return [];
  return typeof value === "string" ? [value] : value;
}

/** Builds a shell for a deployment whose whole chrome is a stylesheet and a script. @public */
export function createPageShell<Bindings = Record<string, unknown>>(document: ShellDocument = {}): PageShell<Bindings> {
  return (_c, content, slot) => (
    <html lang={document.lang ?? "en"}>
      <head>
        <meta charset='utf-8' />
        <meta name='viewport' content='width=device-width, initial-scale=1' />
        {renderMetaTags(slot.meta)}
        {hrefs(document.stylesheet).map((href) => (
          <link rel='stylesheet' href={href} />
        ))}
        {hrefs(document.script).map((src) => (
          <script type='module' src={src} />
        ))}
      </head>
      <body>{content}</body>
    </html>
  );
}

// The floor, not a placeholder: content handed straight to `renderPage` puts a doctype in front of a
// `<div>`, leaving an unregistered app no `<head>`, and so no title and no stylesheet.
/** The document an app that registered no shell renders. */
const BARE_SHELL = createPageShell();

/** Renders content as a full document through the app's shell — the one place `<html>` is written. @public */
export async function renderShell(
  // oxlint-disable-next-line typescript/no-explicit-any -- bindings and params are the mount's, not this seam's
  c: RequestContext<any, any>,
  content: JSXNode,
  slot: ShellSlot,
  init?: { status?: number; headers?: Record<string, string> },
): Promise<Response> {
  const shell = shellCtx.getOptional(c) ?? BARE_SHELL;
  // A mount only renders from a routed handler, where `env` and `config` are already on the context,
  // so the narrowing is the router's promise rather than a check this seam repeats.
  return renderPage(await shell(c as unknown as AppContext<never>, content, slot), init);
}
