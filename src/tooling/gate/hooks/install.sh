#!/bin/sh
# Installs the push hook in the current repository, or in each one named: `sh install.sh [<repository>...]`.
# Writes only inside each repository's git directory: see "Installing the hook on the host" in src/tooling/gate/README.md.
# Needs only POSIX sh and git.

hook="$(dirname "$0")/pre-push.sh"
# Found again at each push, so it holds in a linked work tree and wherever the checkout is mounted.
# shellcheck disable=SC2016
command='sh "$(git rev-parse --git-common-dir)/forge-pre-push.sh"'

fail() {
  printf 'forge: %s\n' "$1" >&2
  exit 1
}

set_local() {
  [ "$(git -C "$1" config --local --get-all "$2")" = "$3" ] || git -C "$1" config --local --replace-all "$2" "$3"
}

# Whether git would run a pre-push hook named $2 in $1, once its config registers one.
would_run() {
  git -C "$1" -c "hook.$2.command=true" -c "hook.$2.event=pre-push" hook list pre-push 2>/dev/null | grep -qx "$2"
}

[ "$#" -gt 0 ] || set -- .

# Checked before anything is written, so one bad repository does not stop the install halfway.
for repo in "$@"; do
  git -C "$repo" rev-parse --show-toplevel >/dev/null || fail "git cannot open a checkout at $repo, so nothing was installed."
  would_run "$repo" forge-probe || fail 'this git cannot run a hook set in its config, so nothing was installed. Upgrade git.'
  would_run "$repo" forge-production ||
    fail "the git config turns the hook off in $repo, so nothing was installed. Remove hook.forge-production.enabled."
done

for repo in "$@"; do
  root=$(git -C "$repo" rev-parse --show-toplevel)
  copy="$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/forge-pre-push.sh"
  # Renamed into place, so a push that runs meanwhile never reads half a hook.
  cmp -s "$hook" "$copy" || { cp "$hook" "$copy.new" && mv -f "$copy.new" "$copy"; } || fail "could not write $copy."
  set_local "$repo" hook.forge-production.command "$command" && set_local "$repo" hook.forge-production.event pre-push ||
    fail "could not write the git config of $root."
  printf '✓ %s refuses an unproven push to main, to production or of a version tag\n' "$root"
done
