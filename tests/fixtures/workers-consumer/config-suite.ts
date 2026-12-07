// Reaches `config/types.ts` from a consumer without `exactOptionalPropertyTypes`, directly and through `auth/web`.
import { renderAuthNav } from "@y-core/forge/auth/web";
import { createConfig, createEnvRef } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

export const config = createConfig({ site: { url: createEnvRef("SITE_URL") } }, v.object({ site: v.object({ url: v.string() }) }));
export const nav = renderAuthNav({ signoutPath: "/auth/signout" });
