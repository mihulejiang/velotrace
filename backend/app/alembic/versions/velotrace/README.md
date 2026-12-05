# VeloTrace migrations

Revisions added after the `v0_21_0/` baseline live here, numbered after its last file.

- Alembic loads this folder because `recursive_version_locations = true` in `app/alembic.ini`; the folder name has no
  meaning to Alembic, only `revision` and `down_revision` do.
- A new revision goes here, numbered after the last file (`22_…`), with `down_revision` set to the current head.
  `tests/migrations/test_alembic_graph.py` pins that head.
- Never change the `revision` id of a file here: databases that already ran it record that id.
- The chain here starts at `e95a7c1d4b36` (`v0_21_0/17_session_digest_and_strava_scope.py`).
