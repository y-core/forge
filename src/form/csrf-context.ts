import { createContextVar } from "../context/accessor";

const CSRF_FIELD_KEY = "csrfField";
const CSRF_HEADER_KEY = "csrfHeader";

/** Typed accessor for the form field the CSRF policy took this request's token from. @public */
export const csrfFieldCtx = createContextVar<string>(CSRF_FIELD_KEY);
/** Typed accessor for the header name the CSRF policy checks this request's token on. @public */
export const csrfHeaderCtx = createContextVar<string>(CSRF_HEADER_KEY);
