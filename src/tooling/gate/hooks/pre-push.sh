#!/bin/sh
# Refuses a push to `production` unless `bun run verify:push` passed on that exact commit.
# install.sh copies it into one repository's git directory: see "Clearing a commit for production" in src/tooling/gate/README.md.
# Needs only POSIX sh and git, and reads the record the gate leaves in the repository's shared git directory.

status=0

refuse() {
  printf 'forge: push to production refused: %s\n' "$1" >&2
  status=1
}

is_absent() {
  case $1 in
    *[!0]*) return 1 ;;
    *) return 0 ;;
  esac
}

declares() {
  git show "$1:package.json" 2>/dev/null </dev/null | grep -q "\"$2\"[[:space:]]*:"
}

# `verify:scheduled` is the script's former name, kept so a commit from before the rename stays guarded.
declares_gate() {
  declares "$1" verify:push || declares "$1" verify:scheduled
}

# The script to run on commit $1, by the name that commit gives it.
gate_script() {
  if ! declares "$1" verify:push && declares "$1" verify:scheduled; then echo verify:scheduled; else echo verify:push; fi
}

# Any one of them, so a commit from before the script existed, or one that drops it, cannot get past the checks.
is_gated() {
  declares_gate "$local_sha" || declares_gate "$remote_sha" || declares_gate HEAD
}

# Each line is `<local ref> <local sha> <remote ref> <remote sha>`, read from the right because a local ref may hold a space.
while IFS= read -r line; do
  remote_sha=${line##* }
  rest=${line% *}
  remote_ref=${rest##* }
  rest=${rest% *}
  local_sha=${rest##* }

  [ "$remote_ref" = refs/heads/production ] || continue

  is_gated || continue

  if is_absent "$local_sha"; then
    refuse 'it deletes the branch the app deploys from.'
    continue
  fi

  if ! is_absent "$remote_sha" && ! git merge-base --is-ancestor "$remote_sha" "$local_sha" 2>/dev/null </dev/null; then
    refuse "$local_sha is not a fast-forward of $remote_sha.
  Fetch, then push a commit that contains it. To undo a deploy, revert on main and push the revert."
    continue
  fi

  if ! common=$(git rev-parse --git-common-dir </dev/null) || [ ! -f "$common/forge-verified/$local_sha" ]; then
    refuse "the full gate has not passed on $local_sha.
  In the container, on a clean checkout of that commit, run:
    bun run $(gate_script "$local_sha")"
  fi
done

exit "$status"
