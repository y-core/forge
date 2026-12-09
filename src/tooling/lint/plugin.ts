// The `.ts` extensions are load-bearing: oxlint loads a plugin through Node's ESM resolver, which
// does not resolve an extensionless specifier.
import { a11yAriaBesideData } from "./rules/a11y-aria-beside-data.ts";
import { a11yHeadingSizeByClass } from "./rules/a11y-heading-size-by-class.ts";
import { a11yLabelAssociation } from "./rules/a11y-label-association.ts";
import { a11yLivePoliteness } from "./rules/a11y-live-politeness.ts";
import { a11yNoAriaReadonlyOnButton } from "./rules/a11y-no-aria-readonly-on-button.ts";
import { a11yOneLiveRegion } from "./rules/a11y-one-live-region.ts";
import { a11yStateAttrsSource } from "./rules/a11y-state-attrs-source.ts";
import { catalogWrongRawInput } from "./rules/catalog-wrong-raw-input.ts";
import { catalogWrongUnboundInput } from "./rules/catalog-wrong-unbound-input.ts";
import { colorThemeNoRawUtility } from "./rules/color-theme-no-raw-utility.ts";
import { colorTokenOnly } from "./rules/color-token-only.ts";
import { controlOneBarrel } from "./rules/control-one-barrel.ts";
import { dataSlotBeforeSpread } from "./rules/data-slot-before-spread.ts";
import { exactMarkupAssertion } from "./rules/exact-markup-assertion.ts";
import { focusRing } from "./rules/focus-ring.ts";
import { formScopeConsistent } from "./rules/form-scope-consistent.ts";
import { iconShapeNoSize } from "./rules/icon-shape-no-size.ts";
import { interactionFilterCollapses } from "./rules/interaction-filter-collapses.ts";
import { interactionFilterGroupRequired } from "./rules/interaction-filter-group-required.ts";
import { interactionFocusVisible } from "./rules/interaction-focus-visible.ts";
import { loaderNoHeaderMutation } from "./rules/loader-no-header-mutation.ts";
import { noInlineStyle } from "./rules/no-inline-style.ts";
import { noNestedCard } from "./rules/no-nested-card.ts";
import { optionalPropUndefined } from "./rules/optional-prop-undefined.ts";
import { peerFromSibling } from "./rules/peer-from-sibling.ts";
import { platformEntryMotion } from "./rules/platform-entry-motion.ts";
import { platformLogicalSpacing } from "./rules/platform-logical-spacing.ts";
import { platformTextBalance } from "./rules/platform-text-balance.ts";
import { platformTextPretty } from "./rules/platform-text-pretty.ts";
import { reducedMotion } from "./rules/reduced-motion.ts";
import { spacingScaleOnly } from "./rules/spacing-scale-only.ts";
import { sqlDeleteAuthorized } from "./rules/sql-delete-authorized.ts";
import { sqlExplicitTransaction } from "./rules/sql-explicit-transaction.ts";
import { sqlInLoop } from "./rules/sql-in-loop.ts";
import { sqlTagCalledDirectly } from "./rules/sql-tag-called-directly.ts";
import { suiteNesting } from "./rules/suite-nesting.ts";
import { suppressionNeedsReason } from "./rules/suppression-needs-reason.ts";
import { typeImportExternal } from "./rules/type-import-external.ts";
import { typeImportSeparation } from "./rules/type-import-separation.ts";
import { vouchedMessageEnvKey } from "./rules/vouched-message-env-key.ts";
import type { ForgeLintPlugin } from "./types.ts";

/** forge's rules, loaded by naming `@y-core/forge/tooling/lint/plugin` in `jsPlugins`. @public */
export const lintPlugin: ForgeLintPlugin = {
  meta: { name: "forge" },
  rules: {
    "a11y-aria-beside-data": a11yAriaBesideData,
    "a11y-heading-size-by-class": a11yHeadingSizeByClass,
    "a11y-label-association": a11yLabelAssociation,
    "a11y-live-politeness": a11yLivePoliteness,
    "a11y-no-aria-readonly-on-button": a11yNoAriaReadonlyOnButton,
    "a11y-one-live-region": a11yOneLiveRegion,
    "a11y-state-attrs-source": a11yStateAttrsSource,
    "catalog-wrong-raw-input": catalogWrongRawInput,
    "catalog-wrong-unbound-input": catalogWrongUnboundInput,
    "color-theme-no-raw-utility": colorThemeNoRawUtility,
    "color-token-only": colorTokenOnly,
    "control-one-barrel": controlOneBarrel,
    "data-slot-before-spread": dataSlotBeforeSpread,
    "exact-markup-assertion": exactMarkupAssertion,
    "focus-ring": focusRing,
    "form-scope-consistent": formScopeConsistent,
    "icon-shape-no-size": iconShapeNoSize,
    "interaction-filter-collapses": interactionFilterCollapses,
    "interaction-filter-group-required": interactionFilterGroupRequired,
    "interaction-focus-visible": interactionFocusVisible,
    "loader-no-header-mutation": loaderNoHeaderMutation,
    "no-inline-style": noInlineStyle,
    "no-nested-card": noNestedCard,
    "optional-prop-undefined": optionalPropUndefined,
    "peer-from-sibling": peerFromSibling,
    "platform-entry-motion": platformEntryMotion,
    "platform-logical-spacing": platformLogicalSpacing,
    "platform-text-balance": platformTextBalance,
    "platform-text-pretty": platformTextPretty,
    "reduced-motion": reducedMotion,
    "spacing-scale-only": spacingScaleOnly,
    "sql-delete-authorized": sqlDeleteAuthorized,
    "sql-explicit-transaction": sqlExplicitTransaction,
    "sql-in-loop": sqlInLoop,
    "sql-tag-called-directly": sqlTagCalledDirectly,
    "suite-nesting": suiteNesting,
    "suppression-needs-reason": suppressionNeedsReason,
    "type-import-external": typeImportExternal,
    "type-import-separation": typeImportSeparation,
    "vouched-message-env-key": vouchedMessageEnvKey,
  },
};

export default lintPlugin;
