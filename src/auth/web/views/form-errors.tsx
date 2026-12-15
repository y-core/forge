/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { deriveFieldId } from "../../../ui/core/field";
import { Link } from "../../../ui/core/link";
import { AUTH_COPY } from "../content";
import type { AuthFieldRefusal, AuthFormErrorsProps } from "./types";

/** The destructive alerts above a journey form: the attempt's refusal, and a summary linking each refused field its inline error sits beside. @internal */
export const AuthFormErrors: FC<AuthFormErrorsProps> = ({ title, error, fields, icon: AppIcon }) => {
  const refused = fields.filter((field): field is AuthFieldRefusal & { message: string } => field.message !== undefined);
  return (
    <>
      {error === undefined ? null : (
        <Alert tone='destructive'>
          <AppIcon name='alert' class='size-4' />
          <Alert.Title>{title}</Alert.Title>
          <Alert.Description>{error}</Alert.Description>
        </Alert>
      )}
      {refused.length === 0 ? null : (
        <Alert tone='destructive' data-ref='auth-error-summary'>
          <AppIcon name='alert' class='size-4' />
          <Alert.Title>{AUTH_COPY.formErrors.problems(refused.length)}</Alert.Title>
          <Alert.Description>
            <ul class='flex flex-col gap-1'>
              {refused.map((field) => (
                <li key={field.name}>
                  <Link href={`#${deriveFieldId(field.name)}`}>{field.message}</Link>
                </li>
              ))}
            </ul>
          </Alert.Description>
        </Alert>
      )}
    </>
  );
};
