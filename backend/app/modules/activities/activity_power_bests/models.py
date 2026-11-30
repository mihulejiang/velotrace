"""Power-bests ORM model."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, DateTime, ForeignKey, func
from sqlalchemy.orm import Mapped, mapped_column

from core.database import Base


class ActivityPowerBests(Base):
    """A ride's best average power per duration, computed once from its power stream."""

    __tablename__ = "activity_power_bests"

    activity_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("activities.id", ondelete="CASCADE"),
        primary_key=True,
        comment="Activity the bests were computed from",
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
        comment="Owner of the activity",
    )
    bests: Mapped[dict[str, Any]] = mapped_column(
        JSON,
        nullable=False,
        comment="Best average power in watts keyed by duration in seconds; empty when the stream had no power",
    )
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        comment="When the bests were computed",
    )
