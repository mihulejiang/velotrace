"""Best average power per duration of each ride, for power curves

One row per ride with a power stream, computed after import and backfilled for rides stored earlier. Deleting the
activity deletes its row.

Revision ID: 3823e58d87da
Revises: 8d41b7e2c6a0
Create Date: 2026-11-30 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "3823e58d87da"
down_revision: str | None = "8d41b7e2c6a0"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the activity_power_bests table."""
    op.create_table(
        "activity_power_bests",
        sa.Column("activity_id", sa.Uuid(), nullable=False, comment="Activity the bests were computed from"),
        sa.Column("user_id", sa.Uuid(), nullable=False, comment="Owner of the activity"),
        sa.Column(
            "bests",
            sa.JSON(),
            nullable=False,
            comment="Best average power in watts keyed by duration in seconds; empty when the stream had no power",
        ),
        sa.Column(
            "computed_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
            comment="When the bests were computed",
        ),
        sa.ForeignKeyConstraint(["activity_id"], ["activities.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("activity_id"),
    )
    op.create_index("ix_activity_power_bests_user_id", "activity_power_bests", ["user_id"])


def downgrade() -> None:
    """Drop the activity_power_bests table."""
    op.drop_table("activity_power_bests")
