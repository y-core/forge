/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, JSXNode } from "../../render/jsx/types";
import { DIALOG_OPEN_MODAL_ATTR, DIALOG_SCOPE, createDialogNameAttrs, dialogAlertAttrs } from "../contracts/dialog-contract";
import { deriveDescriptionId, deriveTitleId } from "../contracts/naming";
import type { InvokerShape } from "../contracts/types";
import { buttonBox } from "./button";
import type { DialogRootOwnProps } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { mergeIdRefs } from "./utils/id-refs";
import { panelFooter, panelHeader } from "./utils/recipes";

interface DialogDescriptionProps extends Omit<JSX.IntrinsicElements["p"], "children" | "id"> {
  /** id of the `<dialog>` root this message describes — the root's `aria-describedby` target is derived from it. */
  for: string;
  children?: JSXNode | undefined;
}

type DialogSectionProps = JSX.IntrinsicElements["div"];

interface DialogTriggerProps extends Omit<JSX.IntrinsicElements["button"], "children"> {
  /** id of the `<dialog>` root this button opens as a modal — its `commandfor` target. */
  for: string;
  /** `"icon"` squares the box and drops its inline padding, for a child that is only an icon. */
  shape?: InvokerShape | undefined;
  children?: JSXNode | undefined;
}

interface DialogCloseProps extends Omit<JSX.IntrinsicElements["button"], "children"> {
  /** id of the `<dialog>` root this button closes — its `commandfor` target. */
  for: string;
  /** Run the cancelable close-request algorithm (`request-close`) instead of `close`. */
  request?: boolean | undefined;
  /** `"icon"` squares the box and drops its inline padding, for a child that is only an icon. */
  shape?: InvokerShape | undefined;
  children?: JSXNode | undefined;
}

interface DialogTitleProps extends Omit<JSX.IntrinsicElements["h2"], "children" | "id"> {
  /** id of the `<dialog>` root this heading names — the root's `aria-labelledby` target is derived from it. */
  for: string;
  /** Heading level, which leaves the class unchanged; defaults to `2`. */
  level?: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
  children?: JSXNode | undefined;
}

type DialogRootAttrsOptions = { label?: string | undefined; labelledby?: string | undefined; titled?: true | undefined } & Pick<
  DialogRootOwnProps,
  "alert" | "described" | "open" | "openModal" | "aria-labelledby" | "aria-describedby"
>;

/** The naming, alerting and open-mode attributes a `<dialog>` compound's root renders for `id`. @internal */
export function createDialogRootAttrs(id: string, options: DialogRootAttrsOptions): Record<string, unknown> {
  const { label, labelledby, titled, alert = false, described = false, open, openModal } = options;
  const alerting = dialogAlertAttrs(id, { alert, described });
  const named = createDialogNameAttrs(id, { label, labelledby, titled });
  const nonModal = open === true && !openModal;
  return {
    role: alerting.role,
    ...named,
    "aria-labelledby": mergeIdRefs(options["aria-labelledby"], [named["aria-labelledby"]]),
    "aria-describedby": mergeIdRefs(options["aria-describedby"], [alerting["aria-describedby"]]),
    ...(nonModal ? { open: true } : {}),
    ...(openModal ? { "data-scope": DIALOG_SCOPE, [DIALOG_OPEN_MODAL_ATTR]: "" } : {}),
    ...(nonModal ? {} : { closedby: alerting.closedby }),
  };
}

/** The Trigger, Close, Title, Description, Header, Content and Footer a `<dialog>` compound names by its slot prefix. @internal */
export function createDialogParts(
  prefix: "dialog" | "drawer",
  contentClass: string,
): {
  Trigger: FC<DialogTriggerProps>;
  Close: FC<DialogCloseProps>;
  Title: FC<DialogTitleProps>;
  Description: FC<DialogDescriptionProps>;
  Header: FC<DialogSectionProps>;
  Content: FC<DialogSectionProps>;
  Footer: FC<DialogSectionProps>;
} {
  const Trigger: FC<DialogTriggerProps> = ({ for: target, shape, class: cls, children, "data-slot": inherited, type, ...props }) => {
    return (
      <button
        type={type ?? "button"}
        data-slot={slotToken(`${prefix}-trigger`, inherited)}
        command='show-modal'
        commandfor={target}
        class={cn(buttonBox({ size: "sm", shape }), "border-transparent", cls)}
        {...props}>
        {children}
      </button>
    );
  };

  const Close: FC<DialogCloseProps> = ({ for: target, request = false, shape, class: cls, children, "data-slot": inherited, type, ...props }) => {
    return (
      <button
        type={type ?? "button"}
        data-slot={slotToken(`${prefix}-close`, inherited)}
        command={request ? "request-close" : "close"}
        commandfor={target}
        class={cn(buttonBox({ size: "sm", shape }), "border-transparent", cls)}
        {...props}>
        {children}
      </button>
    );
  };

  const Title: FC<DialogTitleProps> = ({ for: target, level, class: cls, children, "data-slot": inherited, ...rest }) => {
    const Heading = `h${level ?? 2}` as "h2";
    return (
      <Heading data-slot={slotToken(`${prefix}-title`, inherited)} id={deriveTitleId(target)} class={cn("text-base font-semibold", cls)} {...rest}>
        {children}
      </Heading>
    );
  };

  const Description: FC<DialogDescriptionProps> = ({ for: target, class: cls, children, "data-slot": inherited, ...rest }) => (
    <p
      data-slot={slotToken(`${prefix}-description`, inherited)}
      id={deriveDescriptionId(target)}
      class={cn("text-sm text-muted-foreground", cls)}
      {...rest}>
      {children}
    </p>
  );

  const Header: FC<DialogSectionProps> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
    <div data-slot={slotToken(`${prefix}-header`, inherited)} class={cn(panelHeader, cls)} {...rest}>
      {children}
    </div>
  );

  const Content: FC<DialogSectionProps> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
    <div data-slot={slotToken(`${prefix}-content`, inherited)} class={cn(contentClass, cls)} {...rest}>
      {children}
    </div>
  );

  const Footer: FC<DialogSectionProps> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
    <div data-slot={slotToken(`${prefix}-footer`, inherited)} class={cn(panelFooter, cls)} {...rest}>
      {children}
    </div>
  );

  return { Trigger, Close, Title, Description, Header, Content, Footer };
}
