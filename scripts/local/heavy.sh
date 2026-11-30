#!/usr/bin/env bash
set -euo pipefail

# Runs one heavy command (a test run, a typecheck, a build) at a time on this machine, under a
# memory cap. Parallel agents then queue here instead of pushing the desktop into swap.
if [[ $# -eq 0 ]]; then
  printf 'Usage: %s <command> [args...]\n' "${0##*/}" >&2
  exit 2
fi

exec {lock}>"${XDG_RUNTIME_DIR:?}/t3code-heavy.lock"
if ! flock -n "$lock"; then
  printf 'Another heavy run is going; waiting for it to finish.\n' >&2
  flock "$lock"
fi
# The command inherits the lock, so the next run starts only when this one ends.
exec systemd-run --user --scope --quiet -p MemoryHigh=5G -p MemoryMax=7G -- "$@"
