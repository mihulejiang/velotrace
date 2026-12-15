"""Tests for the users_privacy_settings surface."""

import pytest

import modules.activities.activity.constants as activity_constants
import modules.users.users_privacy_settings.integration_service as privacy_integration
import modules.users.users_privacy_settings.schema as privacy_schema
from tests._helpers.auth import MOCK_USER_ID
from tests._helpers.db import create_sqlite_session


class TestResolveVisibility:
    @pytest.mark.parametrize(
        ("visibility", "expected"),
        [
            ("public", activity_constants.ActivityVisibility.PUBLIC),
            ("followers", activity_constants.ActivityVisibility.PRIVATE),
            ("private", activity_constants.ActivityVisibility.PRIVATE),
            (activity_constants.ActivityVisibility.PUBLIC, activity_constants.ActivityVisibility.PUBLIC),
            (activity_constants.ActivityVisibility.FOLLOWERS, activity_constants.ActivityVisibility.PRIVATE),
            (activity_constants.ActivityVisibility.PRIVATE, activity_constants.ActivityVisibility.PRIVATE),
        ],
    )
    def test_known_levels(self, visibility, expected):
        assert privacy_integration.resolve_visibility(visibility) is expected

    @pytest.mark.parametrize("visibility", [None, "", "everyone", "PUBLIC"])
    def test_unset_or_unrecognized_fails_closed_to_private(self, visibility):
        assert privacy_integration.resolve_visibility(visibility) is activity_constants.ActivityVisibility.PRIVATE


class TestEditPrivacySettings:
    def test_followers_is_saved_as_private_and_unrelated_patches_preserve_the_default(self):
        with create_sqlite_session() as db:
            privacy_integration.create_privacy_settings(MOCK_USER_ID, db)
            for fields, expected in [
                ({"default_activity_visibility": "public"}, "public"),
                ({"hide_activity_map": True}, "public"),
                ({"default_activity_visibility": "followers"}, "private"),
            ]:
                update = privacy_schema.UserPrivacySettingsUpdate(**fields)
                updated = privacy_integration.edit_privacy_settings(MOCK_USER_ID, update, db, if_match="*")
                assert updated.default_activity_visibility == expected
            assert updated.hide_activity_map is True
        db.get_bind().dispose()
