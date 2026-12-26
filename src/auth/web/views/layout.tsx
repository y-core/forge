/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { isSerializedHttpsOrigin } from "../../../security/url";
import { Button } from "../../../ui/core/button";
import { Steps } from "../../../ui/core/steps";
import { Toast } from "../../../ui/core/toast";
import { cn } from "../../../ui/core/utils/cn";
import type { StepState } from "../../../ui/core/utils/types";
import type { AuthFactorKind } from "../../types";
import { AUTH_COPY, AUTH_NOTICE_COPY } from "../content";
import type {
  AuthAccountSectionProps,
  AuthOnboarding,
  AuthLayoutProps,
  AuthNotice,
  AuthStepIndicatorProps,
  AuthStepProps,
  AuthTopBar,
  AuthViewChrome,
} from "./types";

const TopBarHeader: FC<{ readonly topBar: AuthTopBar | undefined }> = ({ topBar }) => {
  const brand = topBar?.brand;
  const link = topBar?.link?.kind === "app" && !isSerializedHttpsOrigin(topBar.link.href) ? undefined : topBar?.link;
  // Drawn with or without either half, so the heading below never moves between pages.
  return (
    <header data-slot='auth-top-bar' class='flex h-14 shrink-0 items-center justify-between gap-4 px-6'>
      {brand === undefined ? (
        <span />
      ) : (
        <span data-ref='auth-brand' class='flex items-center gap-2'>
          {brand.logo === undefined ? null : <img src={brand.logo} alt='' class='size-6' />}
          <span class='text-sm font-semibold text-foreground'>{brand.name}</span>
        </span>
      )}
      {link === undefined ? null : (
        <Button asChild appearance='ghost' tone='neutral' size='sm'>
          <a href={link.href} data-ref='auth-top-link' data-kind={link.kind}>
            <span aria-hidden='true'>‹</span> {link.label}
          </a>
        </Button>
      )}
    </header>
  );
};

/** Whether `value`, read back off the session's flash, is a notice this layout has copy for. @internal */
export function isAuthNotice(value: unknown): value is AuthNotice {
  return typeof value === "string" && Object.hasOwn(AUTH_NOTICE_COPY, value);
}

const AuthNoticeToast: FC<{ readonly notice: AuthNotice }> = ({ notice }) => (
  <div class='px-6 pt-2'>
    <Toast tone='success' dismissible data-ref='auth-notice' data-notice={notice}>
      <Toast.Title>{AUTH_NOTICE_COPY[notice].title}</Toast.Title>
      <Toast.Description>{AUTH_NOTICE_COPY[notice].description}</Toast.Description>
    </Toast>
  </div>
);

// The frame's corner is a phone's, rounder than the box step: the named exception in `src/ui/design/reference/05-depth.md` §5a.
const authFrameClasses = cn(
  "sm:min-h-auth-frame sm:rounded-auth-frame flex min-h-dvh w-full max-w-md flex-col bg-card sm:my-10 sm:border sm:border-border sm:shadow-sm",
);

/** The auth page frame: one phone-width column filling a small screen, framed like a phone from `sm:` up, under a top bar holding the brand and the way back. @public */
export const AuthLayout: FC<AuthLayoutProps> = ({ id, topBar, class: cls, children }) => (
  <main id={id} data-slot='auth-layout' class={cn("flex min-h-dvh w-full justify-center bg-muted sm:items-start", cls)}>
    <div data-slot='auth-layout-frame' class={authFrameClasses}>
      <TopBarHeader topBar={topBar} />
      {topBar?.notice === undefined ? null : <AuthNoticeToast notice={topBar.notice} />}
      <div data-slot='auth-layout-column' class='flex flex-1 flex-col gap-8 px-6 pt-4 pb-10'>
        {children}
      </div>
    </div>
  </main>
);

/** One task of an auth journey: its heading and description, its body, a full-width primary action and a row of secondary links. @public */
export const AuthStep: FC<AuthStepProps> = ({ id, heading, description, progress, action, links, class: cls, level, children }) => {
  const Heading = `h${level ?? 1}` as "h1";
  return (
    <section id={id} data-slot='auth-step' class={cn("flex flex-col gap-6", cls)}>
      {progress}
      <div class='flex flex-col gap-2'>
        <Heading class='text-xl font-semibold tracking-tight text-balance text-foreground'>{heading}</Heading>
        {description === undefined ? null : (
          <p data-slot='auth-step-description' class='text-sm text-pretty text-muted-foreground'>
            {description}
          </p>
        )}
      </div>
      {children}
      {action === undefined ? null : (
        <div data-slot='auth-step-action' class='flex flex-col gap-2'>
          {action}
        </div>
      )}
      {links === undefined ? null : (
        <div data-slot='auth-step-links' class='flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm'>
          {links}
        </div>
      )}
    </section>
  );
};

/** A shipped view's root: its step in the page's `AuthLayout` at `level` 1, or the bare step a host page nests under its own heading or, `bare`, inside its own `<main>`. @internal */
export const AuthViewFrame: FC<AuthStepProps & Pick<AuthViewChrome, "topBar"> & { readonly bare?: boolean | undefined }> = ({
  id,
  class: cls,
  level,
  topBar,
  bare,
  ...step
}) =>
  (level ?? 1) === 1 && bare !== true ? (
    <AuthLayout id={id} class={cls} topBar={topBar}>
      <AuthStep {...step} />
    </AuthLayout>
  ) : (
    <AuthStep id={id} class={cls} level={level} {...step} />
  );

/** One section of an account page: its heading one level below the page's, labeling the section, beside an optional action, then its body. @public */
export const AuthAccountSection: FC<AuthAccountSectionProps> = ({ id, heading, level, description, action, class: cls, children }) => {
  const Heading = `h${level}` as "h2";
  const headingId = `${id}-heading`;
  return (
    <section id={id} aria-labelledby={headingId} data-slot='auth-account-section' class={cn("flex flex-col gap-4", cls)}>
      <div class='flex items-start justify-between gap-4'>
        <div class='flex flex-col gap-1'>
          <Heading id={headingId} class='text-base font-semibold text-foreground'>
            {heading}
          </Heading>
          {description === undefined ? null : (
            <p data-slot='auth-account-section-description' class='text-sm text-pretty text-muted-foreground'>
              {description}
            </p>
          )}
        </div>
        {action === undefined ? null : (
          <div data-slot='auth-account-section-action' class='shrink-0'>
            {action}
          </div>
        )}
      </div>
      {children}
    </section>
  );
};

function stepState(index: number, current: number): StepState {
  if (index < current) return "complete";
  return index === current ? "current" : "upcoming";
}

/** The trail of a multi-step auth journey on forge's `Steps`, each step numbered and the visitor's marked current. @public */
export const AuthStepIndicator: FC<AuthStepIndicatorProps> = ({ steps, current, label, class: cls }) => (
  <Steps aria-label={label} class={cn("flex-wrap justify-center", cls)}>
    {steps.map((name, index) => (
      <Steps.Step key={name} state={stepState(index, current)} marker={index + 1}>
        {name}
      </Steps.Step>
    ))}
  </Steps>
);

/** `onboarding`'s trail with step `current` marked, or nothing outside an onboarding or for a step it does not hold. @internal */
export const AuthSetupProgress: FC<{ readonly onboarding: AuthOnboarding | undefined; readonly current: AuthFactorKind }> = ({
  onboarding,
  current,
}) => {
  const index = onboarding === undefined ? -1 : onboarding.steps.indexOf(current);
  if (onboarding === undefined || index === -1) return null;
  const steps = onboarding.steps.map((kind) => AUTH_COPY.setup.step[kind]);
  return <AuthStepIndicator label={AUTH_COPY.setup.trail(index, steps.length)} steps={steps} current={index} />;
};
