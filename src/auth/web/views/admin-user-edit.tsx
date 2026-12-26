/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { createHxAttrs } from "../../../render/htmx/htmx-attrs";
import type { FC } from "../../../render/jsx/types";
import { Alert } from "../../../ui/core/alert";
import { Badge } from "../../../ui/core/badge";
import { Button } from "../../../ui/core/button";
import { Card } from "../../../ui/core/card";
import { Form } from "../../../ui/core/form";
import { Separator } from "../../../ui/core/separator";
import { cn } from "../../../ui/core/utils/cn";
import { isLastAdminRefusal } from "../../admin/service";
import { AUTH_COPY, authAdminRefusal } from "../content";
import { AdminUserConsoleSections } from "./admin-user-console";
import { AuthConfirm } from "./confirm";
import { AuthFactorsTrigger } from "./factors";
import { nestedHeadingLevel } from "./heading";
import { AuthTimestamp } from "./timestamp";
import type { AdminUserEditViewProps } from "./types";

/** The id on the admin account view's root, which each of its forms swaps the re-rendered view into. @public */
export const AUTH_ADMIN_USER_EDIT_ID = "auth-admin-user-edit";

const ROOT_SWAP = { target: `#${AUTH_ADMIN_USER_EDIT_ID}`, swap: "outerHTML" } as const;

const DEMOTE_REASON_ID = "admin-role-reason";

const DEACTIVATE_REASON_ID = "admin-status-reason";

const DELETE_REASON_ID = "admin-delete-reason";

/** One account's role, status and deletion controls, disabled with their reasons where the last-admin guard would refuse, and under the admin console its apps, sessions, sign-in methods and activity. @public */
export const AdminUserEditView: FC<AdminUserEditViewProps> = ({
  user,
  lastAdmin,
  self,
  outcome,
  paths,
  csrfToken,
  removeToken,
  error,
  console: held,
  csrfHeader,
  csrfField,
  icon: AppIcon,
  class: cls,
  level,
}) => {
  const Heading = `h${level ?? 1}` as "h1";
  const copy = AUTH_COPY.admin.userEdit;
  const reasons = AUTH_COPY.admin.refusal;
  const guarded = lastAdmin || (outcome !== null && isLastAdminRefusal(outcome));
  const active = user.deactivatedAt === null;
  const demoteGuarded = guarded && user.isAdmin;
  const deactivateGuarded = (guarded && active) || (self && active);
  const deleteGuarded = guarded || self;
  const refused = error ?? (outcome === null ? undefined : authAdminRefusal(outcome));
  const updatePath = paths.users.update({ id: user.id });
  const removePath = paths.users.remove({ id: user.id });

  const placed = cn("mx-auto w-full max-w-2xl", cls);
  const card = (
    <Card {...(held === undefined ? { id: AUTH_ADMIN_USER_EDIT_ID, class: placed } : {})}>
      <Card.Header>
        <Card.Title>
          <Heading class='text-xl' data-ref='admin-user-email'>
            {user.email}
          </Heading>
        </Card.Title>
        <Card.Description>
          <span data-ref='admin-user-created'>
            {copy.created} <AuthTimestamp at={user.createdAt} />
          </span>
          {" · "}
          <span data-ref='admin-user-verified'>
            {user.emailVerifiedAt === null ? (
              copy.neverVerified
            ) : (
              <>
                {copy.verified} <AuthTimestamp at={user.emailVerifiedAt} />
              </>
            )}
          </span>
        </Card.Description>
        <Card.Action class='flex gap-2'>
          {held === undefined ? null : (
            <Badge tone={active ? "success" : "warning"} data-ref='admin-user-status'>
              {AUTH_COPY.admin.status(active)}
            </Badge>
          )}
          <Badge tone={user.isAdmin ? "info" : "neutral"} data-ref='admin-user-role'>
            {AUTH_COPY.admin.role(user.isAdmin)}
          </Badge>
        </Card.Action>
      </Card.Header>
      <Card.Content class='flex flex-col gap-6'>
        {refused === undefined ? null : (
          <Alert tone='destructive' data-ref='admin-refusal'>
            <AppIcon name='alert' class='size-4' />
            <Alert.Title>{AUTH_COPY.factors.refusedTitle}</Alert.Title>
            <Alert.Description>{refused}</Alert.Description>
          </Alert>
        )}
        {held === undefined ? (
          <>
            <AuthFactorsTrigger loadPath={paths.users.factors({ id: user.id })} />
            <Separator />
          </>
        ) : null}
        <Form
          action={updatePath}
          csrfToken={csrfToken}
          csrfHeader={csrfHeader}
          csrfField={csrfField}
          {...createHxAttrs({ post: updatePath, ...ROOT_SWAP })}
          class='flex flex-col gap-2'>
          <input type='hidden' name='role' value={user.isAdmin ? "member" : "admin"} />
          <input type='hidden' name='expectedRole' value={user.isAdmin ? "admin" : "member"} />
          {demoteGuarded ? (
            <p id={DEMOTE_REASON_ID} data-ref='admin-role-reason' class='text-sm text-muted-foreground'>
              {reasons["last-admin-demote"]}
            </p>
          ) : null}
          <Button
            type='submit'
            class='self-start'
            disabled={demoteGuarded}
            data-ref='admin-role-submit'
            aria-describedby={demoteGuarded ? DEMOTE_REASON_ID : undefined}>
            {copy.roleSubmit(user.isAdmin)}
          </Button>
        </Form>
        <Separator />
        <Form
          action={updatePath}
          csrfToken={csrfToken}
          csrfHeader={csrfHeader}
          csrfField={csrfField}
          {...createHxAttrs({ post: updatePath, ...ROOT_SWAP })}
          class='flex flex-col gap-2'>
          <input type='hidden' name='status' value={active ? "deactivated" : "active"} />
          <input type='hidden' name='expectedStatus' value={active ? "active" : "deactivated"} />
          {deactivateGuarded ? (
            <p id={DEACTIVATE_REASON_ID} data-ref='admin-status-reason' class='text-sm text-muted-foreground'>
              {self && active ? copy.selfDeactivate : reasons["last-admin-deactivate"]}
            </p>
          ) : null}
          <Button
            type='submit'
            tone='neutral'
            appearance='outline'
            class='self-start'
            disabled={deactivateGuarded}
            data-ref='admin-status-submit'
            aria-describedby={deactivateGuarded ? DEACTIVATE_REASON_ID : undefined}>
            {copy.statusSubmit(active)}
          </Button>
        </Form>
        <Separator />
        <div class='flex flex-col gap-2'>
          {deleteGuarded ? (
            <p id={DELETE_REASON_ID} data-ref='admin-delete-reason' class='text-sm text-muted-foreground'>
              {self ? copy.selfDelete : reasons["last-admin-delete"]}
            </p>
          ) : null}
          <AuthConfirm
            id='admin-delete'
            name='admin-delete'
            title={copy.deleteSubmit}
            description={copy.deleteConfirm}
            submit={copy.deleteSubmit}
            action={removePath}
            csrfToken={removeToken}
            csrfHeader={csrfHeader}
            csrfField={csrfField}
            refusedBy={deleteGuarded ? DELETE_REASON_ID : undefined}
            hx={createHxAttrs({ post: removePath, ...ROOT_SWAP })}
          />
        </div>
      </Card.Content>
    </Card>
  );
  if (held === undefined) return card;
  return (
    <div id={AUTH_ADMIN_USER_EDIT_ID} class={cn(placed, "flex flex-col gap-10")}>
      {card}
      <AdminUserConsoleSections held={held} level={nestedHeadingLevel(level ?? 1)} csrfHeader={csrfHeader} csrfField={csrfField} />
    </div>
  );
};
