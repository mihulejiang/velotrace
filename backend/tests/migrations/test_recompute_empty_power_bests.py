"""Tests for the migration that clears empty power bests of rides that recorded power (revision 24)."""

import importlib.util
import uuid
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

_MIGRATION_PATH = (
    Path(__file__).resolve().parents[2] / "app/alembic/versions/velotrace/24_recompute_empty_power_bests.py"
)


def _migration_module():
    """Load the revision as a Python module."""
    spec = importlib.util.spec_from_file_location("recompute_empty_power_bests", _MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_upgrade_clears_only_empty_bests_of_rides_with_power() -> None:
    migration = _migration_module()
    engine = sa.create_engine("sqlite://")
    metadata = sa.MetaData()
    activities = sa.Table(
        "activities",
        metadata,
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("average_power", sa.Integer, nullable=True),
    )
    bests = sa.Table(
        "activity_power_bests",
        metadata,
        sa.Column("activity_id", sa.Uuid, primary_key=True),
        sa.Column("bests", sa.JSON, nullable=False),
    )
    metadata.create_all(engine)
    missed, computed, no_power = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    with engine.begin() as connection:
        connection.execute(
            activities.insert(),
            [
                {"id": missed, "average_power": 210},
                {"id": computed, "average_power": 230},
                {"id": no_power, "average_power": None},
            ],
        )
        connection.execute(
            bests.insert(),
            [
                {"activity_id": missed, "bests": {}},
                {"activity_id": computed, "bests": {"5": 600}},
                {"activity_id": no_power, "bests": {}},
            ],
        )
        with Operations.context(MigrationContext.configure(connection)):
            migration.upgrade()
        left = set(connection.execute(sa.select(bests.c.activity_id)).scalars())
    engine.dispose()

    # The backfill recomputes the missing row; the other two stay.
    assert left == {computed, no_power}


def test_downgrade_changes_nothing() -> None:
    assert _migration_module().downgrade() is None
