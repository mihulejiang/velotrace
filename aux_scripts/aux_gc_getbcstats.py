"""Query Garmin Connect statistics interactively and display the selected day's sleep data."""

import datetime
import os
import sys
from getpass import getpass


def get_credentials() -> tuple[str, str]:
    """Prompt for a Garmin account when credentials are unavailable."""
    return input("Login e-mail: "), getpass("Enter password: ")


def get_mfa() -> str:
    """Prompt for the one-time code requested by Garmin."""
    return input("MFA one-time code: ")


def main() -> int:
    """Fetch statistics for the requested date."""
    from garminconnect import (
        Garmin,
        GarminConnectAuthenticationError,
        GarminConnectConnectionError,
        GarminConnectTooManyRequestsError,
    )

    try:
        date = datetime.datetime.strptime(input("Enter date (dd-mm-yyyy): "), "%d-%m-%Y").date().isoformat()
    except ValueError:
        sys.stderr.write("Enter a valid date in dd-mm-yyyy format.\n")
        return 1

    tokenstore = os.getenv("GARMINTOKENS") or ".garminconnect"
    try:
        api = Garmin()
        try:
            api.login(tokenstore)
        except (FileNotFoundError, GarminConnectAuthenticationError):
            email, password = os.getenv("EMAIL"), os.getenv("PASSWORD")
            if not email or not password:
                email, password = get_credentials()
            api = Garmin(email=email, password=password, is_cn=False, prompt_mfa=get_mfa)
            api.login(tokenstore)

        api.get_body_composition(date, date)
        daily_steps = api.get_daily_steps("2025-11-01", "2025-11-24")
        api.get_user_summary(date)
        sleep = api.get_sleep_data(date)
        api.get_stats_and_body(date)
    except (
        OSError,
        GarminConnectAuthenticationError,
        GarminConnectConnectionError,
        GarminConnectTooManyRequestsError,
    ) as err:
        sys.stderr.write(f"Garmin Connect request failed: {err}\n")
        return 1

    if not daily_steps or not daily_steps[0].get("totalSteps"):
        sys.stderr.write("No daily steps found.\n")
    sys.stdout.write(f"{sleep}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
