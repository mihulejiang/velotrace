# VeloTrace migrations

Revisions that exist only in this fork live here, not in upstream Endurain's release directories (`v0_21_0/`, …).
Upstream adds files to its active release directory, so a fork revision placed there could collide with an upstream
file name and makes every upstream merge touch the same folder.

- Alembic loads this folder because `recursive_version_locations = true` in `app/alembic.ini`; the folder name has no
  meaning to Alembic, only `revision` and `down_revision` do.
- A new fork revision goes here, numbered after the last file (`22_…`), with `down_revision` set to the current head.
  `tests/migrations/test_alembic_graph.py` pins that head.
- Never change the `revision` id of a file here: databases that already ran it record that id.

## Merging upstream

The fork chain starts at upstream's `e95a7c1d4b36` (`v0_21_0/17_session_digest_and_strava_scope.py`). When an upstream
merge brings revisions that also follow `e95a7c1d4b36`, the graph has two heads and startup fails with
`Multiple head revisions are present`. Resolve it with a merge revision in this folder whose `down_revision` is both
heads (`alembic merge`), after checking that the two branches do not change the same tables or columns, then update
the head pinned in `test_alembic_graph.py`.
