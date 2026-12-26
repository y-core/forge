---
title: UI Client Runtime
description: "The browser-only UI tier: mount controllers, signals, lazy loading, the htmx side-effect import, and the hard SSR boundary."
audience: consumer
defers:
  - src/ui/client/README.md
  - src/ui/client/mod.ts
  - src/ui/contracts/
  - package.json
  - docs/UI_SSR_COMPONENTS.md
  - docs/SECURITY_HARDENING.md
---

# UI client runtime

## 2. Mount controllers are idempotent and disposable

Every mount controller returns a disposer (§2d), and every public one is idempotent per element.

**A misuse the call site fixes throws; a fault in the page's markup warns.** A missing required root fails on every run, so the call throws. A
selector matching nothing, or a `data-field` naming no signal, is a property of the markup the server sent, so it warns and that element stays
unmounted.

**A controller pointed at markup the consumer wrote is public; a registered scope's `setup` is not exported**, because `resume()` is its only
correct caller and a second call would double-mount. `src/ui/core/client.ts` registers those scopes. `mountRovingFocus` is public because scopes
call it as a primitive.

### 2a. State-only islands versus contract-bearing scopes

**`Resumable` is for a state-only island; a contract-bearing scope root is hand-rendered.** A wiring contract is named attributes a controller reads
off the `data-scope` element itself, and wrapping that element in `Resumable` would move them off the root. `AuthPasskeyScope` in
`src/auth/web/views/passkey-enroll.tsx` is the hand-rendered case.

### 2b. Theme controller and FOUC prevention

**`ui/chrome` renders the pre-paint `FOUC_SCRIPT` and `ThemeToggle` on the server; `ui/chrome/client` is a side-effect module** that registers the
`theme` and `navbar` scopes. `FOUC_SCRIPT_HASH`, the script's hash, goes in the CSP `script-src`
([`SECURITY_HARDENING.md` §2a](./SECURITY_HARDENING.md#2a-createsecurityheaders-factory-pattern)). The script and the client read storage by one
rule, so they never paint different themes.

**A pre-paint inline script is only for state the server cannot know**, such as the theme in `localStorage`, whose wrong intermediate state is a
full-page inversion. State the server knows, such as a viewport disclosure (§2l), gets no second script.

**The theme preference is held per document, not per scope**, so a navbar toggle beside a settings toggle never advances from a stale value.
`isDark` is a tracked binding over the live documents, so it can be captured before `resume()` runs.

**The bar's runtime auth filtering arrives as an event, not an exported setter**, so the emitter needs no reference to a forge module. Dispatched on
`document` it reaches every bar, and on or inside one bar only that bar. `src/ui/chrome/README.md` owns its name and payload.

**Any script may dispatch it, a ratified fail-open** ([`BOUNDARIES.md` §5c](../warden/canon/libs/BOUNDARIES.md#5c-recording-a-fail-open-exception)):
the event only chooses which delivered links are painted, and the server-side route guard decides whether a destination is reached.

### 2c. The `turnstile` scope — CAPTCHA controller

**The capability arrives with the component.** `<Turnstile>` stamps `data-scope="turnstile"` and `ui/core/client` registers it, so `mountTurnstile`
is not exported. A global mount in a shared entry would make every route pay for a widget a few pages use.

**Its argument is the tree it searches, and it is required**, because searching the whole document would resolve every widget to the first.

**The server is the only enforcement point.** `verifyTurnstile`
([`INPUT_VALIDATION.md` §4a](./INPUT_VALIDATION.md#4a-verifyturnstile--cloudflare-turnstile-captcha)) fails closed, so a slow, blocked or dead
widget degrades the page and never gates it.

### 2d. The disposer contract

**A disposer removes everything its controller installed, and a scope's `setup` returns it**, so the teardown `resume()` returns runs every one. An
undisposable controller leaks a listener, often an observer and a timer too, on every htmx swap, and nothing warns.

**The runtime owns the effects and computeds a `setup` creates and the `signal` it is handed; the author owns everything else.** A `setup` passes
its `signal` to `fetch` and `addEventListener` rather than tracking a flag. Its returned teardown covers observers, timers and handles, and runs
after the scope's effects are disposed. An effect created in an `on` handler is its creator's to dispose.

**A `setup` passes every element it holds on to `follow`**, because a swap can replace one while the scope's root stays, and nothing else would
mount the new one. The sweep after a swap finds a followed element that left the root, disposes the controller and runs `setup` again over the
scope's same signals. An element read at each use needs no `follow`. Read it that way where a second `setup` would lose what the reader was doing,
as the nav drawer does for its panel.

- <!-- rule:forge-client-disposer-detached-safe --> Removing a listener from a detached node is a no-op, so teardown never has to check whether its
  element is still there.
- **A `setup` that throws leaves its root resumable**, because a root marked resumed with no disposer is unreachable by every teardown.
- **A throwing disposer does not stop the rest of teardown**, so one failure never skips the scopes queued behind it.

### 2e. Turnstile — loading, focus, nonce and frame

- **The script loads eagerly by default**, so the challenge is solved before the reader reaches submit. There is no `"lazy"` mode, a name
  `registerLazyImport()` already gives to intersection.
- <!-- rule:forge-turnstile-no-ready --> Forge loads the script asynchronously, and under that load `ready()` throws.
- **A script tag that fails to load removes itself, even after its controller is disposed**, because a later mount that finds the tag waits for it
  instead of requesting the script again.
- **The post-render focus guard is armed unconditionally**, because Turnstile steals focus after an eagerly rendered page's reader has clicked a
  field. The accepted hazard is a deliberate click inside `TURNSTILE_FOCUS_GUARD_MS`, which looks the same as a steal and is far rarer.
- **The injected script carries the page's own CSP nonce**, read off an already-nonced `<script>`'s property because the browser empties the
  attribute. That lets `'strict-dynamic'` work without widening the CSP to Cloudflare's origin.
- <!-- rule:forge-client-no-data-nonce --> A nonce copied into an attribute of forge's own sits where the browser's emptying cannot reach it, open
  to the CSS attribute selector the emptying exists to stop.
- **The frame reserves its box only for `appearance="always"`**, so first paint does not shift and other appearances leave no hole.
- **The frame carries `hx-morph-skip-children`**, because the server always renders it empty. A morph would otherwise remove the widget and its
  token field.

### 2f. Turnstile — the token, its messages and the theme

- **The token is scoped to the form's own action and its own submission.** Why `action`, `cData` and `responseFieldName` pair with the server's is
  [`INPUT_VALIDATION.md` §4a](./INPUT_VALIDATION.md#4a-verifyturnstile--cloudflare-turnstile-captcha)'s. A value outside the patterns is reported
  and still forwarded, so the server stays the one enforcement point. Both htmx seams test the element that issued the request, not the answered
  URL, which a redirect changes. A submit control with its own htmx verb inside the form counts as the form's own submission.
- **The token is reset after every own submission, and the fields only after a 2xx.** Where the form declares a verb, a button's own request, such
  as "Save draft", resets the token and keeps the fields. Where only the button declares one, its 2xx clears the form.
- **Forge wires no `expired-callback` or `timeout-callback`**, because Cloudflare's defaults already refresh the token, and a `reset()` of forge's
  own would at worst start a second challenge.
- **The message slots are not one per cause**, because the text is the app's. `unsupported` exists for the one cause the general text misleads on, a
  browser Turnstile cannot run.
- **A theme flip re-renders the widget, but never over a solved or running challenge.** It observes the `dark` class, because `ui/chrome`'s signal
  would be a cross-namespace edge.

### 2g. Turnstile — submit mode holds the press

- **`challenge="submit"` is an opt-in second axis**: `load` decides when the script arrives, and `challenge` when the challenge runs. A render-time
  token starts aging at mount, which a long form outlives; submit mode runs one challenge at the press.
- **The press is held for a bounded window that always ends, and never on a widget that cannot answer.** The submitter is `aria-disabled`, never
  natively `disabled`, which would drop focus to the page. On failure the held request is dropped, because a tokenless POST answers with an error
  the reader cannot act on. After a challenge error a press goes through unheld until the widget is reset or answers; in a browser Turnstile cannot
  run, every press does.
- **The press is held at `htmx:config:request` and replayed when the token arrives.** Inside htmx's request the body is already collected, htmx's
  timeout would race the interactive window, and its per-element queue would break last press wins.

### 2h. Turnstile — what submit mode does not hold

- **Forge runs no validity check of its own**, so a press htmx does not halt, such as one on a `novalidate` form, spends a challenge.
- **A form whose `hx-trigger` names another event is not supported**: the replay issues only `submit` or `click`.
- **Last press wins, and every dropped press is reported** with `TURNSTILE_ABANDONED_EVENT` on the form, except at teardown. The event cannot
  release the press, because reviving it is the tokenless POST the drop prevents.
- **Submit mode needs an htmx submission on the form or a submit control.** Without one the controller reports the authoring error and falls back to
  `challenge="render"`: a degraded form, never a dead button.

### 2i. `openPopoverAt` — coordinate placement

**A context menu has no trigger to anchor to**, so the UA would center the panel; `openPopoverAt` places it at a point instead.

- **The coordinates go through CSSOM**, never a rendered `style` attribute
  ([`UI_SSR_COMPONENTS.md` §1a](./UI_SSR_COMPONENTS.md#1a-dropped-and-unsanitized-pass-through-attributes)).
- **The placement is cleared on close**, because htmx 4's settle copies attributes with `setAttribute`, which the CSP blocks for `style`.
- <!-- rule:forge-ui-coords-reset-inset-margin --> Without the reset, the UA default centers the panel while the custom properties hold correct
  values, a failure that looks like a script bug and is not.
- **`afterPointerUp` defers the show until the button is released**, or the platform light-dismisses the menu on the `pointerup` that ended the
  right-click. A `pointercancel` drops the show, because no release follows it.
- <!-- rule:forge-contextmenu-buttons-guard --> A keyboard-raised `contextmenu` (Menu key, `Shift+F10`) reports no buttons and is followed by no
  release, so an unconditional guard arms a listener the next unrelated click fires.

**It returns a disposer, because the deferred path arms a listener.** Close the popup before a swap of its region, or the placement survives into
the settle.

### 2j. `mountCarouselDots` — strip-driven dot marker

**`Carousel` scrolls with no script, so the server's `current` dot is wrong after the first scroll**; this controller moves the marker and nothing
else. It observes against the strip, where the viewport would see every slide of a visible strip at once. It takes the selected class spelling off
the server-rendered row, so the look stays in `Pagination.Item`.

**There is no autoplay, and adding one needs a ruling first**: a timed advance moves content out from under a reader, which
`src/ui/design/reference/09-interaction.md` does not budget for.

### 2k. `mountScrollSpy` — fragment nav current marker

**An on-page table of contents has no navigation to hang a current marker off**, so this controller marks the section being read, in the targets'
document order. It emits `aria-current="location"` and nothing else, because `page` would announce a navigation that never happened. It fails quiet,
which is safe because the links are real anchors.

### 2l. `mountViewportCollapse` — width-driven disclosure

**No CSS writes a `<details>` element's `open`, so the server renders it open**, the accessible no-JS answer, and the controller only removes. Its
collapse at mount lands rather than plays, because correcting the server is not a change the reader caused (`forge-ui-density-motion-budget`).

**It stops driving the disclosure the moment the user does, for the life of the mount, and does not persist that.** A rail that slams shut on every
rotation is worse than none, and a persisted override would outlive its situation. The element is duck-typed on `open`, because `instanceof` fails
across realms.

### 2m. `announce` — the page's one voice

**Every announcement goes through `announce()` into the regions `<Announcer />` renders**
([`UI_SSR_COMPONENTS.md` §1o](./UI_SSR_COMPONENTS.md#1o-announcer--the-one-live-region)).

**A channel is a stream in which only the latest message matters**, so a burst is heard once, as its final state. Each message is its own node, so
channels settling together are all heard. `src/ui/client/announce.test.ts` pins the settle, `repeat`, cancel and linger behavior.

<!-- rule:forge-announce-own-channel --> Sharing one would let the app's `announce()` cancel or replace forge's message. `ui`'s channels are the
`ANNOUNCE_*_CHANNEL` constants in `src/ui/contracts/announcer-contract.ts`. The toast channel never drops a message, because two toasts are two
events.

**The busy channel exists for its cancel**: a request answered inside the settle is never announced. The reader hears a spinner's label only for
a wait long enough to notice.

<!-- rule:forge-busy-cancel-events --> `htmx:after:request` fires before the swap and `htmx:error` covers a network failure, while
`htmx:finally:request` fires after the swap, where an unconditional cancel would silence the spinner the swapped content had just queued. An aborted
request fires only `htmx:finally:request`, so there the entry cancels a label only where its spinner is hidden.

**An open nav drawer leaves the Announcer out of its `inert`**, so announcements still reach the accessibility tree. A native modal `<dialog>`
inerts it, and forge does not move the regions into the dialog.

**A swap while the nav drawer is open isolates the page again**, because a region the swap inserted was not there to be made `inert`. The entry's
`htmx:finally:swap` is the signal, and an element the app itself made `inert` stays that way when the drawer closes.

## 3. Signals and lazy loading

### 3a. Signals — reactive state

**Signals hold light client state that does not justify an htmx round trip**; state that outlives a navigation, or is authoritative, belongs on the
server. The engine is in-house, and the `signals` exports are the migration boundary.

**By the time a write returns, every dependent has seen the settled value**, because a scope action writes a signal and expects the DOM painted
before the handler returns.

**Writing a signal inside `createEffect` or `createComputed` throws**, so an effect runs exactly once per settled state. Effects paint; a command
belongs in the `on` handler, and a deferred one in `queueMicrotask`. `src/ui/client/signal.test.ts` pins the guarantees.

### 3b. `registerLazyImport` loads a module on intersection

**A missing anchor or a missing `IntersectionObserver` is reported**, because an unloaded module is otherwise indistinguishable from an unscheduled
one. **A failed import retries up to a cap**, because `observe()` calls back at once for a visible element, so an uncapped retry is a spin loop.

### 3c. `resume()` hydrates registered scopes only

**The eager pass of `resume()` hydrates only scopes registered by then**, the side-effect import of
[`UI_SSR_COMPONENTS.md` §2d](./UI_SSR_COMPONENTS.md#2d-scoped-components-require-the-client-scope-import) included.

<!-- rule:forge-resumable-name-registered --> `resume` looks a scope up by its `data-scope` name, so a root nothing registered stays inert, with a
warning. A module that registers scopes for a sibling's markup imports that sibling's client module, as `ui/chrome/client` imports `ui/core/client`.

**A scope is lazy, resuming on its first delegated interaction, unless it is `eager`.** A scope with no `data-on-*` action of its own could never
resume lazily, so it is eager.

**Discovery and delegation reach open shadow roots**, because a selector cannot cross a shadow boundary and `change`, `submit`, `reset` and
`command` are not composed. A shadow root attached after the last call is not listened in until `resume(shadowRoot)` runs over it.

**One scope's `setup` cannot take the page down**: its throw is reported and the loop continues. `hydrateState` still throws on a malformed payload,
because that markup is server-authored and a silent `{}` would leave every signal missing.

**The htmx entry disposes stale scopes after every swap.** A swap that only removes markup never reaches `resume()`'s sweep, so its detached roots
wait for this one. A morph can also give a connected root to other markup, so a root whose `data-scope` differs from the name it was resumed under
is stale too. A root morphed onto another instance of the same scope keeps its controller, so a refused form keeps the widget it already
rendered. Call `disposeScopesIn` for an app's own removals: it disposes every resumed root at or below the element by position, open shadow roots
included, whatever the root's `data-scope` now says.

**A morph writes the server's markup over what a controller wrote, so each controller keeps or restores its own.** The htmx entry has the morph
leave the mount markers of `Tabs` and `Tooltip` alone. A composite writes its tab stop again when a morph removes an item's `tabindex`, a
`NumberField` disables its steppers again, and an open popup's invokers get `aria-expanded="true"` back after the swap.

**The delegated event vocabulary, `src/ui/contracts/scope-events.ts`, has no `keydown`.** A composite owns `keydown` at its own root; a page-level
delegation would have to pick a widget for every keystroke.

**One more listener bridges Invoker Commands, for custom `--` commands only**, leaving built-ins to the platform, which the markup-only menu of
[`UI_SSR_COMPONENTS.md` §3a](./UI_SSR_COMPONENTS.md#3a-platform-overlays-never-re-created-in-javascript) depends on. A command runs the handler of
the scope that holds its `commandfor` target.

<!-- rule:forge-command-listener-capture --> `command` is dispatched with `bubbles: false`, so a bubble-phase listener never sees it. Every
custom invoker action then goes dead silently: the invoker still fires, and the platform ignores a command it does not know.

**`resume` cancels a click inside an `aria-disabled="true"` element in the capture phase**, because the platform treats `aria-disabled` as advisory
and would still submit, navigate or toggle.

## 4. htmx bundle import

**`@y-core/forge/ui/client/htmx` is imported for its side effect, from the client entry**, and `package.json` `sideEffects` keeps a bundler from
removing it. It loads htmx and registers the `forge-htmx` extension
([`SECURITY_HARDENING.md` §2g](./SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy)).

**An `extensions` allowlist that leaves out `forge-htmx` is reported, not refused**, since throwing here would also halt each module imported later.

**htmx's own indicator stylesheet is removed**, because an unlayered rule beats every `@layer` rule and would override `forge-ui.css` and any caller
class.

<!-- rule:forge-htmx-no-cdn --> This entry point is what pins the version to the forge package.

### 4a. Which responses swap: HTML 4xx and marked 5xx

**A 4xx `text/html` response swaps, and so does a 5xx carrying `FAILURE_FRAGMENT_HEADER`; no other failure does.** Forge writes both for the target:
a refused submission's form at 422, and the fragments of `refuseAsFragment` and `defineAction`'s generic 500
([`FORGE_ERRORS.md` §3e](./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard)). Any other failure would replace the form it answers with a
full error page. `src/ui/client/failure-swap.test.ts` pins the matrix, and an element's `hx-status:` attribute overrides it.

**An HTML 4xx from the Cloudflare edge swaps like the app's own, and that is accepted**: telling them apart would need a marker on every app 4xx.

### 4b. Why the entry listens on `document`

<!-- rule:forge-htmx-listeners-on-document --> A control that swaps itself away is detached by the time the swap ends, so htmx dispatches its
`htmx:finally:swap`, and a later `htmx:error`, on `document` itself. A listener on `<body>` would miss the disposal of stale scopes (§3c) and the
busy channel's cancel (§2m).

## 5. Never use `ui/client` in an SSR context

[`BOUNDARIES.md` §1](../warden/canon/libs/BOUNDARIES.md#1-ssr-versus-browser--the-hard-runtime-boundary) owns the SSR-versus-browser boundary, and
[`NAMESPACES.md`](./NAMESPACES.md) holds `forge-client-not-worker-reachable`.

<!-- rule:forge-ui-server-not-in-browser --> `ui/server` is Worker-only too: its flash signs with a key ring no browser may hold.
