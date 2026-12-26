/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC, JSXNode } from "../../../render/jsx/types";
import { Button } from "../../../ui/core/button";
import { Dialog } from "../../../ui/core/dialog";
import { Form } from "../../../ui/core/form";
import { AUTH_COPY } from "../content";
import type { AuthCsrfHeaderProps } from "./types";

type AuthConfirmProps = AuthCsrfHeaderProps & {
  readonly id: string;
  /** Prefixes the `data-ref` of the opening button, `-open`, and of the submit button, `-submit`. */
  readonly name: string;
  readonly title: string;
  readonly description: JSXNode;
  readonly submit: string;
  readonly action: string;
  readonly csrfToken: string;
  /** Posted with the write as hidden fields. */
  readonly fields?: Readonly<Record<string, string>> | undefined;
  /** The id of the text saying why the write is refused, which disables the opening button and draws no dialog. */
  readonly refusedBy?: string | undefined;
  readonly hx?: Record<string, unknown> | undefined;
};

/** A destructive write behind a native `<dialog>`: the opening button submits nothing, so a browser that cannot open the dialog cannot make the write. @internal */
export const AuthConfirm: FC<AuthConfirmProps> = ({
  id,
  name,
  title,
  description,
  submit,
  action,
  csrfToken,
  csrfHeader,
  csrfField,
  fields = {},
  refusedBy,
  hx,
}) => (
  <>
    <Button
      type='button'
      tone='destructive'
      class='self-start'
      command='show-modal'
      commandfor={id}
      disabled={refusedBy !== undefined}
      aria-describedby={refusedBy}
      data-ref={`${name}-open`}>
      {title}
    </Button>
    {refusedBy === undefined ? (
      <Dialog id={id} titled described alert class='max-w-md'>
        <Dialog.Header>
          <Dialog.Title for={id}>{title}</Dialog.Title>
        </Dialog.Header>
        <Dialog.Content>
          <Dialog.Description for={id}>{description}</Dialog.Description>
        </Dialog.Content>
        <Dialog.Footer>
          <Dialog.Close for={id}>{AUTH_COPY.admin.cancel}</Dialog.Close>
          <Form action={action} csrfToken={csrfToken} csrfHeader={csrfHeader} csrfField={csrfField} {...hx}>
            {Object.entries(fields).map(([field, value]) => (
              <input key={field} type='hidden' name={field} value={value} />
            ))}
            <Button type='submit' tone='destructive' data-ref={`${name}-submit`}>
              {submit}
            </Button>
          </Form>
        </Dialog.Footer>
      </Dialog>
    ) : null}
  </>
);
