/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Link } from "../../../ui/core/link";
import { Separator } from "../../../ui/core/separator";
import type { AuthFactorKind } from "../../types";
import { AUTH_COPY } from "../content";
import { AuthViewFrame } from "./layout";
import type { AccountHomeViewProps } from "./types";

interface AccountHomeRow {
  readonly label: string;
  readonly href: (paths: AccountHomeViewProps["paths"]) => string;
  readonly kind?: AuthFactorKind;
}

const ACCOUNT_HOME_ROWS: readonly AccountHomeRow[] = [
  { label: AUTH_COPY.accountHome.rows.factors, href: (paths) => paths.factors() },
  { label: AUTH_COPY.accountHome.rows.passkeys, href: (paths) => paths.passkeys(), kind: "passkey" },
  { label: AUTH_COPY.accountHome.rows.totp, href: (paths) => paths.totp(), kind: "totp-app" },
  { label: AUTH_COPY.accountHome.rows.recoveryCodes, href: (paths) => paths.recoveryCodes(), kind: "recovery-code" },
  { label: AUTH_COPY.accountHome.rows.sessions, href: (paths) => paths.sessions() },
  { label: AUTH_COPY.accountHome.rows.activity, href: (paths) => paths.activity() },
  { label: AUTH_COPY.accountHome.rows.emailChange, href: (paths) => paths.emailChange() },
];

/** The account home: who is signed in, then a row per account page, each opening it; the way back to the app is in the top bar. @public */
export const AccountHomeView: FC<AccountHomeViewProps> = ({ email, paths, offered, adminPath, icon: AppIcon, class: cls, level, topBar }) => {
  const own = ACCOUNT_HOME_ROWS.filter((row) => row.kind === undefined || offered.includes(row.kind));
  const rows = [
    ...own.map((row) => ({ label: row.label, href: row.href(paths) })),
    ...(adminPath === undefined ? [] : [{ label: AUTH_COPY.accountHome.rows.administration, href: adminPath }]),
  ];
  return (
    <AuthViewFrame
      class={cls}
      level={level}
      topBar={topBar}
      heading={AUTH_COPY.accountHome.heading}
      description={AUTH_COPY.accountHome.description(email)}>
      <nav aria-label={AUTH_COPY.accountHome.nav}>
        <ul data-ref='account-hub' class='flex flex-col'>
          {rows.map((row, index) => (
            <li key={row.label}>
              {index === 0 ? null : <Separator />}
              <Link
                href={row.href}
                tone='neutral'
                decoration='plain'
                data-ref='account-hub-row'
                class='flex min-h-12 items-center justify-between gap-4 text-sm font-medium'>
                {row.label}
                <AppIcon name='chevron-right' class='size-4 text-muted-foreground' />
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </AuthViewFrame>
  );
};
