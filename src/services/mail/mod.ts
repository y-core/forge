export { createMailChannelsConfigSchema } from "./config";
export { sendMailToEach } from "./each";
export { MailBatchError, MailDeliveryError } from "./errors";
export { createCloudflareEmailTransport } from "./cloudflare";
export { MAILCHANNELS_API_URL, createMailChannelsTransport } from "./mailchannels";
export { MAIL_LIMITS } from "./message";
export type {
  CloudflareEmailAddress,
  CloudflareEmailMessage,
  CloudflareEmailTransportOptions,
  MailAddress,
  MailAttachment,
  MailBatchFailure,
  MailChannelsConfig,
  MailChannelsEnvConfig,
  MailChannelsTransportOptions,
  MailDeliveryErrorDetails,
  MailFailure,
  MailFetch,
  MailLimits,
  MailMessage,
  MailProvider,
  MailReceipt,
  MailResult,
  MailSendOptions,
  MailTransport,
  SendEmailBinding,
} from "./types";
