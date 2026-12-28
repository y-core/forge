---
title: Auth Administration
description: "What an administrator may change and what each change leaves behind: the guards on account writes, the client event record and the auth host's console."
audience: consumer
defers:
  - docs/AUTH_FLOWS.md
  - docs/AUTH_CENTRAL.md
  - docs/AUTH_MOUNTING.md
---

# Auth administration

## 1. Administrators manage accounts under guards

**An administrator cannot deactivate, demote or delete their own account**, which the last-admin guard misses where two admins exist. Search is
prefix-matched, so the unique index on `email_key` answers it rather than a table scan.

<!-- rule:forge-auth-last-admin-atomic --> Two concurrent demotions then leave one admin standing rather than none; the count the page displays is
never what a write is trusted against.

<!-- rule:forge-auth-acting-admin-atomic --> The guards ahead of a write read the role before the request body arrives, so a body held open past a
demotion would otherwise still land. The auth host's client, grant and invitation writes hold the rule too.

**A write that cannot be undone asks first, in a native `<dialog>`**: deleting an account, resetting its factors and ending all its sessions. The
visible button submits nothing, so where a browser cannot open the dialog the write is not made. Every form on these pages posts to its own route
without script.

**Deleting a user cascades through every forge row that names the account, and an app table's reference refuses it**, so the app's records go
first. An invitation names an address instead, and goes as
[`AUTH_CENTRAL.md` §2b](./AUTH_CENTRAL.md#2b-a-client-admits-invitees-or-anyone-signed-in) says. Forge keeps only a tombstone of the user id, the
time and the administrator who deleted the account, never its address. The administrator is empty where none acted, as in the purge of unverified
accounts, and the record lasts as long as the tombstone ([`AUTH_CENTRAL.md` §7](./AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed)).
An app that needs more writes it before the delete, to a table with no reference to the user.

**Elevation claims the first administrator role**, which is why it is not admin-gated
([`AUTH_MOUNTING.md` §2](./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards)). The no-admin count is re-read at write time, which stops two
simultaneous visitors becoming two first admins. The claim moves the session onto a new token, so the token held before it is never elevated.

**The claim needs an administrator approval first.** A wrong code and a failed challenge get the same `422` and copy, so a script cannot tell which
it must defeat. An approval lives in the session, not on the signed-in row, because an anonymous sign-up can be held behind one. Signing in or out
clears it. Ending a sign-in from elsewhere ends the approval only where the route also runs `require-auth`. How the approval is defined is
[`AUTH_MOUNTING.md` §3](./AUTH_MOUNTING.md#3-what-forge-does-not-ship).

## 2. Every client, grant and invitation write is recorded

**Every write that changes a client, a grant or an invitation records one `auth_client_events` row**, and a repeated or stale submission that asks
for what is already held records none and moves no stamp. The exceptions are removals, named below. The table is `auth/issuer`'s own, because a
client write has no subject account and `auth_security_events` holds a row per account. `user_id` and `admin_id` are soft references, so the record
outlives the account and the administrator it names. A `NULL` `admin_id` means no administrator acted.

**An event row holds no secret, hash, URI or address**, only that one changed. An invitation's event therefore names the client and the
administrator, and only its claim names an account.

**A claim records no administrator**, because none acted at that moment. The event of the invitation names who made it. A grant given or removed
directly that takes an invitation with it records the canceled invitation beside its own event.

**`purgeAuthClientEvents` and `purgeAuthClientInvitations` are not part of `purgeAuthEphemera`**, because `auth/stores` sits below `auth/issuer`
and cannot name an issuer table. An auth host schedules all three.

**Account deletion and expiry record no event.** A deleted account takes its grants, and the invitations to its verified address
([`AUTH_CENTRAL.md` §2b](./AUTH_CENTRAL.md#2b-a-client-admits-invitees-or-anyone-signed-in)), without one, because the tombstone already records
the deletion ([`AUTH_CENTRAL.md` §7](./AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed)). The purge deletes an expired invitation
without one, because its expiry already ended it. An invitation's event can therefore stand with no claim or cancellation after it.

## 3. The auth host builds the admin console

**`AuthWebOptions.console` puts the admin pages under one navigation bar and adds what only the auth host can read.** `createAuthIssuerConsole`
builds it, for the reason `journey` arrives as an option
([`AUTH_CENTRAL.md` §2c](./AUTH_CENTRAL.md#2c-the-sign-in-pages-name-a-registered-app-only)), so an embedded app carries neither the bar nor an app
column. Without it the admin pages stand alone.

**The overview, session and activity pages read across the whole deployment**, so they are `auth/issuer` pages under the `admin.users` guards, not
`auth/web` ones. None of them has a write of its own.

**A session is listed and counted only where a resolve would admit it.** The console store therefore takes its bounds from the resolver the pages
use, as the back channel does. A filter by app chooses which browsers are listed, never what ending one reaches.

**A live session count stops one past `AUTH_LIVE_SESSION_COUNT_CAP`, and the page then shows the cap and a plus.** D1 runs one query at a time per
database, so a count of every session would hold up the sign-ins behind it. Sessions gone idle but not yet purged are still read past.

**Activity is three logs, not one merged list.** Events page on a time-ordered id and deletions on `seq`
([`AUTH_CENTRAL.md` §7](./AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed)), so they share no cursor. An account that is gone is shown
by its id in the app and deletion logs, and an administrator who is gone in all three. The accounts log keeps nothing of a deleted account, whose
events go with it ([`AUTH_FLOWS.md` §7](./AUTH_FLOWS.md#7-sessions-and-security-events)).

**The frame wraps a full page only.** An htmx fragment never carries it, and neither does `/admin/elevate`, whose visitor is not an administrator
yet.

**A page whose read fails answers `503`**, never an empty section, because an administrator would act on "no sessions" as a fact.

**An account's apps are its grants.** An open app admits an account that holds none and writes the grant at its first sign-in
([`AUTH_CENTRAL.md` §2b](./AUTH_CENTRAL.md#2b-a-client-admits-invitees-or-anyone-signed-in)), so an empty list never means locked out, and the page
says so.

**Ending a session ends the whole browser session**, on the auth host and in every app under it
([`AUTH_CENTRAL.md` §4](./AUTH_CENTRAL.md#4-each-app-holds-a-child-session)). Keeping one person out of one app is a change of access instead, and
the page says so beside the sessions.
