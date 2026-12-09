/** The id of the heading that names the `<dialog>` root `rootId`. @public */
export const deriveTitleId = (rootId: string): string => `${rootId}-title`;

/** The id of the message that describes the `<dialog>` root `rootId`. @public */
export const deriveDescriptionId = (rootId: string): string => `${rootId}-description`;

/** The id of the tab that names the tab panel `panelId`. @public */
export const deriveTabId = (panelId: string): string => `${panelId}-tab`;

/** The id of the invoker that names the popup `popupId`. @public */
export const deriveTriggerId = (popupId: string): string => `${popupId}-trigger`;

/** The name a caller asked for, or nothing at all where they asked for none. @public */
export function createNameAttrs(naming: { label?: string | undefined; labelledby?: string | undefined }): Record<string, string> {
  if (naming.labelledby !== undefined) return { "aria-labelledby": naming.labelledby };
  if (naming.label !== undefined) return { "aria-label": naming.label };
  return {};
}
