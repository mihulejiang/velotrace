"""Register the retained GPX sensor repair

Revision ID: 287b03d6adc2
Revises: 5b7e2f9a1c40
Create Date: 2026-12-09 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "287b03d6adc2"
down_revision: str | None = "5b7e2f9a1c40"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Register data migration 16 as not executed."""
    op.execute(
        sa.text(
            "INSERT INTO migrations (id, name, description, executed) VALUES "
            "(16, 'GPX sensor repair', 'Reparse GPX sensors and correct unedited default sport', false) "
            "ON CONFLICT (id) DO UPDATE SET executed = false"
        )
    )


def downgrade() -> None:
    """Remove the data migration 16 record; the repaired metrics stay."""
    op.execute(sa.text("DELETE FROM migrations WHERE id = 16"))
