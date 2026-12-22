import { isDevBuildArmed, whenArmed } from "../relax/armed";
// warden-allow code-rules-import-alias — this relax module exports the same name it reads from its strict twin
import { disclosedErrorMessage as discloseNothing } from "./error-page.strict";
import type { RelaxErrorDisclosure } from "./types";

/** The thrown message a development error page discloses, as plain text the page escapes. @internal */
export function discloseThrownMessage(error: Error): string {
  return error.message;
}

/** Discloses the thrown message in a build armed for development, and nothing otherwise. @internal */
export const disclosedErrorMessage: RelaxErrorDisclosure = whenArmed(isDevBuildArmed, discloseThrownMessage, discloseNothing);
