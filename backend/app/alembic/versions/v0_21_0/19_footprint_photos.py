"""Geotagged footprint photos on the heatmap

A user imports phone photos that carry a GPS position; each is drawn on the heatmap where it was taken. The photo
belongs to the user, not to an activity (it was imported for its place), and links the ride that was in progress when
it was taken. Deleting that ride keeps the photo and clears the link.

The downgrade drops the table. Stored blobs under the ``footprint_photos`` area are left on disk.

Revision ID: 6c2e8a4f9b13
Revises: 3b9f2c7a1d58
Create Date: 2026-11-27 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "6c2e8a4f9b13"
down_revision: str | None = "3b9f2c7a1d58"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the footprint_photos table."""
    op.create_table(
        "footprint_photos",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False, comment="User who owns the photo"),
        sa.Column(
            "activity_id", sa.Uuid(), nullable=True, comment="Activity in progress when the photo was taken, if any"
        ),
        sa.Column("latitude", sa.Float(), nullable=False, comment="Latitude in degrees (WGS-84)"),
        sa.Column("longitude", sa.Float(), nullable=False, comment="Longitude in degrees (WGS-84)"),
        sa.Column(
            "taken_at",
            sa.DateTime(timezone=True),
            nullable=True,
            comment="Capture instant, when the photo recorded its UTC offset or matched an activity",
        ),
        sa.Column(
            "taken_local",
            sa.DateTime(timezone=False),
            nullable=True,
            comment="Capture wall-clock time as recorded by the camera",
        ),
        sa.Column("photo_path", sa.String(length=250), nullable=False, comment="Photo key"),
        sa.Column("thumb_path", sa.String(length=250), nullable=False, comment="Thumbnail key"),
        sa.Column(
            "source_hash",
            sa.String(length=64),
            nullable=False,
            comment="SHA-256 of the original file, for re-import dedup",
        ),
        sa.Column("width", sa.Integer(), nullable=True, comment="Stored photo width in pixels"),
        sa.Column("height", sa.Integer(), nullable=True, comment="Stored photo height in pixels"),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
            comment="When the photo was imported",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["activity_id"], ["activities.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("photo_path"),
        sa.UniqueConstraint("thumb_path"),
    )
    op.create_index("ix_footprint_photos_user_id", "footprint_photos", ["user_id"])
    op.create_index("ix_footprint_photos_activity_id", "footprint_photos", ["activity_id"])
    op.create_index("uq_footprint_photos_user_source_hash", "footprint_photos", ["user_id", "source_hash"], unique=True)


def downgrade() -> None:
    """Drop the footprint_photos table."""
    op.drop_table("footprint_photos")
