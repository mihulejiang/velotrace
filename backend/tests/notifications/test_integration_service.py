"""Tests for the notifications surface consumed by other modules."""

import json
import uuid
from datetime import UTC, datetime
from unittest.mock import patch

import modules.notifications.constants as notifications_constants
import modules.notifications.integration_service as notifications_integration
import modules.notifications.schema as notifications_schema

_ID_1 = uuid.uuid4()
_ID_7 = uuid.uuid4()


def test_delete_notifications_naming_user_stages_through_the_crud(mock_db):
    with patch(
        "modules.notifications.integration_service.notifications_crud.delete_notifications_naming_user"
    ) as delete:
        notifications_integration.delete_notifications_naming_user(_ID_7, mock_db)

    delete.assert_called_once_with(_ID_7, mock_db)
    mock_db.commit.assert_not_called()


def test_the_realtime_hint_is_json_serialisable_and_carries_the_notification_id():
    notification = notifications_schema.ActivityNotificationRead(
        id=uuid.uuid4(),
        user_id=_ID_1,
        created_at=datetime.now(UTC),
        type=notifications_constants.NotificationType.NEW_ACTIVITY,
        options=notifications_schema.ActivityNotificationOptions(activity_id=uuid.uuid4()),
    )
    with patch("modules.notifications.service.websocket_integration.push_to_user") as push:
        notifications_integration.push_notification(
            _ID_1, notification, notifications_constants.NEW_ACTIVITY_WS_MESSAGE
        )

    push.assert_called_once_with(
        _ID_1, {"message": "NEW_ACTIVITY_NOTIFICATION", "notification_id": str(notification.id)}
    )
    assert json.loads(json.dumps(push.call_args.args[1]))["notification_id"] == str(notification.id)
