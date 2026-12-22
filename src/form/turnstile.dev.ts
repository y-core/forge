import { isDevBuildArmed, whenArmed } from "../relax/armed";
import { isTurnstileTestingSecret } from "./turnstile-testing-secrets";
// warden-allow code-rules-import-alias — this relax module exports the same name it reads from its strict twin
import { admitsTestingSecret as refuseTestingSecret } from "./turnstile.strict";
import type { RelaxTestingSecret } from "./types";

/** Admits a Turnstile testing secret in a build armed for development, and otherwise throws on one as the strict build does. @internal */
export const admitsTestingSecret: RelaxTestingSecret = whenArmed(isDevBuildArmed, isTurnstileTestingSecret, refuseTestingSecret);
