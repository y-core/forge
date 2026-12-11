// oxlint-disable-next-line import/no-namespace -- `v` is the published valibot namespace every consumer schema reads, and naming each member would fork it
import * as v from "valibot";

/** Result of a validation pass: success carries the parsed data, failure carries human-readable error messages. @public */
export type { ValidationResult } from "../result/types";
/** The valibot namespace — forge's canonical validation entry point. @public */
export { v };
