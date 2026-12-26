/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { AUTH_COPY } from "../content";

interface AuthTimestampProps {
  readonly at: number;
  readonly "data-ref"?: string | undefined;
}

function authMoment(at: number): { readonly datetime: string; readonly date: string; readonly time: string } {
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

/** One stored epoch millisecond as a UTC date over its minute. @internal */
export const AuthMoment: FC<AuthTimestampProps> = ({ at, "data-ref": ref }) => {
  const { datetime, date, time } = authMoment(at);
  return (
    <time data-ref={ref} datetime={datetime} class='flex flex-col text-sm whitespace-nowrap tabular-nums'>
      <span class='text-foreground'>{date}</span>
      <span class='text-muted-foreground'>{AUTH_COPY.activity.time(time)}</span>
    </time>
  );
};
