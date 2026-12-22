/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { Card } from "../../../ui/core/card";
import { Form } from "../../../ui/core/form";
import { cn } from "../../../ui/core/utils/cn";
import { AUTH_COPY } from "../content";
import type { AdminElevateViewProps } from "./types";

const TAKEN_ID = "admin-elevate-reason";

/** The first-admin claim: one explicit confirmation, disabled with its reason once an admin exists. @public */
export const AdminElevateView: FC<AdminElevateViewProps> = ({
  adminCount,
  paths,
  csrfToken,
  csrfHeader,
  csrfField,
  icon: AppIcon,
  class: cls,
  level,
}) => {
  const taken = adminCount > 0;
  const Heading = `h${level ?? 1}` as "h1";
  const copy = AUTH_COPY.admin.elevate;

  return (
    <Card class={cn("mx-auto w-full max-w-md", cls)}>
      <Card.Header>
        <Card.Title>
          <Heading class='text-xl'>{AUTH_COPY.admin.elevateHeading}</Heading>
        </Card.Title>
        <Card.Description>{copy.description}</Card.Description>
      </Card.Header>
      <Card.Content class='flex flex-col gap-6'>
        {taken ? (
          <Alert id={TAKEN_ID} tone='warning' data-ref='elevate-taken'>
            <AppIcon name='alert' class='size-4' />
            <Alert.Title>{copy.closedTitle}</Alert.Title>
            <Alert.Description>{copy.closedReason}</Alert.Description>
          </Alert>
        ) : null}
        <Form action={paths.elevate.submit()} csrfToken={csrfToken} csrfHeader={csrfHeader} csrfField={csrfField} class='flex flex-col gap-2'>
          <input type='hidden' name='confirm' value='yes' />
          <Button type='submit' class='self-start' disabled={taken} data-ref='elevate-submit' aria-describedby={taken ? TAKEN_ID : undefined}>
            {copy.submit}
          </Button>
        </Form>
      </Card.Content>
    </Card>
  );
};
