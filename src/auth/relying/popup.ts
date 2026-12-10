import type { AppContext } from "../../context/types";
import { html, serializeScriptJson } from "../../html/html";
import { createHtmlResponse } from "../../http/response";
import { getNonce } from "../../security/headers";
import { SIGNIN_POPUP_CHANNEL, SIGNIN_POPUP_SIGNED_IN } from "../signin-popup-contract";

/** The page a popup sign-in's callback lands on: it signals the opener over `SIGNIN_POPUP_CHANNEL` and closes, linking to `next` where the browser keeps it open. @internal */
export function renderAuthSigninPopupDone<Bindings>(c: AppContext<Bindings>, next: string): Response {
  const body = html`<html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Signed in</title>
    </head>
    <body>
      <main>
        <h1>You're signed in</h1>
        <p>You can close this window. <a href="${next}">Continue in this window</a></p>
      </main>
      <script nonce="${getNonce(c)}">
        const channel = new BroadcastChannel(${serializeScriptJson(SIGNIN_POPUP_CHANNEL)});
        channel.postMessage(${serializeScriptJson({ kind: SIGNIN_POPUP_SIGNED_IN })});
        channel.close();
        window.close();
      </script>
    </body>
  </html>`;
  return createHtmlResponse(body, 200, { "cache-control": "no-store" });
}
