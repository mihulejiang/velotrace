"""Place names along activity routes, for the ride film

Points sampled along a route are reverse-geocoded once and kept, so a ride film's place cards do not
look the same points up again. Deleting the activity deletes its points.

Revision ID: 8d41b7e2c6a0
Revises: 6c2e8a4f9b13
Create Date: 2026-11-29 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "8d41b7e2c6a0"
down_revision: str | None = "6c2e8a4f9b13"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the activity_route_places table."""
    op.create_table(
        "activity_route_places",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("activity_id", sa.Uuid(), nullable=False, comment="Activity whose route the point lies on"),
        sa.Column("distance_m", sa.Integer(), nullable=False, comment="Distance from the start in metres"),
        sa.Column("latitude", sa.Float(), nullable=False, comment="Latitude in degrees (WGS-84)"),
        sa.Column("longitude", sa.Float(), nullable=False, comment="Longitude in degrees (WGS-84)"),
        sa.Column("locality", sa.String(length=256), nullable=True, comment="City, town or village"),
        sa.Column("sublocality", sa.String(length=256), nullable=True, comment="District, suburb or neighbourhood"),
        sa.Column("region", sa.String(length=256), nullable=True, comment="State or province"),
        sa.Column("resolved", sa.Boolean(), nullable=False, comment="Whether the lookup got a final answer"),
        sa.Column(
            "next_lookup_at",
            sa.DateTime(timezone=True),
            nullable=True,
            comment="When to ask again after a held-back lookup",
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
            comment="When the point was first looked up",
        ),
        sa.ForeignKeyConstraint(["activity_id"], ["activities.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_activity_route_places_activity_distance",
        "activity_route_places",
        ["activity_id", "distance_m"],
        unique=True,
    )


def downgrade() -> None:
    """Drop the activity_route_places table."""
    op.drop_table("activity_route_places")
