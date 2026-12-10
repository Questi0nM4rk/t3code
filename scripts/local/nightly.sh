#!/usr/bin/env bash
set -euo pipefail

# Merges the newest upstream tag into `local` and builds it with update.sh, so the next start of
# T3 Code is the new version. An agent fixes a conflict or a failed build; what it cannot fix stays
# in the worktree for a person, and the current build stays in use.
repo=$(git -C "$(dirname -- "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
branch=nightly-upstream
work="$repo/.claude/worktrees/$branch"
update_log="${XDG_STATE_HOME:-$HOME/.local/state}/t3code-local/nightly-update.log"

fix() {
  printf 'Asking an agent: %s\n' "$1"
  (cd -- "$work" && claude -p --model sonnet --permission-mode auto --max-budget-usd 15 \
    "This worktree is the owner's \`local\` fork of T3 Code (upstream plus their commits) while upstream tag $tag is merged in on branch $branch. $1
Make the merge complete and committed on $branch so that the checks scripts/local/update.sh runs pass here: run \`vp i\`, then its test list and \`vp run build:desktop\`, each through scripts/local/heavy.sh. Keep the owner's features working; where their commit only duplicated what upstream now does, take upstream's version.
If you cannot make it pass, stop and end with a short report: what conflicts, what you tried, what a person must decide. Never push, and touch no other checkout.") || true
}

merged() {
  [[ -z $(git -C "$work" status --porcelain --untracked-files=no) ]] &&
    git -C "$work" merge-base --is-ancestor "$tag" HEAD
}

# D5: a build that fails never stays in `local`.
land() {
  local old
  old=$(git -C "$repo" rev-parse local)
  git -C "$repo" merge --ff-only --quiet "$branch" || return 1
  mkdir -p -- "$(dirname -- "$update_log")"
  if "$repo/scripts/local/update.sh" 2>&1 | tee "$update_log"; then
    return 0
  fi
  git -C "$repo" reset --keep --quiet "$old"
  return 1
}

give_up() {
  printf 'Stopped at %s: %s. The current build stays in use; the work is in %s.\n' "$tag" "$1" "$work" >&2
  exit 1
}

main() {
  if [[ -e $work ]]; then
    printf 'Skipped: %s holds unfinished work from an earlier night.\n' "$work"
    return 0
  fi
  if [[ $(git -C "$repo" branch --show-current) != local || -n $(git -C "$repo" status --porcelain) ]]; then
    printf 'Skipped: %s is not a clean checkout of local.\n' "$repo"
    return 0
  fi

  git -C "$repo" fetch --quiet --tags upstream
  tag=$(git -C "$repo" for-each-ref --sort=-creatordate --count=1 --format='%(refname:short)' 'refs/tags/v*')
  if git -C "$repo" merge-base --is-ancestor "$tag" local; then
    printf 'local already has %s.\n' "$tag"
    return 0
  fi

  git -C "$repo" worktree add --quiet -B "$branch" "$work" local
  if ! git -C "$work" merge --quiet --no-edit "$tag"; then
    fix "Merging $tag conflicted; the conflicts are in the working tree."
    merged || give_up "the merge conflicts"
  fi
  if ! land; then
    fix "The merge is committed, but scripts/local/update.sh failed on it; its output is in $update_log."
    land || give_up "update.sh fails"
  fi

  git -C "$repo" worktree remove --force "$work"
  git -C "$repo" branch -D --quiet "$branch"
  printf 'local now has %s; restart T3 Code to use it.\n' "$tag"
}

# The merge can change this file while it runs; bash has read all of main before it starts.
main "$@"
exit
