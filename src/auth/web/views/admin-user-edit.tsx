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
import type { AdminUserOutcome } from "../../types";
import { AuthFactorsTrigger } from "./factors";
import { AuthTimestamp } from "./timestamp";
import type { AdminUserEditViewProps } from "./types";

/** The id on the admin account view's root, which each of its forms swaps the re-rendered view into. @public */
export const AUTH_ADMIN_USER_EDIT_ID = "auth-admin-user-edit";

const ROOT_SWAP = { target: `#${AUTH_ADMIN_USER_EDIT_ID}`, swap: "outerHTML" } as const;

const DEMOTE_REASON = "This is the last admin who can still sign in — promote another admin before removing this role.";

const DEACTIVATE_REASON = "This is the last admin who can still sign in — promote another admin before deactivating this account.";

const DELETE_REASON = "This is the last admin who can still sign in — promote another admin before deleting this account.";

const NOT_FOUND_REASON = "That account no longer exists, so nothing was changed.";

const REFERENCED_REASON = "This account still owns records in this app — remove or transfer them before deleting it.";

const SELF_DEACTIVATE_REASON = "This is your own account — deactivating it would sign you out of this console.";

const SELF_DELETE_REASON = "This is your own account — ask another admin to delete it.";

const SELF_REASON = "That would have locked you out of your own account, so nothing was changed.";

const DEMOTE_REASON_ID = "admin-role-reason";

const DEACTIVATE_REASON_ID = "admin-status-reason";

const DELETE_REASON_ID = "admin-delete-reason";

const REFUSAL_REASON: Readonly<Partial<Record<AdminUserOutcome, string>>> = {
  "last-admin-demote": DEMOTE_REASON,
  "last-admin-deactivate": DEACTIVATE_REASON,
  "last-admin-delete": DELETE_REASON,
  "not-found": NOT_FOUND_REASON,
  referenced: REFERENCED_REASON,
  self: SELF_REASON,
};

// Design Read: an administrator changing one account's role, status or existence; the one action is
// the role change; failure is the last-admin guard, each guarded control disabled with its reason.
/** One account's role, status and deletion controls, disabled with their reasons where the last-admin guard would refuse. @public */
export const AdminUserEditView: FC<AdminUserEditViewProps> = ({
  user,
  lastAdmin,
  self,
  outcome,
  paths,
  csrfToken,
  csrfHeader,
  icon: AppIcon,
  class: cls,
  level,
}) => {
  const Heading = `h${level ?? 1}` as "h1";
  const guarded = lastAdmin || (outcome !== null && isLastAdminRefusal(outcome));
  const active = user.deactivatedAt === null;
  const demoteGuarded = guarded && user.isAdmin;
  // Two guards on one control, each with its own reason: the last-admin one, and the administrator
  // asking to be locked out of the console they are standing in.
  const deactivateGuarded = (guarded && active) || (self && active);
  const deleteGuarded = guarded || self;
  const refused = outcome === null ? undefined : REFUSAL_REASON[outcome];
  const updatePath = paths.users.update({ id: user.id });

  return (
    <Card id={AUTH_ADMIN_USER_EDIT_ID} class={cn("mx-auto w-full max-w-2xl", cls)}>
      <Card.Header>
        <Card.Title>
          <Heading class='text-xl' data-ref='admin-user-email'>
            {user.email}
          </Heading>
        </Card.Title>
        <Card.Description>
          <span data-ref='admin-user-created'>
            Created <AuthTimestamp at={user.createdAt} />
          </span>
          {" · "}
          <span data-ref='admin-user-verified'>
            {user.emailVerifiedAt === null ? (
              "Address never verified"
            ) : (
              <>
                Address verified <AuthTimestamp at={user.emailVerifiedAt} />
              </>
            )}
          </span>
        </Card.Description>
        <Card.Action>
          <Badge tone={user.isAdmin ? "info" : "neutral"} data-ref='admin-user-role'>
            {user.isAdmin ? "Admin" : "Member"}
          </Badge>
        </Card.Action>
      </Card.Header>
      <Card.Content class='flex flex-col gap-6'>
        {refused === undefined ? null : (
          <Alert tone='destructive' data-ref='admin-refusal'>
            <AppIcon name='alert' class='size-4' />
            <Alert.Title>That change was refused</Alert.Title>
            <Alert.Description>{refused}</Alert.Description>
          </Alert>
        )}
        <AuthFactorsTrigger loadPath={paths.users.factors({ id: user.id })} label='Show factors' />
        <Separator />
        <Form csrfToken={csrfToken} csrfHeader={csrfHeader} {...createHxAttrs({ patch: updatePath, ...ROOT_SWAP })} class='flex flex-col gap-2'>
          <input type='hidden' name='role' value={user.isAdmin ? "member" : "admin"} />
          <input type='hidden' name='status' value={active ? "active" : "deactivated"} />
          {demoteGuarded ? (
            <p id={DEMOTE_REASON_ID} data-ref='admin-role-reason' class='text-sm text-muted-foreground'>
              {DEMOTE_REASON}
            </p>
          ) : null}
          <Button
            type='submit'
            class='self-start'
            disabled={demoteGuarded}
            data-ref='admin-role-submit'
            aria-describedby={demoteGuarded ? DEMOTE_REASON_ID : undefined}>
            {user.isAdmin ? "Remove the admin role" : "Grant the admin role"}
          </Button>
        </Form>
        <Separator />
        <Form csrfToken={csrfToken} csrfHeader={csrfHeader} {...createHxAttrs({ patch: updatePath, ...ROOT_SWAP })} class='flex flex-col gap-2'>
          <input type='hidden' name='role' value={user.isAdmin ? "admin" : "member"} />
          <input type='hidden' name='status' value={active ? "deactivated" : "active"} />
          {deactivateGuarded ? (
            <p id={DEACTIVATE_REASON_ID} data-ref='admin-status-reason' class='text-sm text-muted-foreground'>
              {self && active ? SELF_DEACTIVATE_REASON : DEACTIVATE_REASON}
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
            {active ? "Deactivate this account" : "Reactivate this account"}
          </Button>
        </Form>
        <Separator />
        <Form
          csrfToken={csrfToken}
          csrfHeader={csrfHeader}
          {...createHxAttrs({ delete: paths.users.remove({ id: user.id }), ...ROOT_SWAP })}
          class='flex flex-col gap-2'>
          {deleteGuarded ? (
            <p id={DELETE_REASON_ID} data-ref='admin-delete-reason' class='text-sm text-muted-foreground'>
              {self ? SELF_DELETE_REASON : DELETE_REASON}
            </p>
          ) : null}
          <Button
            type='submit'
            tone='destructive'
            class='self-start'
            disabled={deleteGuarded}
            data-ref='admin-delete-submit'
            aria-describedby={deleteGuarded ? DELETE_REASON_ID : undefined}>
            Delete this account
          </Button>
        </Form>
      </Card.Content>
    </Card>
  );
};
