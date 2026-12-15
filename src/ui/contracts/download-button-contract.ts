/** The scope name `DownloadButton` stamps and `ui/core/client` registers. @public */
export const DOWNLOAD_BUTTON_SCOPE = "download-button";

/** The attributes a `DownloadButton` carries its file and its two spoken outcomes on. @public */
export const DOWNLOAD_BUTTON_ATTRS = {
  value: "data-download-value",
  filename: "data-download-filename",
  mediaType: "data-download-type",
  started: "data-download-started",
  failed: "data-download-failed",
} as const;
