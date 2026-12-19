"""Store import counts and failed archive members alongside the ingestion cursor.

Revision ID: 2e948b573acd
Revises: a7c3e91f2b54
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "2e948b573acd"
down_revision: str | None = "a7c3e91f2b54"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Leave jobs started on previous versions without a fabricated receipt."""
    op.add_column(
        "activity_ingestion_jobs",
        sa.Column(
            "import_receipt",
            sa.JSON().with_variant(JSONB(), "postgresql"),
            nullable=True,
            comment="Activity counts and failed archive members at the last checkpoint",
        ),
    )


def downgrade() -> None:
    """Remove the receipt without changing job status or activity ids."""
    op.drop_column("activity_ingestion_jobs", "import_receipt")
