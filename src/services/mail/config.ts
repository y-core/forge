import { createRequiredGroup } from "../../config/config";
import { v } from "../../validation/validation";
import { MAILCHANNELS_API_URL } from "./mailchannels";
import type { MailChannelsEnvConfig } from "./types";

/** Builds the required config group for MailChannels — `apiKey`, `from` and `apiUrl` (defaulted) — where an empty env value counts as missing. @public */
export function createMailChannelsConfigSchema(
  options: { apiKey?: v.GenericSchema<unknown, string> } = {},
): v.GenericSchema<unknown, MailChannelsEnvConfig> {
  return createRequiredGroup(
    {
      apiKey: options.apiKey ?? v.pipe(v.string(), v.minLength(1)),
      apiUrl: v.pipe(
        v.string(),
        v.url(),
        v.startsWith("https://", "MailChannels apiUrl must be an https:// URL, because each request carries the API key."),
      ),
      from: v.pipe(v.string(), v.email()),
    },
    { defaults: { apiUrl: MAILCHANNELS_API_URL } },
  );
}
