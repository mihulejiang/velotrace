"""Local passwordless sign-in and desktop auth cookies without ``Secure``."""

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import jasil.testing as jasil_testing
import pytest

import core.exceptions as core_exceptions
import modules.auth.authentication.service as authentication_service
import modules.auth.computation as auth_computation
from tests._helpers.auth import MOCK_USER_ID


def _user(active: bool = True) -> SimpleNamespace:
    return SimpleNamespace(id=MOCK_USER_ID, username="alice", active=active, access_type="admin")


def _local_sign_in(*, username, desktop_mode, by_username=None, sole=None, ip_address="1.2.3.4"):
    with (
        patch.object(authentication_service.core_config.settings, "LOCAL_AUTO_SIGN_IN_USERNAME", username),
        patch.object(authentication_service.core_config.settings, "DESKTOP_MODE", desktop_mode),
        patch.object(
            authentication_service.users_integration, "get_user_by_username", return_value=by_username
        ) as get_by_username,
        patch.object(authentication_service.users_integration, "get_sole_active_user", return_value=sole) as get_sole,
        patch.object(authentication_service, "finish_login", return_value="tokens") as finish,
    ):
        try:
            result = authentication_service.local_sign_in(ip_address, "ua", MagicMock(), MagicMock(), device_id=None)
        except core_exceptions.NotFoundError as err:
            result = err
    return result, get_by_username, get_sole, finish


class TestDesktopLocalSignIn:
    @pytest.mark.parametrize("username", [None, "", "   ", "\t\n"])
    def test_desktop_signs_in_the_only_active_account(self, username):
        result, get_by_username, get_sole, finish = _local_sign_in(username=username, desktop_mode=True, sole=_user())

        assert result == "tokens"
        get_by_username.assert_not_called()
        get_sole.assert_called_once()
        assert finish.call_args.args[2].username == "alice"

    def test_desktop_without_a_sole_account_shows_the_login_page(self):
        result, _, _, finish = _local_sign_in(username=None, desktop_mode=True, sole=None)

        assert isinstance(result, core_exceptions.NotFoundError)
        finish.assert_not_called()

    @pytest.mark.parametrize("username", ["alice", "  alice  "])
    def test_a_configured_username_wins_over_the_sole_account(self, username):
        result, get_by_username, get_sole, _ = _local_sign_in(username=username, desktop_mode=True, by_username=_user())

        assert result == "tokens"
        get_by_username.assert_called_once()
        assert get_by_username.call_args.args[0] == "alice"
        get_sole.assert_not_called()

    @pytest.mark.parametrize("username", [None, "", "   ", "\t\n"])
    def test_off_outside_desktop_mode_when_no_username_is_set(self, username):
        with jasil_testing.capture_audit() as audit:
            result, get_by_username, get_sole, finish = _local_sign_in(
                username=username, desktop_mode=False, sole=_user()
            )

        assert isinstance(result, core_exceptions.NotFoundError)
        assert result.status_code == 404
        audit.assert_not_audited("auth.session.login")
        get_by_username.assert_not_called()
        get_sole.assert_not_called()
        finish.assert_not_called()

    @pytest.mark.parametrize("ip_address", ["127.0.0.1", "127.0.0.2", "::1", "::ffff:127.0.0.1", "testclient"])
    def test_non_desktop_signs_in_a_loopback_client(self, ip_address):
        result, get_by_username, get_sole, finish = _local_sign_in(
            username="alice", desktop_mode=False, by_username=_user(), ip_address=ip_address
        )

        assert result == "tokens"
        get_by_username.assert_called_once()
        get_sole.assert_not_called()
        assert finish.call_args.args[0] == ip_address

    @pytest.mark.parametrize("ip_address", ["192.168.1.2", "2001:db8::1", "::ffff:192.168.1.2", "unknown", "localhost"])
    def test_non_desktop_refuses_non_loopback_clients_before_account_lookup(self, ip_address):
        with jasil_testing.capture_audit() as audit, patch.object(authentication_service.logger, "warning") as warning:
            result, get_by_username, get_sole, finish = _local_sign_in(
                username="alice", desktop_mode=False, by_username=_user(), ip_address=ip_address
            )

        assert isinstance(result, core_exceptions.NotFoundError)
        assert result.detail == "Local sign-in is not enabled"
        get_by_username.assert_not_called()
        get_sole.assert_not_called()
        finish.assert_not_called()
        warning.assert_called_once_with(
            "Refused local auto sign-in from non-loopback client", extra={"ip_address": ip_address}
        )
        entry = audit.assert_audited("auth.session.login", outcome="denied")
        assert entry.details["method"] == "local"
        assert entry.details["reason"] == "non_loopback_client"


class TestDesktopCookies:
    @pytest.mark.parametrize("environment", ["production", "demo", "development"])
    def test_desktop_mode_never_asks_for_secure_cookies(self, environment):
        assert auth_computation.secure_cookie(environment, desktop_mode=True) is False
        assert auth_computation.host_cookie_name("refresh", environment, desktop_mode=True) == "refresh"

    def test_production_keeps_secure_cookies_outside_desktop_mode(self):
        assert auth_computation.secure_cookie("production", desktop_mode=False) is True
        assert auth_computation.host_cookie_name("refresh", "production", desktop_mode=False) == "__Host-refresh"
