"""Startup work for first-run onboarding."""

import secrets

import jasil.runtime as platform_runtime

import core.database as core_database
import core.exceptions as core_exceptions
import core.logger as core_logger
import modules.auth.onboarding.token_store as onboarding_token_store
import modules.users.users.integration_service as users_integration
import modules.users.users.schema as users_schema

logger = core_logger.get_logger(__name__)


def issue_onboarding_token_if_needed() -> str | None:
    """Mint a setup token and tell the operator, while no account exists.

    Every web worker mints its own token and all of them are valid; only one onboarding can succeed, because the
    zero-user check runs again under a lock when the account is created. Nothing happens once an account exists.
    The desktop launcher calls it too, to open the setup page with the token filled in.

    Returns:
        The new token, or ``None`` when an account exists.
    """
    with core_database.SessionLocal() as db:
        onboarding_required = not users_integration.any_user_exists(db)
    if not onboarding_required:
        return None
    token = onboarding_token_store.OnboardingTokenStore(platform_runtime.get_state()).issue()
    logger.warning(
        "First-run onboarding required: no account exists yet. Open VeloTrace in a browser and enter the setup token",
        extra=core_logger.context(console=True, setup_token=token),
    )
    return token


def create_desktop_owner_if_needed(name: str, username: str, language: str, timezone: str | None) -> bool:
    """Create the desktop app's only account on first run, so its user never sees setup or sign-in.

    The desktop build serves one person on loopback and signs its sole account in without a password, so the account
    is an internal record: the password is random and never shown, and the address is a reserved example domain
    (the desktop app sends no mail). Nothing happens once an account exists.

    Args:
        name: Display name for the account.
        username: Username for the account; it must match the username pattern.
        language: BCP 47 tag of the computer's language; English when VeloTrace has no such translation.
        timezone: IANA timezone of the computer, or None when unknown.

    Returns:
        True when the account was created, False when one already existed.
    """
    with core_database.SessionLocal() as db:
        if users_integration.any_user_exists(db):
            return False
        owner = users_schema.FirstAdminCreate(
            name=name,
            username=username,
            email=f"{username}@example.com",
            password=secrets.token_urlsafe(32),
        )
        try:
            admin = users_integration.stage_first_admin(owner, db)
        except core_exceptions.ConflictError:
            db.rollback()
            return False
        known = {member.value for member in users_schema.Language}
        users_integration.edit_profile(
            admin.id,
            users_schema.ProfileUpdate(
                preferred_language=users_schema.Language(language if language in known else "en"),
                timezone=timezone,
            ),
            db,
            if_match="*",
        )
        db.commit()
    logger.info("Desktop app: created its local account", extra=core_logger.context(user_id=str(admin.id)))
    return True
