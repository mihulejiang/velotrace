"""The notifications surface consumed by other modules."""

import uuid

from sqlalchemy.orm import Session

import modules.notifications.crud as notifications_crud
import modules.notifications.service as notifications_service

# Keep the existing import for callers of the stored-notification contract.
push_notification = notifications_service.push_notification


def delete_notifications_naming_user(user_id: uuid.UUID, db: Session) -> None:
    """Stage deleting the notifications, whoever owns them, that name a user being erased.

    Args:
        user_id: The user whose name and username the notifications carry.
        db: Database session.
    """
    notifications_crud.delete_notifications_naming_user(user_id, db)
