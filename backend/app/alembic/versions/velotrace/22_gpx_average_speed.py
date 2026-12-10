"""Register data migration 15, which rewrites GPX ride average speeds as distance over moving time

Revision ID: 5b7e2f9a1c40
Revises: 3823e58d87da
Create Date: 2026-12-09 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "5b7e2f9a1c40"
down_revision: str | None = "3823e58d87da"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Register data migration 15 as not executed."""
    op.execute(
        sa.text(
            "INSERT INTO migrations (id, name, description, executed) VALUES "
            "(15, 'v1.0.1', 'Rewrite GPX ride average speeds as distance over moving time', false) "
            "ON CONFLICT (id) DO UPDATE SET executed = false"
        )
    )


def downgrade() -> None:
    """Remove the data migration 15 record; the rewritten speeds stay."""
    op.execute(sa.text("DELETE FROM migrations WHERE id = 15"))
