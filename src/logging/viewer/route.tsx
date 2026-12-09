/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { renderShell } from "../../app/shell";
import type { AppContext } from "../../context/types";
import { createFragmentResponse } from "../../http/response";
import { isPartial } from "../../render/htmx/htmx-headers";
import { renderToString } from "../../render/jsx/render-to-string";
import { v } from "../../validation/mod";
import type { LogChannel, LogLevel, LogQuery, LogReadResult, LogRecord } from "../types";
import { LOG_LEVELS } from "../types";
import { LOG_TBODY_ID, LogAppendFragment, LogDetailRow, LogTableBody, LogViewerContent } from "./components";
import type { LogViewerLoaderData } from "./types";
import type { LogViewerOptions } from "./types";

const LevelParamSchema = v.picklist(LOG_LEVELS);

function parseLevelParam(raw: string | null): LogLevel | undefined {
  if (raw === null) return undefined;
  const parsed = v.safeParse(LevelParamSchema, raw);
  return parsed.success ? parsed.output : undefined;
}

/** Evaluates `access`, then renders the log page or the HTMX fragment the request asks for, never cacheable. @public */
export async function loadLogViewer<Bindings = Record<string, unknown>>(
  c: AppContext<Bindings>,
  options: LogViewerOptions<Bindings>,
): Promise<Response> {
  // Log rows must not come back off the back button, nor out of a shared cache, once the admin signs out.
  const res = await answerLogViewer(c, options);
  res.headers.set("cache-control", "no-store");
  return res;
}

async function answerLogViewer<Bindings>(c: AppContext<Bindings>, options: LogViewerOptions<Bindings>): Promise<Response> {
  if (options.access !== "allow-unauthenticated" && !(await options.access(c))) {
    return new Response("Forbidden", { status: 403 });
  }
  const basePath = options.basePath ?? "/admin/logs";
  const channel = options.channel(c);

  const detailKey = c.url.searchParams.get("detail");
  if (detailKey) {
    const record = await readDetail(channel, detailKey);
    return renderLogDetailFragment(record, detailKey);
  }

  const level = parseLevelParam(c.url.searchParams.get("level"));
  const q = c.url.searchParams.get("q") || undefined;
  const cursor = c.url.searchParams.get("cursor") || undefined;

  const query: LogQuery = {};
  if (level) query.level = level;
  if (q !== undefined) query.q = q;
  if (cursor !== undefined) query.cursor = cursor;

  const data: LogViewerLoaderData = { rows: [], complete: true, basePath };
  if (level) data.level = level;
  if (q) data.q = q;

  try {
    const result: LogReadResult = await (channel.read?.(query) ?? Promise.resolve({ rows: [], complete: true }));
    data.rows = result.rows;
    data.complete = result.complete;
    if (result.cursor !== undefined) data.cursor = result.cursor;
  } catch {
    // The failure reason stays out of the markup: it can name a binding, key prefix or backend path.
    data.failed = true;
    if (cursor === undefined) {
      data.complete = true;
    } else {
      data.cursor = cursor;
      data.complete = false;
    }
  }

  if (isPartial(c)) {
    return cursor === undefined ? renderLogFragment(data) : renderLogAppendFragment(data);
  }
  return renderShell(c, <LogViewerContent data={data} icon={options.icon} />, {
    mount: "logs",
    page: "logs",
    meta: { title: "Logs", robots: "noindex" },
  });
}

async function renderLogFragment(data: LogViewerLoaderData): Promise<Response> {
  const body = await renderToString(
    <LogTableBody
      id={LOG_TBODY_ID}
      rows={data.rows}
      loadMoreAction={data.basePath}
      level={data.level}
      q={data.q}
      failed={data.failed}
      more={!data.complete && data.cursor !== undefined}
    />,
  );
  return createFragmentResponse(body);
}

async function renderLogAppendFragment(data: LogViewerLoaderData): Promise<Response> {
  const body = await renderToString(<LogAppendFragment data={data} />);
  return createFragmentResponse(body);
}

async function readDetail(channel: LogChannel, key: string): Promise<LogRecord | null | "failed"> {
  try {
    return (await channel.readEntry?.(key)) ?? null;
  } catch {
    return "failed";
  }
}

async function renderLogDetailFragment(record: LogRecord | null | "failed", rowKey: string): Promise<Response> {
  const body = await renderToString(<LogDetailRow record={record} rowKey={rowKey} />);
  return createFragmentResponse(body);
}
