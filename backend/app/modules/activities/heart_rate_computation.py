"""Heart-rate references shared by ride zones and training load."""

from datetime import date

_DEFAULT_MAX_HEART_RATE = 220


def estimate_max_heart_rate(birthdate: date, today: date) -> int:
    """Estimate a maximum from completed years when the athlete's setting is absent.

    Args:
        birthdate: The athlete's date of birth.
        today: The current calendar day in the athlete's timezone.

    Returns:
        Estimated maximum in bpm, 220 minus the athlete's age in years.
    """
    had_birthday = (today.month, today.day) >= (birthdate.month, birthdate.day)
    age = today.year - birthdate.year - (0 if had_birthday else 1)
    return _DEFAULT_MAX_HEART_RATE - age
