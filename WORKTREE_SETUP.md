# Worktree setup for the parallel lanes

Six lanes (L1–L6, see [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)) run in six git
worktrees off the integration branch `fix/revenue-dashboard`. File ownership is exclusive per lane,
so the lanes cannot conflict — but only if each stays inside the files its lane lists.

## Layout

```
/home/wojciech-grzelak/dev/New_devs_App        main checkout — shared .venv and node_modules live here
/home/wojciech-grzelak/dev/worktrees/ndc-l1    branch lane/l1-backend-data
...                            ndc-l6          branch lane/l6-backend-auth
```

## Dependencies are shared, not reinstalled

`node_modules` is 856 MB and the Python environment takes minutes to build. Neither is tracked, so a
fresh worktree has neither. Do **not** run `npm install` or create a venv in a worktree — reuse the
main checkout's:

```bash
MAIN=/home/wojciech-grzelak/dev/New_devs_App
ln -sfn "$MAIN/frontend/node_modules" frontend/node_modules   # only if your lane touches frontend
```

The venv needs no symlink; pass it to the runner:

```bash
VENV=$MAIN/.venv ./scripts/test.sh
```

This is safe because the venv supplies only third-party packages — application code is resolved from
the worktree's own `backend/` via `pythonpath = ["."]`, so each lane tests *its own* source.

## Running tests

```bash
VENV=/home/wojciech-grzelak/dev/New_devs_App/.venv ./scripts/test.sh            # both suites
VENV=/home/wojciech-grzelak/dev/New_devs_App/.venv ./scripts/test.sh backend    # pytest only
./scripts/test.sh frontend                                                      # vitest only
```

Integration tests need the stack: `docker compose up -d` from the main checkout. It is shared —
there is one stack, not one per worktree, so a lane that restarts it affects the others. Restart only
when your own change requires a rebuild, and say so when you report.

## Test naming

One test file per finding, named for it, so coverage is auditable against FINDINGS.md:

```
backend/tests/unit/test_finding_03_month_boundaries.py
backend/tests/integration/test_finding_10_property_ownership.py
frontend/src/lib/__tests__/finding_12_tenant_claim.test.ts
```

Inside, name tests `test_finding_<n>_<behaviour>`. Every distinct defect gets its own test — a
finding with three separate failures (as §12 has) gets three tests, not one that asserts all three.

## Definition of done for a lane

1. Every finding the lane owns has at least one test that **fails before** the fix and **passes
   after** it. Verify the red state by stashing the fix, not by assuming it.
2. `./scripts/test.sh` is green — the whole suite, not just the lane's own files.
3. Work is committed on the lane branch. Do not merge; integration merges the lanes in sequence.
4. Report: branch name, files touched, tests added, and anything discovered that the plan did not
   anticipate.
