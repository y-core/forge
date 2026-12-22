/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { attrsOf, elementOf, elementsOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, textOf, valuesOf } from "../web.fixture";
import { AuthAccountSection, AuthLayout, AuthStep, AuthStepIndicator, AuthViewFrame, isAuthNotice } from "./layout";
import type { AuthNotice } from "./types";

const MAIN_CLASS = "flex min-h-dvh w-full justify-center bg-muted sm:items-start";
const FRAME_CLASS =
  "sm:min-h-auth-frame sm:rounded-auth-frame flex min-h-dvh w-full max-w-md flex-col bg-card sm:my-10 sm:border sm:border-border sm:shadow-sm";
const TOP_BAR_OPEN = '<header data-slot="auth-top-bar" class="flex h-14 shrink-0 items-center justify-between gap-4 px-6">';
const COLUMN_OPEN = '<div data-slot="auth-layout-column" class="flex flex-1 flex-col gap-8 px-6 pt-4 pb-10">';
const UP = { href: "/account", label: "Account", kind: "up" } as const;

describe("AuthLayout", () => {
  it("renders one <main> backdrop holding a max-w-md frame: the top bar, then the content in one column", async () => {
    expect(await render(<AuthLayout>{<p>step</p>}</AuthLayout>)).toBe(
      `<main data-slot="auth-layout" class="${MAIN_CLASS}"><div data-slot="auth-layout-frame" class="${FRAME_CLASS}">` +
        `${TOP_BAR_OPEN}<span></span></header>${COLUMN_OPEN}<p>step</p></div></div></main>`,
    );
  });

  it("keeps the column one width at every breakpoint, and frames it like a phone only from sm: up", async () => {
    const frame = attrsOf(await render(<AuthLayout />), 'data-slot="auth-layout-frame"').class?.split(" ") ?? [];
    expect({
      width: frame.filter((cls) => /(^|:)(w|max-w|min-w)-/.test(cls)),
      framed: frame.filter((cls) => /rounded|border|shadow|my-|min-h-auth-frame/.test(cls)),
    }).toEqual({
      width: ["w-full", "max-w-md"],
      framed: ["sm:min-h-auth-frame", "sm:rounded-auth-frame", "sm:my-10", "sm:border", "sm:border-border", "sm:shadow-sm"],
    });
  });

  it("puts an id and a caller class on the <main>, which a view swapping itself in place targets", async () => {
    expect(attrsOf(await render(<AuthLayout id='auth-signin' class='pt-2' />), 'data-slot="auth-layout"')).toMatchObject({
      id: "auth-signin",
      class: `${MAIN_CLASS} pt-2`,
    });
  });

  it("holds a whole page to one <main>, the landmark a host's shell then leaves to it", async () => {
    const html = await render(
      <AuthLayout topBar={{ brand: { name: "Acme ID" }, link: UP }}>
        <AuthStep heading='Sign in'>
          <p>body</p>
        </AuthStep>
      </AuthLayout>,
    );
    expect(elementsOf(html, "main", 'data-slot="auth-layout"').length).toBe(1);
    expect(html.match(/<main[\s>]/g)?.length).toBe(1);
  });
});

describe("AuthLayout's top bar", () => {
  it("draws the brand's name at the left, escaped", async () => {
    expect(textOf(await render(<AuthLayout topBar={{ brand: { name: HOSTILE_TEXT } }} />), "header", 'data-slot="auth-top-bar"')).toBe(
      `<span data-ref="auth-brand" class="flex items-center gap-2"><span class="text-sm font-semibold text-foreground">${HOSTILE_TEXT_ESCAPED}</span></span>`,
    );
  });

  it("draws a logo beside the name as a decorative image, the name already naming the host", async () => {
    const html = await render(<AuthLayout topBar={{ brand: { name: "Acme ID", logo: "/logo.svg" } }} />);
    expect(attrsOf(html, 'src="/logo.svg"')).toEqual({ src: "/logo.svg", alt: "", class: "size-6" });
    expect(textOf(html, "span", 'class="text-sm font-semibold text-foreground"')).toBe("Acme ID");
  });

  it("renders identically whether the logo is absent or undefined", async () => {
    expect(await render(<AuthLayout topBar={{ brand: { name: "Acme ID", logo: undefined } }} />)).toBe(
      await render(<AuthLayout topBar={{ brand: { name: "Acme ID" } }} />),
    );
  });

  it("draws the link at the right as a ghost button behind a decorative chevron, marked with its kind", async () => {
    const html = await render(<AuthLayout topBar={{ link: UP }} />);
    const link = attrsOf(html, 'data-ref="auth-top-link"');
    expect({
      href: link.href,
      kind: link["data-kind"],
      ghost: link.class?.split(" ").includes("hover:bg-accent"),
      solid: link.class?.split(" ").includes("bg-primary"),
      text: textOf(html, "a", 'data-ref="auth-top-link"'),
    }).toEqual({ href: "/account", kind: "up", ghost: true, solid: false, text: '<span aria-hidden="true">‹</span> Account' });
  });

  it.each([
    { label: "a javascript: URL", href: "javascript:alert(1)" },
    { label: "an http origin", href: "http://notes.example.test" },
    { label: "an https URL carrying a path", href: "https://notes.example.test/x" },
  ])("draws no way back to an app whose href is $label, only to a bare https origin", async ({ href }) => {
    const html = await render(<AuthLayout topBar={{ link: { href, label: "Back to Notes", kind: "app" } }} />);
    expect(elementsOf(html, "a", 'data-ref="auth-top-link"')).toEqual([]);
  });

  it("keeps the bar, with an empty brand slot holding the link at the right, when no brand is set", async () => {
    const html = await render(<AuthLayout topBar={{ link: UP }} />);
    expect(textOf(html, "header", 'data-slot="auth-top-bar"')).toBe(`<span></span>${elementOf(html, "a", 'data-ref="auth-top-link"')}`);
  });

  it("renders the same bar whether topBar is absent or empty", async () => {
    expect(await render(<AuthLayout topBar={{}} />)).toBe(await render(<AuthLayout />));
  });
});

const EVERY_NOTICE = [
  "passkey-added",
  "passkey-renamed",
  "passkey-removed",
  "totp-added",
  "totp-replaced",
  "totp-removed",
  "recovery-codes-saved",
  "session-revoked",
  "sessions-revoked",
] as const satisfies readonly AuthNotice[];

const EVERY_NOTICE_LISTED: [Exclude<AuthNotice, (typeof EVERY_NOTICE)[number]>] extends [never] ? true : false = true;

describe("AuthLayout's notice", () => {
  it("confirms the change in a dismissible success toast, read between the top bar and the column", async () => {
    const html = await render(<AuthLayout topBar={{ notice: "passkey-removed" }}>{<p>step</p>}</AuthLayout>);
    const toast = attrsOf(html, 'data-ref="auth-notice"');
    expect({
      role: toast.role,
      tone: toast["data-tone"],
      dismiss: elementsOf(html, "button", 'data-slot="toast-close"').length,
      title: textOf(html, "div", 'data-slot="toast-title"'),
      description: textOf(html, "div", 'data-slot="toast-description"'),
    }).toEqual({ role: undefined, tone: "success", dismiss: 1, title: "Passkey removed", description: "It no longer signs in to your account." });
    const order = [...html.matchAll(/data-(?:slot|ref)="(auth-top-bar|auth-notice|auth-layout-column)"/g)].map((match) => match[1]);
    expect(order).toEqual(["auth-top-bar", "auth-notice", "auth-layout-column"]);
  });

  it("names every notice's object in the title and its consequence in the description, in its own words", async () => {
    const copy = await Promise.all(
      EVERY_NOTICE.map(async (notice) => {
        const html = await render(<AuthLayout topBar={{ notice }} />);
        return [textOf(html, "div", 'data-slot="toast-title"'), textOf(html, "div", 'data-slot="toast-description"')] as const;
      }),
    );
    expect({
      listed: EVERY_NOTICE_LISTED,
      blank: copy.filter(([title, description]) => title === "" || description === ""),
      distinct: new Set(copy.map(([title]) => title)).size,
      banned: copy.flat().filter((text) => /please|sorry|invalid/i.test(text)),
    }).toEqual({ listed: true, blank: [], distinct: EVERY_NOTICE.length, banned: [] });
  });

  it("draws no toast without a notice", async () => {
    expect(await render(<AuthLayout topBar={{ notice: undefined }} />)).toBe(await render(<AuthLayout />));
  });

  it("knows a notice it has copy for, and nothing else the flash could hold", () => {
    expect([...EVERY_NOTICE, "unknown", "constructor", 1, null].map(isAuthNotice)).toEqual([
      ...EVERY_NOTICE.map(() => true),
      false,
      false,
      false,
      false,
    ]);
  });
});

const HEADING_GROUP_OPEN = '<div class="flex flex-col gap-2">';
const H1_CLASS = "text-xl font-semibold tracking-tight text-balance text-foreground";

describe("AuthStep", () => {
  it("renders the progress, the heading and description, the body, a full-width action and the links row, in that order", async () => {
    expect(
      await render(
        <AuthStep
          id='auth-signin'
          heading='Sign in'
          description='We email you a code.'
          progress={<ol>trail</ol>}
          action={<button type='submit'>Email me a code</button>}
          links={<a href='/auth/signup'>Create an account</a>}>
          <p>body</p>
        </AuthStep>,
      ),
    ).toBe(
      '<section id="auth-signin" data-slot="auth-step" class="flex flex-col gap-6"><ol>trail</ol>' +
        `${HEADING_GROUP_OPEN}<h1 class="${H1_CLASS}">Sign in</h1><p data-slot="auth-step-description" class="text-sm text-pretty text-muted-foreground">We email you a code.</p></div>` +
        '<p>body</p><div data-slot="auth-step-action" class="flex flex-col gap-2"><button type="submit">Email me a code</button></div>' +
        '<div data-slot="auth-step-links" class="flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm"><a href="/auth/signup">Create an account</a></div>' +
        "</section>",
    );
  });

  it("renders the heading alone when given nothing else, with no empty action or links box", async () => {
    expect(await render(<AuthStep heading={HOSTILE_TEXT} />)).toBe(
      `<section data-slot="auth-step" class="flex flex-col gap-6">${HEADING_GROUP_OPEN}<h1 class="${H1_CLASS}">${HOSTILE_TEXT_ESCAPED}</h1></div></section>`,
    );
  });

  it("moves its heading to the level its host asks for, and composes a caller class after its own", async () => {
    const html = await render(<AuthStep heading='Sign in' level={2} class='max-w-none' />);
    expect(html).toBe(
      `<section data-slot="auth-step" class="flex flex-col gap-6 max-w-none">${HEADING_GROUP_OPEN}<h2 class="${H1_CLASS}">Sign in</h2></div></section>`,
    );
  });

  it("renders identically whether the optional props are absent or undefined", async () => {
    expect(
      await render(
        <AuthStep
          heading='Sign in'
          id={undefined}
          description={undefined}
          progress={undefined}
          action={undefined}
          links={undefined}
          level={undefined}
        />,
      ),
    ).toBe(await render(<AuthStep heading='Sign in' />));
  });

  it("takes no top bar, which only the layout draws", async () => {
    // @ts-expect-error -- `AuthStepProps` omits `topBar`, so a step handed one is a compile error rather than a bar silently dropped
    expect(await render(<AuthStep heading='Sign in' topBar={{ brand: { name: "Acme ID" } }} />)).toBe(await render(<AuthStep heading='Sign in' />));
  });
});

describe("AuthViewFrame", () => {
  it("lays a view out as one step in the page's <main> at level 1, the id, class and topBar on the layout", async () => {
    const topBar = { brand: { name: "Acme ID" }, link: UP };
    expect(
      await render(
        <AuthViewFrame id='auth-signin' class='pt-2' topBar={topBar} heading='Sign in' links={<a href='/up'>up</a>}>
          <p>body</p>
        </AuthViewFrame>,
      ),
    ).toBe(
      await render(
        <AuthLayout id='auth-signin' class='pt-2' topBar={topBar}>
          <AuthStep heading='Sign in' links={<a href='/up'>up</a>}>
            <p>body</p>
          </AuthStep>
        </AuthLayout>,
      ),
    );
  });

  it("renders the bare step below level 1, with no frame or top bar, so a host page that holds its own <main> and <h1> nests it", async () => {
    expect(
      await render(
        <AuthViewFrame id='auth-signin' class='mt-8' level={2} topBar={{ brand: { name: "Acme ID" }, link: UP }} heading='Sign in'>
          <p>body</p>
        </AuthViewFrame>,
      ),
    ).toBe(
      await render(
        <AuthStep id='auth-signin' class='mt-8' level={2} heading='Sign in'>
          <p>body</p>
        </AuthStep>,
      ),
    );
  });

  it("renders the same layout whether level is absent or 1", async () => {
    expect(await render(<AuthViewFrame heading='Sign in' level={1} />)).toBe(await render(<AuthViewFrame heading='Sign in' />));
  });
});

const SECTION_HEADER_OPEN = '<div class="flex items-start justify-between gap-4"><div class="flex flex-col gap-1">';

describe("AuthAccountSection", () => {
  it("renders a <section> labeled by its heading at the level asked, then its description, then its body", async () => {
    expect(
      await render(
        <AuthAccountSection id='keys' level={2} heading='Registered passkeys' description='Newest first.'>
          <p>body</p>
        </AuthAccountSection>,
      ),
    ).toBe(
      '<section id="keys" aria-labelledby="keys-heading" data-slot="auth-account-section" class="flex flex-col gap-4">' +
        SECTION_HEADER_OPEN +
        '<h2 id="keys-heading" class="text-base font-semibold text-foreground">Registered passkeys</h2>' +
        '<p data-slot="auth-account-section-description" class="text-sm text-pretty text-muted-foreground">Newest first.</p></div></div>' +
        "<p>body</p></section>",
    );
  });

  it("puts an action beside the heading, and renders no description or action box when given none", async () => {
    expect(
      await render(
        <AuthAccountSection id='s' level={3} heading='Sessions' action={<button type='button'>Sign out</button>} class='mt-2'>
          <p>body</p>
        </AuthAccountSection>,
      ),
    ).toBe(
      '<section id="s" aria-labelledby="s-heading" data-slot="auth-account-section" class="flex flex-col gap-4 mt-2">' +
        SECTION_HEADER_OPEN +
        '<h3 id="s-heading" class="text-base font-semibold text-foreground">Sessions</h3></div>' +
        '<div data-slot="auth-account-section-action" class="shrink-0"><button type="button">Sign out</button></div></div>' +
        "<p>body</p></section>",
    );
  });

  it("escapes its heading and description", async () => {
    const html = await render(<AuthAccountSection id='x' level={2} heading={HOSTILE_TEXT} description={HOSTILE_TEXT} />);
    expect([textOf(html, "h2", 'id="x-heading"'), textOf(html, "p", 'data-slot="auth-account-section-description"')]).toEqual([
      HOSTILE_TEXT_ESCAPED,
      HOSTILE_TEXT_ESCAPED,
    ]);
  });
});

describe("AuthStepIndicator", () => {
  const steps = ["Email", "Code", "Passkey"];
  const stepsOf = (html: string) =>
    elementsOf(html, "li", 'data-slot="steps-step"').map((step) => ({
      state: attrsOf(step, 'data-slot="steps-step"')["data-state"],
      current: attrsOf(step, 'data-slot="steps-step"')["aria-current"] ?? null,
      marker: textOf(step, "span", 'data-slot="steps-marker"'),
      read: textOf(step, "span", 'class="sr-only"'),
      label: textOf(step, "span", 'data-slot="steps-label"'),
    }));

  it("names the trail, numbers each step and marks those before the current one complete", async () => {
    const html = await render(<AuthStepIndicator label='Sign-up progress' steps={steps} current={1} />);
    expect({ label: valuesOf(html, "aria-label"), steps: stepsOf(html) }).toEqual({
      label: ["Sign-up progress"],
      steps: [
        { state: "complete", current: null, marker: "1", read: "Completed", label: "Email" },
        { state: "current", current: "step", marker: "2", read: "Current", label: "Code" },
        { state: "upcoming", current: null, marker: "3", read: "Not started", label: "Passkey" },
      ],
    });
  });

  it.each([
    { current: 0, expected: ["current", "upcoming", "upcoming"] },
    { current: 2, expected: ["complete", "complete", "current"] },
  ])("marks step $current current at either end of the trail", async ({ current, expected }) => {
    const html = await render(<AuthStepIndicator label='Sign-up progress' steps={steps} current={current} />);
    expect(stepsOf(html).map((step) => step.state)).toEqual(expected);
  });

  it("wraps and centers the trail inside the narrow column, a caller class after its own", async () => {
    const html = await render(<AuthStepIndicator label='Progress' steps={["One"]} current={0} class='mt-2' />);
    expect(attrsOf(html, 'data-slot="steps"').class?.split(" ").slice(-4)).toEqual(["gap-4", "flex-wrap", "justify-center", "mt-2"]);
  });

  it("escapes a step's name", async () => {
    const html = await render(<AuthStepIndicator label={HOSTILE_TEXT} steps={[HOSTILE_TEXT]} current={0} />);
    expect({ label: valuesOf(html, "aria-label"), name: stepsOf(html)[0]?.label }).toEqual({
      label: [HOSTILE_TEXT_ESCAPED],
      name: HOSTILE_TEXT_ESCAPED,
    });
  });
});
