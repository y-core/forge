/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";

interface AuthTimestampProps {
  readonly at: number;
  readonly "data-ref"?: string | undefined;
}

/** One stored epoch millisecond as the instant a `<time>` carries in `datetime`, and the UTC date and minute its text reads. @internal */
export function authMoment(at: number): { readonly datetime: string; readonly date: string; readonly time: string } {
  const datetime = new Date(at).toISOString();
  return { datetime, date: datetime.slice(0, 10), time: datetime.slice(11, 16) };
}

/** One stored epoch millisecond as a UTC date, machine-readable in the attribute and readable in the text. @internal */
export const AuthTimestamp: FC<AuthTimestampProps> = ({ at, "data-ref": ref }) => {
  const { datetime, date } = authMoment(at);
  return (
    <time data-ref={ref} datetime={datetime} class='tabular-nums'>
      {date}
    </time>
  );
};
