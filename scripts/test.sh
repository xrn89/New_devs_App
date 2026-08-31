#!/usr/bin/env bash
# Single entry point for the whole suite. Every lane runs exactly this before
# reporting done, so "tests pass" means the same thing in all six worktrees.
#
#   ./scripts/test.sh            both unit/integration suites
#   ./scripts/test.sh backend    pytest only
#   ./scripts/test.sh frontend   vitest only
#   ./scripts/test.sh browser    playwright, against the DEPLOYED stack
#   ./scripts/test.sh everything all three
#
# `browser` is not part of the default run: it needs the containers up AND
# freshly built, so a stale image would fail it for reasons unrelated to the
# working tree. Run `docker compose up -d --build` first.
#
# VENV / NODE_MODULES may point at a shared install (see WORKTREE_SETUP.md) so
# that a worktree does not have to reinstall 856 MB of node_modules.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV="${VENV:-$ROOT/.venv}"
TARGET="${1:-all}"
rc=0

run_backend() {
  echo "== backend (pytest) =="
  if [ ! -x "$VENV/bin/pytest" ]; then
    echo "!! no pytest at $VENV/bin/pytest - set VENV=/path/to/.venv" >&2
    return 1
  fi
  ( cd "$ROOT/backend" && "$VENV/bin/pytest" "${@:2}" )
}

run_frontend() {
  echo "== frontend (vitest) =="
  if [ ! -d "$ROOT/frontend/node_modules/vitest" ]; then
    echo "!! no vitest - run npm install, or symlink node_modules" >&2
    return 1
  fi
  ( cd "$ROOT/frontend" && npm run --silent test )
}

run_browser() {
  echo "== browser (playwright, deployed stack) =="
  if [ ! -d "$ROOT/frontend/node_modules/@playwright/test" ]; then
    echo "!! @playwright/test not installed" >&2
    return 1
  fi
  ( cd "$ROOT/frontend" && npm run --silent test:browser )
}

case "$TARGET" in
  backend)    run_backend  || rc=$? ;;
  frontend)   run_frontend || rc=$? ;;
  browser)    run_browser  || rc=$? ;;
  all)        run_backend || rc=$?; run_frontend || rc=$? ;;
  everything) run_backend || rc=$?; run_frontend || rc=$?; run_browser || rc=$? ;;
  *) echo "usage: $0 [all|backend|frontend|browser|everything]" >&2; exit 2 ;;
esac

echo
[ $rc -eq 0 ] && echo "ALL TESTS PASSED" || echo "TESTS FAILED (rc=$rc)"
exit $rc
