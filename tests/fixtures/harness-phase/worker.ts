// Answers the vars it was served with, so a spec reads which `wrangler.jsonc` block reached it.
interface Env {
  PHASE: string;
  TEST_ONLY?: string;
}

export default {
  fetch(_request: Request, env: Env): Response {
    return Response.json({ phase: env.PHASE, testOnly: env.TEST_ONLY ?? null });
  },
};
