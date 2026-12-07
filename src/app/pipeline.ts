import type { AppContext } from "../context/types";
import { TURNSTILE_FIELD_DEFAULT } from "../form/constants";
import { csrfFieldCtx } from "../form/csrf-context";
import { isFormCapConflict, parseFormData } from "../form/parse-form-data";
import { convertFormToObject } from "../form/to-object";
import { verifyTurnstile } from "../form/turnstile";
import type { ParseFormDataOptions, ReadonlyFormData, TurnstileResult, TurnstileVerifyOptions } from "../form/types";
import { createFragmentResponse } from "../http/response";
import { createLogger } from "../logging/logger";
import { loggerFor } from "../logging/request-logger";
import { renderError, renderValidationErrors } from "../render/htmx/fragment";
import { err, ok } from "../result/result";
import { rateLimitCheck } from "../security/rate-limit";
import { describeValidationField, describeValidationIssue } from "../validation/format-issues";
import { v } from "../validation/validation";
import { readTurnstileKey, turnstileVerifyOptions } from "./turnstile";
import type { SubmissionPipeline, SubmissionPipelineDefinition } from "./types";

const fallbackLogger = createLogger("pipeline");

/** The pipeline's own option names — the one list both the type and `definePage`'s guard read. @internal */
export const PIPELINE_ONLY_KEYS = ["rateLimit", "turnstile", "onBotDetected", "onValidationError", "maxBytes"] as const;

/** The one refusal this pipeline renders for a body it will not accept. */
function refuseSubmission(messages: readonly string[]): Response {
  return createFragmentResponse(renderValidationErrors(messages), 422);
}

/** The first field a schema declares, or `undefined` for a schema that declares none. @internal */
export function firstDeclaredField(schema: v.GenericSchema): string | undefined {
  const { entries } = schema as { entries?: Record<string, unknown> };
  return entries === undefined ? undefined : Object.keys(entries)[0];
}

/** Verifies a submission's Turnstile token, logging the reason a refused one carries. @internal */
export async function screenTurnstile<Bindings>(
  c: AppContext<Bindings>,
  formData: ReadonlyFormData,
  secretKey: string,
  options: Omit<TurnstileVerifyOptions, "tokenField"> & { readonly tokenField: string },
): Promise<TurnstileResult> {
  // Signal first, so a route that resolves its own still wins.
  const verification = await verifyTurnstile(formData, secretKey, { signal: c.request.signal, ...options });
  if (!verification.ok) {
    const refusal = verification.error;
    // The refusal is deliberately a validation refusal naming the first declared field, so this
    // line is the only thing separating an unpassable CAPTCHA from a wrong first field.
    loggerFor(c, "pipeline", fallbackLogger).warn("Submission refused by a bot guard", { refusedBy: "turnstile", refusal });
  }
  return verification;
}

/** The pattern Turnstile holds a widget's `data-action` to. */
const TURNSTILE_ACTION_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/** Throws naming `owner` unless `action` is a value Turnstile accepts as a widget's `data-action`. */
function assertTurnstileAction(action: unknown, owner: string): void {
  if (typeof action === "string" && TURNSTILE_ACTION_PATTERN.test(action)) return;
  const stated = action === undefined ? "none was given" : `got ${JSON.stringify(action)}`;
  throw new Error(
    `${owner}: \`turnstile.action\` must be 1 to 32 letters, digits, "-" or "_" — the value the form's widget renders as data-action; ${stated}.`,
  );
}

/** Builds the read → guard → validate sequence both mutation builders run before their own terminal step; `owner` names the route in a build error. @internal */
export function createSubmissionPipeline<
  S extends v.GenericSchema,
  Bindings = Record<string, unknown>,
  Params extends Record<string, string | undefined> = Record<string, string | undefined>,
  ConfigData = unknown,
>(def: SubmissionPipelineDefinition<S, Bindings, Params, ConfigData>, owner: string): SubmissionPipeline<S, Bindings, Params, ConfigData> {
  if (def.turnstile !== undefined) assertTurnstileAction(def.turnstile.action, owner);
  const rateLimitChecks = def.rateLimit === undefined ? [] : [def.rateLimit].flat().map((options) => rateLimitCheck(options));
  const parseOptions: ParseFormDataOptions = def.maxBytes !== undefined ? { maxBytes: def.maxBytes } : {};
  const turnstileField = def.turnstile ? (def.turnstile.tokenField ?? TURNSTILE_FIELD_DEFAULT) : undefined;
  const declaredDrops = turnstileField === undefined ? [] : [turnstileField];
  // `abortEarly` holds a refusal to one issue, so neither issue count nor response length is
  // something a submission can steer.
  const parseConfig: v.Config<v.InferIssue<S>> = { abortEarly: true };
  // A tripped guard must answer in the shape of a validation refusal, naming a field the schema
  // declares, so a bot cannot read the guard off the response.
  const declaredField = firstDeclaredField(def.schema);
  const guardRefusalMessage = describeValidationField(declaredField === undefined ? [] : [declaredField]);

  return async (c, config) => {
    let formData: ReadonlyFormData;
    try {
      formData = await parseFormData(c, parseOptions);
    } catch (thrown) {
      // Rethrown to the error boundary: a 400 fragment would hide a misconfiguration no submission can fix.
      if (isFormCapConflict(thrown)) throw thrown;
      if ((thrown as { status?: number }).status === 413) {
        return err(createFragmentResponse(renderError("The submitted form is too large. Please reduce its size and try again."), 413));
      }
      return err(createFragmentResponse(renderError("Unable to process the form data. Please try again."), 400));
    }

    for (const check of rateLimitChecks) {
      const refusal = await check(c);
      if (refusal !== undefined) return err(refusal);
    }

    if (def.turnstile !== undefined && turnstileField !== undefined) {
      const { action, expectedHostname, secretKey: secretKeyOverride } = def.turnstile;
      const secretKey = await readTurnstileKey(c, "secretKey", secretKeyOverride && (() => secretKeyOverride(c, config)));
      const verify = turnstileVerifyOptions(c, {
        ...def.turnstile.verify?.(c, config),
        expectedHostname: expectedHostname === undefined ? c.url.hostname : expectedHostname(c, config),
        expectedAction: action,
      });
      const verification = await screenTurnstile(c, formData, secretKey, { ...verify, tokenField: turnstileField });
      if (!verification.ok) {
        return err(
          def.onBotDetected
            ? await def.onBotDetected({ guard: "turnstile", reason: verification.error }, c)
            : refuseSubmission([guardRefusalMessage]),
        );
      }
    }

    const csrfField = csrfFieldCtx.getOptional(c);
    const drop = new Set(csrfField === undefined ? declaredDrops : [...declaredDrops, csrfField]);

    const parsed = v.safeParse(def.schema, convertFormToObject(formData, { drop }), parseConfig);
    if (!parsed.success) {
      if (def.onValidationError) return err(await def.onValidationError(parsed.issues, c));
      return err(refuseSubmission(parsed.issues.map(describeValidationIssue)));
    }

    return ok(parsed.output);
  };
}
