import { dismissAlert } from "../client/alert";
import { announceFailure, announceFieldError } from "../client/announce";
import { mountRovingFocus } from "../client/composite";
import { copyToClipboard } from "../client/copy";
import { readOwnerDocument, readOwnerWindow } from "../client/dom";
import { downloadValue } from "../client/download";
import { mountFilter } from "../client/filter";
import { mountInputFormat } from "../client/input-format";
import { checkMenuItem, mountMenu } from "../client/menu";
import { mountNumberField } from "../client/number-field";
import { mountOtpInput } from "../client/otp-input";
import { mountExpandedState, mountExpandedStates } from "../client/popover-expanded";
import { registerScope } from "../client/resume";
import { mountTabs } from "../client/tabs";
import { dismissToast, mountToastAnnouncements, mountToastScroll, scheduleToastDismissal } from "../client/toast";
import { mountTooltip } from "../client/tooltip";
import { mountTurnstile } from "../client/turnstile";
import { ALERT_SCOPE } from "../contracts/alert-contract";
import { ANNOUNCER_SCOPE } from "../contracts/announcer-contract";
import { COPY_BUTTON_SCOPE } from "../contracts/copy-button-contract";
import { DIALOG_OPEN_MODAL_ATTR, DIALOG_SCOPE } from "../contracts/dialog-contract";
import { DOWNLOAD_BUTTON_SCOPE } from "../contracts/download-button-contract";
import { FILTER_SCOPE } from "../contracts/filter-contract";
import { INPUT_FORMAT_SCOPE } from "../contracts/input-format-contract";
import { MENU_SCOPE } from "../contracts/menu-contract";
import { NUMBER_FIELD_SCOPE } from "../contracts/number-field-contract";
import { OTP_INPUT_SCOPE } from "../contracts/otp-input-contract";
import { POPOVER_SCOPE } from "../contracts/overlay-contract";
import { PRINT_BUTTON_SCOPE } from "../contracts/print-button-contract";
import { SLIDER_OUTPUT_SLOT, SLIDER_SCOPE } from "../contracts/slider-contract";
import { TABS_SCOPE } from "../contracts/tabs-contract";
import { TOAST_CONTAINER_SCOPE, TOAST_DURATION_KEY, TOAST_SCOPE } from "../contracts/toast-contract";
import { TOGGLE_GROUP_ITEM_SELECTOR, TOGGLE_GROUP_MULTIPLE_ATTR, TOGGLE_GROUP_SCOPE } from "../contracts/toggle-contract";
import { TOOLBAR_ITEM_SELECTOR, TOOLBAR_SCOPE } from "../contracts/toolbar-contract";
import { TOOLTIP_SCOPE } from "../contracts/tooltip-contract";
import { TURNSTILE_SCOPE } from "../contracts/turnstile-contract";
import type { MenuAction } from "../contracts/types";
import type { SliderAction } from "../contracts/types";

registerScope<"dismiss">(TOAST_SCOPE, {
  eager: true,
  setup({ root, state }) {
    const ms = Number(state[TOAST_DURATION_KEY]?.value) || 0;
    if (ms <= 0) return;
    return scheduleToastDismissal(root, ms);
  },
  on: { dismiss: ({ root }) => dismissToast(root) },
});

registerScope(TOAST_CONTAINER_SCOPE, {
  eager: true,
  setup: ({ root }) => {
    const disposers = [mountToastAnnouncements(root), mountToastScroll(root)];
    return () => {
      for (const dispose of disposers) dispose();
    };
  },
});

registerScope(ANNOUNCER_SCOPE, {
  eager: true,
  setup: ({ root }) => {
    announceFieldError(readOwnerDocument(root));
    announceFailure(readOwnerDocument(root));
  },
});

registerScope<"dismiss">(ALERT_SCOPE, { on: { dismiss: ({ root }) => dismissAlert(root) } });

registerScope<"copy">(COPY_BUTTON_SCOPE, { on: { copy: ({ root }) => void copyToClipboard(root) } });

registerScope<"download">(DOWNLOAD_BUTTON_SCOPE, { on: { download: ({ root }) => downloadValue(root) } });

registerScope<"print">(PRINT_BUTTON_SCOPE, { on: { print: ({ root }) => readOwnerWindow(root).print() } });

registerScope(TOOLBAR_SCOPE, {
  eager: true,
  setup: ({ root, follow }) => {
    const disposeFocus = mountRovingFocus(root, {
      items: TOOLBAR_ITEM_SELECTOR,
      orientation: root.getAttribute("data-orientation") === "vertical" ? "vertical" : "horizontal",
    });
    const disposeExpanded = mountExpandedStates(root, follow);
    return () => {
      disposeExpanded();
      disposeFocus();
    };
  },
});

registerScope<MenuAction>(MENU_SCOPE, {
  eager: true,
  setup: ({ root }) => {
    const disposeMenu = mountMenu(root);
    const disposeExpanded = mountExpandedState(root);
    return () => {
      disposeExpanded();
      disposeMenu();
    };
  },
  on: { check: ({ root, el }) => checkMenuItem(el, root), select: ({ root, el }) => checkMenuItem(el, root) },
});

registerScope(POPOVER_SCOPE, { eager: true, setup: ({ root }) => mountExpandedState(root) });

registerScope(TABS_SCOPE, { eager: true, setup: ({ root, follow }) => mountTabs(root, { follow }) });

registerScope(TOOLTIP_SCOPE, { eager: true, setup: ({ root, follow }) => mountTooltip(root, { follow }) });

// Only the `multiple` shape needs this: a radio group is already one tab stop with native arrow-key
// navigation, and mounting roving focus over it would replace the platform's behavior with a copy.
registerScope(TOGGLE_GROUP_SCOPE, {
  eager: true,
  setup: ({ root }) => {
    if (!root.hasAttribute(TOGGLE_GROUP_MULTIPLE_ATTR)) return;
    return mountRovingFocus(root, {
      items: TOGGLE_GROUP_ITEM_SELECTOR,
      orientation: root.getAttribute("data-orientation") === "vertical" ? "vertical" : "horizontal",
    });
  },
});

registerScope(FILTER_SCOPE, { eager: true, setup: ({ root }) => mountFilter(root) });

registerScope(NUMBER_FIELD_SCOPE, { eager: true, setup: ({ root, follow }) => mountNumberField(root, follow) });

registerScope(INPUT_FORMAT_SCOPE, { eager: true, setup: ({ root }) => mountInputFormat(root) });

registerScope(OTP_INPUT_SCOPE, { eager: true, setup: ({ root, follow }) => mountOtpInput(root, follow) });

registerScope<SliderAction>(SLIDER_SCOPE, {
  on: {
    sync: ({ root, el }) => {
      const readout = root.querySelector(`[data-slot~='${SLIDER_OUTPUT_SLOT}']`);
      if (readout) readout.textContent = (el as HTMLInputElement).value;
    },
  },
});

registerScope(DIALOG_SCOPE, {
  eager: true,
  setup: ({ root, signal }) => {
    const dialog = root as HTMLDialogElement;
    if (!root.hasAttribute(DIALOG_OPEN_MODAL_ATTR)) return;
    if (!dialog.open) dialog.showModal?.();
    dialog.addEventListener("close", () => root.removeAttribute(DIALOG_OPEN_MODAL_ATTR), { once: true, signal });
  },
});

registerScope(TURNSTILE_SCOPE, { eager: true, setup: ({ root, follow }) => mountTurnstile(root, follow) });
