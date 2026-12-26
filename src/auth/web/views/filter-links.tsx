/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Link } from "../../../ui/core/link";

interface AuthFilterLinksProps {
  /** What the links choose between, read by assistive technology. */
  readonly label: string;
  readonly links: readonly { readonly key: string; readonly label: string; readonly href: string }[];
  /** The key of the link the page shows now, or `null` where it shows none of them. */
  readonly current: string | null;
  /** Carried by every link, and by the navigation with `s` appended. */
  readonly dataRef: string;
}

/** Links narrowing an admin listing, the one in force marked current. @internal */
export const AuthFilterLinks: FC<AuthFilterLinksProps> = ({ label, links, current, dataRef }) => (
  <nav aria-label={label} class='flex flex-wrap gap-x-4 gap-y-2 text-sm' data-ref={`${dataRef}s`}>
    {links.map(({ key, label: text, href }) => (
      <Link
        key={key}
        href={href}
        decoration='hover'
        aria-current={key === current ? "page" : undefined}
        class='aria-[current]:font-semibold'
        data-ref={dataRef}>
        {text}
      </Link>
    ))}
  </nav>
);
