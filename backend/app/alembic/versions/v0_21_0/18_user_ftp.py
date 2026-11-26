"""Functional threshold power of a user

Power zones were scaled to each ride's own normalised power, so a hard ride and an easy one put the same share of
time in each zone and no two rides could be compared. A user now stores their FTP, the watts they can hold for about
an hour, and zones are a share of it. The column is nullable: a user without one keeps the per-ride estimate.

The downgrade drops the column.

Revision ID: 3b9f2c7a1d58
Revises: e95a7c1d4b36
Create Date: 2026-11-26 00:00:00.000000

"""

from collections.abc import Sequence
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = "3b9f2c7a1d58"
down_revision: str | None = "e95a7c1d4b36"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable FTP column."""
    op.add_column(
        "users",
        sa.Column("ftp", sa.Integer(), nullable=True, comment="User functional threshold power (W)"),
    )


def downgrade() -> None:
    """Drop the FTP column."""
    op.drop_column("users", "ftp")
