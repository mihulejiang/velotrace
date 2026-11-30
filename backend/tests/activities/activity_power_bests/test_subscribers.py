"""Tests for the power-bests subscribers (activity.created)."""

import uuid
from unittest.mock import patch

from jasil.events import new_event

_SUB = "modules.activities.activity_power_bests.subscribers"
ACTIVITY = uuid.UUID(int=10)
OWNER = uuid.UUID(int=1)


def _event(payload):
    return new_event("activity.created", payload, source="test")


class TestOnActivityCreated:
    @patch(f"{_SUB}.core_database")
    @patch(f"{_SUB}.power_bests_service")
    def test_computes_for_the_created_activity(self, service, _db):
        from modules.activities.activity_power_bests.subscribers import on_activity_created_power_bests

        on_activity_created_power_bests(_event({"activity_id": str(ACTIVITY), "user_id": str(OWNER)}))

        args = service.compute_power_bests.call_args.args
        assert args[:2] == (ACTIVITY, OWNER)

    @patch(f"{_SUB}.power_bests_service")
    def test_swallows_a_malformed_event(self, service):
        from modules.activities.activity_power_bests.subscribers import on_activity_created_power_bests

        on_activity_created_power_bests(_event({"activity_id": "x", "user_id": str(OWNER)}))

        service.compute_power_bests.assert_not_called()
