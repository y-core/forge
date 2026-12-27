#!/bin/sh
# Refuses a push to `main`, to `production` or of a version tag unless `bun run verify:push` passed on that exact commit.
# install.sh copies it into one repository's git directory: see "Clearing a commit for a push" in src/tooling/gate/README.md.
# Needs only POSIX sh and git, and reads the record the gate leaves in the repository's shared git directory.

# Git passes the remote's name, or its URL when the push names no remote.
remote=$1
status=0

refuse() {
  printf 'forge: push of %s refused: %s\n' "$target" "$1" >&2
  status=1
  return 1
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

is_ancestor() {
  git merge-base --is-ancestor "$1" "$2" 2>/dev/null </dev/null
}

check_forward() {
  is_absent "$remote_sha" || is_ancestor "$remote_sha" "$commit" || refuse "$commit is not a fast-forward of $remote_sha.
  Fetch, then push a commit that contains it. To undo a change, push a commit that reverts it."
}

check_record() {
  common=$(git rev-parse --git-common-dir </dev/null) && [ -f "$common/forge-verified/$commit" ] && return
  refuse "the push gate has not passed on $commit.
  In the container, on a clean checkout of that commit, run:
    bun run $(gate_script "$commit")"
}

# Read from the local tracking ref, which git updates on each push and fetch, so the hook makes no network call.
check_on_main() {
  if ! git remote </dev/null | grep -qxF -e "$remote"; then
    refuse "it goes to a URL, so the hook cannot tell whether $commit is on main there.
  Push by the name of a remote instead, such as origin."
  elif ! is_ancestor "$commit" "refs/remotes/$remote/main"; then
    refuse "$commit is not on $remote/main yet.
  Push it to main first, in a push of its own, or fetch if main already holds it:
    git push $remote $commit:refs/heads/main"
  fi
}

# Each line is `<local ref> <local sha> <remote ref> <remote sha>`, read from the right because a local ref may hold a space.
while IFS= read -r line; do
  remote_sha=${line##* }
  rest=${line% *}
  remote_ref=${rest##* }
  rest=${rest% *}
  local_sha=${rest##* }

  target=${remote_ref#refs/*/}
  case $remote_ref in
    refs/heads/main | refs/heads/production | refs/tags/v[0-9]*) ;;
    *) continue ;;
  esac

  is_gated || continue

  if is_absent "$local_sha"; then
    case $remote_ref in refs/heads/*) refuse 'it deletes a branch that only moves forward.' ;; esac
    continue
  fi

  # An annotated tag has a sha of its own, and the record is its commit's.
  if ! commit=$(git rev-parse --verify --quiet "$local_sha^{commit}" </dev/null); then
    refuse "$local_sha names no commit."
    continue
  fi

  case $remote_ref in
    refs/heads/main) check_forward && check_record ;;
    refs/heads/production) check_forward && check_record && check_on_main ;;
    *) check_record && check_on_main ;;
  esac
done

exit "$status"
