// The stub provider is reached over `SELF`: a fetch of the Worker's own origin leaves workerd through the dev loopback,
// which follows a redirect itself, so the transport's `redirect: "manual"` would never be seen.
import { createMailChannelsTransport } from "../../../src/services/mail/mailchannels";

interface Env {
  SELF: { fetch(input: string, init: RequestInit): Promise<Response> };
}

const MESSAGE = { to: ["alice@example.com"], subject: "Fixture", text: "Fixture body." };

function answerStub(status: number): Response {
  return new Response(null, { status, headers: status >= 300 && status < 400 ? { location: "https://elsewhere.example.test/" } : {} });
}

async function sendThroughStub(env: Env, url: URL, status: string): Promise<Response> {
  const transport = createMailChannelsTransport(
    { apiKey: "fixture-key", from: "sender@example.com", apiUrl: `${url.origin}/stub/send/${status}` },
    { fetch: (input, init) => env.SELF.fetch(input, init) },
  );
  const result = await transport.send(MESSAGE);
  return Response.json(result.ok ? { ok: true } : { ok: false, failure: result.error.failure, status: result.error.status });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const [, route, action, status] = url.pathname.split("/");
    if (route === "stub" && action === "send" && status) return answerStub(Number(status));
    if (route === "send" && action) return sendThroughStub(env, url, action);
    return new Response("not found", { status: 404 });
  },
};
