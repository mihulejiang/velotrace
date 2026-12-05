"""Tests for the startup task that issues the first-run setup token."""

import logging
from unittest.mock import MagicMock, patch

import pytest
from jasil.backends.state_memory import MemoryState

import core.exceptions as core_exceptions
import core.logger as core_logger
import modules.auth.onboarding.scheduled_jobs as onboarding_scheduled_jobs
import modules.auth.onboarding.token_store as onboarding_token_store

_USERS = "modules.auth.onboarding.scheduled_jobs.users_integration"


@pytest.fixture
def state():
    memory = MemoryState()
    with (
        patch("modules.auth.onboarding.scheduled_jobs.platform_runtime.get_state", return_value=memory),
        patch("modules.auth.onboarding.scheduled_jobs.core_database.SessionLocal") as session_local,
    ):
        session_local.return_value.__enter__.return_value = MagicMock()
        yield memory


@patch(_USERS)
def test_with_no_account_it_mints_a_valid_token_and_tells_the_operator(users, state, caplog):
    users.any_user_exists.return_value = False

    with caplog.at_level(logging.WARNING, logger=core_logger.get_logger(onboarding_scheduled_jobs.__name__).name):
        token = onboarding_scheduled_jobs.issue_onboarding_token_if_needed()

    records = [r for r in caplog.records if hasattr(r, "setup_token")]
    assert len(records) == 1
    record = records[0]
    assert record.levelno == logging.WARNING
    assert record.console is True
    assert "setup_token" not in record.getMessage() and record.setup_token not in record.getMessage()
    assert onboarding_token_store.OnboardingTokenStore(state).exists(record.setup_token)
    assert token == record.setup_token


@patch(_USERS)
def test_with_an_account_it_mints_and_logs_nothing(users, state, caplog):
    users.any_user_exists.return_value = True

    with caplog.at_level(logging.DEBUG):
        assert onboarding_scheduled_jobs.issue_onboarding_token_if_needed() is None

    assert not [r for r in caplog.records if r.name.endswith("onboarding.scheduled_jobs")]
    assert list(state.iter_keys("velotrace:auth:onboarding:")) == []


class TestCreateDesktopOwnerIfNeeded:
    """The desktop app's first run creates its only account, so its user never sees setup or sign-in."""

    @pytest.fixture
    def db(self):
        with patch("modules.auth.onboarding.scheduled_jobs.core_database.SessionLocal") as session_local:
            db = MagicMock()
            session_local.return_value.__enter__.return_value = db
            yield db

    @patch(_USERS)
    def test_with_no_account_it_creates_the_owner_from_the_computers_user(self, users, db):
        users.any_user_exists.return_value = False

        created = onboarding_scheduled_jobs.create_desktop_owner_if_needed(
            "Rider One", "rider", "zh-Hans", "Asia/Shanghai"
        )

        assert created is True
        owner = users.stage_first_admin.call_args.args[0]
        assert (owner.name, owner.username, owner.email) == ("Rider One", "rider", "rider@example.com")
        assert len(owner.password) >= 32
        profile = users.edit_profile.call_args.args[1]
        assert profile.preferred_language == "zh-Hans"
        assert profile.timezone == "Asia/Shanghai"
        db.commit.assert_called_once()

    @patch(_USERS)
    def test_an_unknown_language_falls_back_to_english(self, users, db):
        users.any_user_exists.return_value = False

        onboarding_scheduled_jobs.create_desktop_owner_if_needed("Rider", "rider", "xx", None)

        assert users.edit_profile.call_args.args[1].preferred_language == "en"

    @patch(_USERS)
    def test_with_an_account_it_creates_nothing(self, users, db):
        users.any_user_exists.return_value = True

        assert onboarding_scheduled_jobs.create_desktop_owner_if_needed("Rider", "rider", "en", None) is False

        users.stage_first_admin.assert_not_called()
        db.commit.assert_not_called()

    @patch(_USERS)
    def test_an_account_created_first_wins(self, users, db):
        users.any_user_exists.return_value = False
        users.stage_first_admin.side_effect = core_exceptions.ConflictError("An account already exists")

        assert onboarding_scheduled_jobs.create_desktop_owner_if_needed("Rider", "rider", "en", None) is False

        db.rollback.assert_called_once()
        db.commit.assert_not_called()
