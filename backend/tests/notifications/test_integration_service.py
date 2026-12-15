"""Tests for the notifications surface consumed by other modules."""

import json
import uuid
from datetime import date
from unittest.mock import MagicMock, patch

import modules.notifications.constants as notifications_constants
import modules.notifications.integration_service as notifications_integration

_ID_1 = uuid.uuid4()
_ID_7 = uuid.uuid4()


def test_garmin_unlink_pushes_only_the_realtime_message():
    with patch.object(notifications_integration.websocket_integration, "push_to_user") as push:
        notifications_integration.push_notification(_ID_1, None, notifications_constants.GARMIN_UNLINKED_WS_MESSAGE)

    push.assert_called_once_with(_ID_1, {"message": notifications_constants.GARMIN_UNLINKED_WS_MESSAGE})


def test_strava_token_rejection_does_not_include_a_deletion_date():
    with patch.object(notifications_integration.websocket_integration, "push_to_user") as push:
        notifications_integration.push_notification(_ID_1, None, notifications_constants.STRAVA_UNLINKED_WS_MESSAGE)

    push.assert_called_once_with(_ID_1, {"message": notifications_constants.STRAVA_UNLINKED_WS_MESSAGE})


def test_a_revoked_strava_notice_carries_the_day_the_data_is_deleted():
    with patch.object(notifications_integration.websocket_integration, "push_to_user") as push:
        notifications_integration.push_notification(
            _ID_1, None, notifications_constants.STRAVA_UNLINKED_WS_MESSAGE, delete_on=date(2026, 11, 12)
        )

    push.assert_called_once_with(
        _ID_1, {"message": notifications_constants.STRAVA_UNLINKED_WS_MESSAGE, "delete_on": "2026-11-12"}
    )


def test_strava_data_deletion_pushes_only_the_realtime_message():
    with patch.object(notifications_integration.websocket_integration, "push_to_user") as push:
        notifications_integration.push_notification(_ID_1, None, notifications_constants.STRAVA_DATA_DELETED_WS_MESSAGE)

    push.assert_called_once_with(_ID_1, {"message": notifications_constants.STRAVA_DATA_DELETED_WS_MESSAGE})


def test_delete_notifications_naming_user_stages_through_the_crud(mock_db):
    with patch(
        "modules.notifications.integration_service.notifications_crud.delete_notifications_naming_user"
    ) as delete:
        notifications_integration.delete_notifications_naming_user(_ID_7, mock_db)

    delete.assert_called_once_with(_ID_7, mock_db)
    mock_db.commit.assert_not_called()


def test_the_realtime_hint_is_json_serialisable_and_carries_the_notification_id():
    notification = MagicMock(id=uuid.uuid4())
    with patch("modules.notifications.integration_service.websocket_integration.push_to_user") as push:
        notifications_integration.push_notification(_ID_1, notification, "NEW_ACTIVITY_NOTIFICATION")

    hint = push.call_args.args[1]
    assert json.loads(json.dumps(hint))["notification_id"] == str(notification.id)
