"""The notifications surface consumed by other modules.

Provider account changes are realtime only. Callers commit the account change
and its audit record before publishing the hint.
"""

import uuid
from datetime import date

from sqlalchemy.orm import Session

import modules.notifications.crud as notifications_crud
import modules.notifications.schema as notifications_schema
import modules.websocket.integration_service as websocket_integration


def push_notification(
    user_id: uuid.UUID,
    notification: notifications_schema.NotificationRead | None,
    ws_message: str,
    *,
    delete_on: date | None = None,
) -> None:
    """Send a realtime hint after the caller commits the change.

    Args:
        user_id: The recipient.
        notification: The committed notification, or None for a realtime-only provider message.
        ws_message: The websocket message type.
        delete_on: The deletion date after revocation, or None when the data stays.
    """
    message: dict[str, str | int] = {"message": ws_message}
    if notification is not None:
        message["notification_id"] = str(notification.id)
    if delete_on is not None:
        message["delete_on"] = delete_on.isoformat()
    websocket_integration.push_to_user(user_id, message)


def delete_notifications_naming_user(user_id: uuid.UUID, db: Session) -> None:
    """Stage deleting the notifications, whoever owns them, that name a user being erased.

    Args:
        user_id: The user whose name and username the notifications carry.
        db: Database session.
    """
    notifications_crud.delete_notifications_naming_user(user_id, db)
