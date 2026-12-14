"""Clear empty power bests of rides that recorded power

Before the power curve read Strava's numeric stream times, a synced Strava ride got an empty power-bests row, and the
backfill skips any activity that has a row, so its curve stayed missing. Deleting those rows lets the next backfill
pass compute them again. A ride without power keeps its empty row.

Revision ID: a7c3e91f2b54
Revises: 287b03d6adc2
Create Date: 2026-12-13 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a7c3e91f2b54"
down_revision: str | None = "287b03d6adc2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Delete the empty power-bests rows of activities whose average power is above zero."""
    activities = sa.table("activities", sa.column("id", sa.Uuid), sa.column("average_power", sa.Integer))
    bests = sa.table("activity_power_bests", sa.column("activity_id", sa.Uuid), sa.column("bests", sa.JSON))
    op.execute(
        sa.delete(bests).where(
            sa.cast(bests.c.bests, sa.Text) == "{}",
            bests.c.activity_id.in_(sa.select(activities.c.id).where(activities.c.average_power > 0)),
        )
    )


def downgrade() -> None:
    """Nothing to undo: the backfill has stored the recomputed rows."""
