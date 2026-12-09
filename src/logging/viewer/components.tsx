/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { createHxAttrs } from "../../render/htmx/htmx-attrs";
import { createOobSwapAttrs, SWAP } from "../../render/htmx/htmx-patterns";
import type { FC } from "../../render/jsx/types";
import { ANNOUNCE_FAILURE_ATTR } from "../../ui/contracts/announcer-contract";
import type { Tone } from "../../ui/contracts/types";
import { Alert } from "../../ui/core/alert";
import { Badge } from "../../ui/core/badge";
import { Button } from "../../ui/core/button";
import { Card } from "../../ui/core/card";
import { FormField } from "../../ui/core/field-layout";
import { Input } from "../../ui/core/input";
import { ScrollArea } from "../../ui/core/scroll-area";
import { Select } from "../../ui/core/select";
import { Skeleton } from "../../ui/core/skeleton";
import type { ForgeIcon } from "../../ui/core/types";
import type { LogLevel, LogRecord, LogRow } from "../types";
import type { LogViewerLoaderData } from "./types";

/** Stable id of the log table tbody, which the partial's `outerHTML` swap targets. @internal */
export const LOG_TBODY_ID = "log-tbody";

/** Stable id of the load-more row, which the append fragment replaces out of band. @internal */
export const LOG_LOAD_MORE_ID = "log-load-more";

const LOG_COLUMNS = 5;

function detailRowId(key: string): string {
  // A log key's `|`, `:` and `.` are legal in an HTML id but meaningful in the selector `hx-target` parses.
  return `log-detail-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

const LEVEL_TONE: Readonly<Record<LogLevel, Tone>> = { debug: "neutral", info: "info", warn: "warning", error: "destructive" };

interface LogFailureAlertProps {
  title: string;
  description: string;
  class: string;
}

const LogFailureAlert: FC<LogFailureAlertProps> = ({ title, description, class: cls, children }) => (
  <Alert tone='destructive' class={cls} {...{ [ANNOUNCE_FAILURE_ATTR]: `${title}. ${description}` }}>
    <Alert.Title>{title}</Alert.Title>
    <Alert.Description>{description}</Alert.Description>
    {children}
  </Alert>
);

/** Badge for a log level. @internal */
export const LogLevelBadge: FC<{ level: LogLevel }> = ({ level }) => (
  <Badge tone={LEVEL_TONE[level]} appearance={level === "debug" ? "outline" : "soft"}>
    {level}
  </Badge>
);

function filteredHref(basePath: string, level?: string, q?: string): string {
  const params = new URLSearchParams();
  if (level) params.set("level", level);
  if (q) params.set("q", q);
  const query = params.toString();
  return query ? `${basePath}?${query}` : basePath;
}

function nextPageHref(basePath: string, cursor: string, level?: string, q?: string): string {
  const params = new URLSearchParams({ cursor });
  if (level) params.set("level", level);
  if (q) params.set("q", q);
  return `${basePath}?${params.toString()}`;
}

interface LogFilterBarProps {
  level?: string | undefined;
  q?: string | undefined;
  targetId: string;
  formAction: string;
  icon: ForgeIcon<"chevron-down">;
}

/** Filter form for the log viewer — level selector, text search, and HTMX-powered submit. @internal */
export const LogFilterBar: FC<LogFilterBarProps> = ({ level, q, targetId, formAction, icon }) => (
  <form
    class='flex flex-wrap items-end gap-2 sm:flex-nowrap'
    {...createHxAttrs({
      get: formAction,
      target: `#${targetId}`,
      swap: SWAP.outerHtml,
      pushUrl: "true",
      indicator: `#${targetId}`,
      disable: "find button[type='submit']",
    })}>
    <FormField class='min-w-xs flex-1'>
      <FormField.Label name='q'>Search</FormField.Label>
      <Input name='q' type='search' placeholder='message, prefix, requestId…' value={q ?? ""} field={{ name: "q" }} />
    </FormField>
    <FormField class='max-w-xs flex-1'>
      <FormField.Label name='level'>Level</FormField.Label>
      <Select name='level' field={{ name: "level" }} icon={icon}>
        <Select.Option value='' selected={!level}>
          All
        </Select.Option>
        <Select.Option value='debug' selected={level === "debug"}>
          debug
        </Select.Option>
        <Select.Option value='info' selected={level === "info"}>
          info
        </Select.Option>
        <Select.Option value='warn' selected={level === "warn"}>
          warn
        </Select.Option>
        <Select.Option value='error' selected={level === "error"}>
          error
        </Select.Option>
      </Select>
    </FormField>
    <Button type='submit' tone='primary' size='sm'>
      Filter
    </Button>
  </form>
);

interface LogTableProps {
  rows: LogRow[];
  cursor?: string | undefined;
  complete: boolean;
  loadMoreAction: string;
  tbodyId?: string | undefined;
  level?: string | undefined;
  q?: string | undefined;
  failed?: boolean | undefined;
}

/** The log table — header, body, and the load-more row in a `<tfoot>`. @internal */
export const LogTable: FC<LogTableProps> = ({ rows, cursor, complete, loadMoreAction, tbodyId, level, q, failed }) => (
  <table class='w-full border-collapse text-sm'>
    <thead>
      <tr class='border-b border-border text-start text-xs font-semibold tracking-wide text-muted-foreground uppercase'>
        <th class='py-2 ps-4 pe-4 whitespace-nowrap'>Timestamp</th>
        <th class='py-2 pe-4'>Level</th>
        <th class='py-2 pe-4'>Prefix</th>
        <th class='max-w-xs py-2 pe-4'>Message</th>
        <th class='py-2 pe-4'>Request ID</th>
      </tr>
    </thead>
    <LogTableBody
      id={tbodyId}
      rows={rows}
      loadMoreAction={loadMoreAction}
      level={level}
      q={q}
      failed={failed}
      more={!complete && cursor !== undefined}
    />
    <tfoot>
      <LogLoadMoreRow cursor={cursor} complete={complete} loadMoreAction={loadMoreAction} level={level} q={q} />
    </tfoot>
  </table>
);

interface LogLoadMoreRowProps {
  cursor?: string | undefined;
  complete: boolean;
  loadMoreAction: string;
  level?: string | undefined;
  q?: string | undefined;
  failed?: boolean | undefined;
  "hx-swap-oob"?: string | undefined;
}

/** The load-more control as a `<tfoot>` `<tr>`; a non-`<tr>` sibling of the appended rows is hoisted away by the HTML fragment parse. @internal */
export const LogLoadMoreRow: FC<LogLoadMoreRowProps> = ({ cursor, complete, loadMoreAction, level, q, failed, "hx-swap-oob": oob }) => (
  <tr id={LOG_LOAD_MORE_ID} hx-swap-oob={oob}>
    <td colspan={LOG_COLUMNS} class='px-4 py-2 text-center'>
      {failed ? (
        <LogFailureAlert
          title='Could not load the next page'
          description='The channel did not answer. The entries already loaded are unaffected.'
          class='mb-2 text-start'
        />
      ) : null}
      {!complete && cursor ? (
        <Button
          tone='neutral'
          appearance='ghost'
          size='sm'
          {...createHxAttrs({
            get: nextPageHref(loadMoreAction, cursor, level, q),
            target: `#${LOG_TBODY_ID}`,
            swap: SWAP.beforeEnd,
            indicator: "this",
            disable: "this",
          })}>
          {failed ? "Try again" : "Load more"}
        </Button>
      ) : null}
    </td>
  </tr>
);

interface LogRowsProps {
  rows: LogRow[];
  loadMoreAction: string;
}

/** One page of log rows, as a bare `<tr>` sequence — each data row followed by its own detail row. @internal */
export const LogRows: FC<LogRowsProps> = ({ rows, loadMoreAction }) => (
  <>
    {rows.map((row) => (
      <LogRowPair key={row.key} row={row} loadMoreAction={loadMoreAction} />
    ))}
  </>
);

const LogRowPair: FC<{ row: LogRow; loadMoreAction: string }> = ({ row, loadMoreAction }) => {
  const detailId = detailRowId(row.key);
  return (
    <>
      <tr class='border-b border-border hover:bg-accent'>
        <td class='py-2 ps-4 pe-4 font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums'>{row.timestamp}</td>
        <td class='py-2 pe-4'>
          <LogLevelBadge level={row.level} />
        </td>
        <td class='py-2 pe-4 font-mono text-xs text-muted-foreground'>{row.prefix}</td>
        <td class='max-w-xs truncate py-2 pe-4 text-foreground'>
          <Button
            tone='neutral'
            appearance='ghost'
            size='sm'
            aria-controls={detailId}
            {...createHxAttrs({
              get: `${loadMoreAction}?detail=${encodeURIComponent(row.key)}`,
              target: `#${detailId}`,
              swap: SWAP.outerHtml,
              indicator: `#${detailId}`,
              disable: "this",
            })}>
            {row.message}
          </Button>
        </td>
        <td class='py-2 pe-4 font-mono text-xs text-muted-foreground'>{row.requestId ?? "—"}</td>
      </tr>
      <tr id={detailId} class='hidden border-b border-border [&.htmx-request]:table-row'>
        <td colspan={LOG_COLUMNS} class='px-4 py-2'>
          <span class='sr-only'>Loading log entry detail…</span>
          <Skeleton class='h-4 w-full' />
        </td>
      </tr>
    </>
  );
};

interface LogTableBodyProps {
  rows: LogRow[];
  loadMoreAction: string;
  id?: string | undefined;
  level?: string | undefined;
  q?: string | undefined;
  failed?: boolean | undefined;
  /** Whether a further page exists. */
  more?: boolean | undefined;
}

/** `<tbody>` fragment carrying the empty and error states — returned standalone for HTMX partial swaps. @internal */
export const LogTableBody: FC<LogTableBodyProps> = ({ id, rows, loadMoreAction, level, q, failed, more }) => (
  <tbody id={id}>
    {failed ? <LogErrorRow level={level} q={q} retryAction={loadMoreAction} /> : null}
    {!failed && rows.length === 0 ? <LogEmptyRow level={level} q={q} clearAction={loadMoreAction} more={more} /> : null}
    <LogRows rows={rows} loadMoreAction={loadMoreAction} />
  </tbody>
);

function emptyMessage(filtered: boolean, more: boolean): string {
  if (!filtered) return "No log entries have been recorded yet.";
  // Filtering is per page, so an empty filtered page with more to come is not an empty result.
  return more
    ? "No log entries match these filters on this page. Load more to keep searching."
    : "No log entries match these filters — the stream itself may not be empty.";
}

const LogEmptyRow: FC<{ level?: string | undefined; q?: string | undefined; clearAction: string; more?: boolean | undefined }> = ({
  level,
  q,
  clearAction,
  more,
}) => {
  const filtered = Boolean(level) || Boolean(q);
  return (
    <tr>
      <td colspan={LOG_COLUMNS} class='px-4 py-4 text-center'>
        <div class='flex flex-col items-center gap-2'>
          <span class='text-sm text-muted-foreground'>{emptyMessage(filtered, more === true)}</span>
          {filtered ? (
            <Button
              tone='neutral'
              appearance='outline'
              size='sm'
              {...createHxAttrs({
                get: clearAction,
                target: `#${LOG_TBODY_ID}`,
                swap: SWAP.outerHtml,
                pushUrl: clearAction,
                indicator: "this",
                disable: "this",
              })}>
              Clear filters
            </Button>
          ) : null}
        </div>
      </td>
    </tr>
  );
};

const LogErrorRow: FC<{ level?: string | undefined; q?: string | undefined; retryAction: string }> = ({ level, q, retryAction }) => (
  <tr>
    <td colspan={LOG_COLUMNS} class='px-4 py-4'>
      <LogFailureAlert
        title='Could not read the log stream'
        description='The channel did not answer. Entries already loaded are still shown below.'
        class='flex flex-col items-start gap-2'>
        <Button
          tone='neutral'
          appearance='outline'
          size='sm'
          {...createHxAttrs({
            get: filteredHref(retryAction, level, q),
            target: `#${LOG_TBODY_ID}`,
            swap: SWAP.outerHtml,
            indicator: "this",
            disable: "this",
          })}>
          Retry
        </Button>
      </LogFailureAlert>
    </td>
  </tr>
);

/** The append fragment — the next page of rows, plus the load-more row carrying its new cursor out of band. @internal */
export const LogAppendFragment: FC<{ data: LogViewerLoaderData }> = ({ data }) => (
  <>
    <LogRows rows={data.rows} loadMoreAction={data.basePath} />
    <LogLoadMoreRow
      cursor={data.cursor}
      complete={data.complete}
      loadMoreAction={data.basePath}
      level={data.level}
      q={data.q}
      failed={data.failed}
      {...createOobSwapAttrs({ selector: `#${LOG_LOAD_MORE_ID}` })}
    />
  </>
);

/** Expanded detail row — the full stored record as pretty-printed JSON. @internal */
export const LogDetailRow: FC<{ record: LogRecord | null | "failed"; rowKey: string }> = ({ record, rowKey }) => (
  <tr id={detailRowId(rowKey)} class='border-b border-border'>
    <td colspan={LOG_COLUMNS} class='px-4 py-2'>
      {record === "failed" ? (
        <span class='text-sm text-muted-foreground'>Could not read this log entry.</span>
      ) : record === null ? (
        <span class='text-sm text-muted-foreground'>Log entry not found or expired.</span>
      ) : (
        <pre class='max-w-2xl overflow-x-auto rounded-box bg-muted p-2 font-mono text-xs break-all whitespace-pre-wrap text-foreground'>
          {JSON.stringify(record, null, 2)}
        </pre>
      )}
    </td>
  </tr>
);

/** Full log viewer content — heading, filter bar, and the bounded table. @internal */
export const LogViewerContent: FC<{ data: LogViewerLoaderData; icon: ForgeIcon<"chevron-down"> }> = ({ data, icon }) => (
  // Only a definite shell height bounds a flex column, and only the consumer's layout can set one:
  // `data-fill-viewport` is the handle it switches on.
  <div data-fill-viewport class='mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col gap-4 px-6 py-10 lg:px-10'>
    <h1 class='text-2xl font-semibold tracking-tight text-balance text-foreground'>Request Log</h1>
    <LogFilterBar level={data.level} q={data.q} targetId={LOG_TBODY_ID} formAction={data.basePath} icon={icon} />
    <Card class='min-h-0 flex-1'>
      <Card.Content class='flex min-h-0 flex-1 flex-col p-0'>
        <ScrollArea class='flex max-h-dvh min-h-0 flex-1 flex-col'>
          <ScrollArea.Viewport label='Log entries' class='min-h-0 flex-1'>
            <LogTable
              rows={data.rows}
              cursor={data.cursor}
              complete={data.complete}
              loadMoreAction={data.basePath}
              tbodyId={LOG_TBODY_ID}
              level={data.level}
              q={data.q}
              failed={data.failed}
            />
          </ScrollArea.Viewport>
        </ScrollArea>
      </Card.Content>
    </Card>
  </div>
);
