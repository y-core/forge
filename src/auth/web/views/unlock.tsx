/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Button } from "../../../ui/core/button";
import { Card } from "../../../ui/core/card";
import { Form } from "../../../ui/core/form";
import { Link } from "../../../ui/core/link";
import { cn } from "../../../ui/core/utils/cn";
import type { UnlockViewProps } from "./types";

/** The page an emailed-code unlock link opens: one button that spends it, or the refusal when it cannot be used. @public */
export const UnlockView: FC<UnlockViewProps> = ({ submitPath, signinPath, csrfToken, csrfHeader, token, icon: AppIcon, class: cls, level }) => {
  const Heading = `h${level ?? 1}` as "h1";
  return (
    <Card class={cn("mx-auto w-full max-w-md", cls)}>
      <Card.Header>
        <Card.Title>
          <Heading class='text-xl'>Unlock sign-in codes</Heading>
        </Card.Title>
        {token === null ? null : (
          <Card.Description>
            Too many wrong codes were entered for your account, so we stopped sending sign-in codes. Unlocking lets you ask for a new one. It does
            not sign you in.
          </Card.Description>
        )}
      </Card.Header>
      <Card.Content class='flex flex-col gap-6'>
        {token === null ? (
          <>
            <Alert tone='destructive' data-ref='unlock-refused'>
              <AppIcon name='alert' class='size-4' />
              <Alert.Title>This link can't be used</Alert.Title>
              <Alert.Description>It has expired or was already used. Ask for a sign-in code and we will email you a new link.</Alert.Description>
            </Alert>
            <p class='max-w-prose text-sm text-pretty text-muted-foreground'>
              <Link href={signinPath}>Go to sign-in</Link>
            </p>
          </>
        ) : (
          <Form action={submitPath} csrfToken={csrfToken} csrfHeader={csrfHeader} class='flex flex-col gap-6'>
            <input type='hidden' name='token' value={token} />
            <Button type='submit' data-ref='unlock'>
              Unlock sign-in codes
            </Button>
          </Form>
        )}
      </Card.Content>
    </Card>
  );
};
