/* dead-code-allow: unreachable-file — dev-bundle.test.ts bundles it by path */
// The strict mail transport, reached through its barrel and used, so a bundle shows what it pulls in.
import { createMailChannelsTransport } from "../../../src/services/mail/mod";

const transport = createMailChannelsTransport({ apiKey: "key", from: "app@example.com" });

export default {
  fetch: async (): Promise<Response> => {
    const sent = await transport.send({ to: ["user@example.com"], subject: "Hello", text: "Hello" });
    return new Response(null, { status: sent.ok ? 204 : 502 });
  },
};
