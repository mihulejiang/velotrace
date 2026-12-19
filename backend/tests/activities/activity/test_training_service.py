"""Tests for training load and personal records."""

import uuid
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from modules.activities.activity.constants import TrainingLoadSource
from modules.activities.activity.contracts import ActivityTrainingRef
from modules.activities.activity.training_service import daily_loads, ride_load

_SVC = "modules.activities.activity.training_service"
USER = uuid.UUID(int=1)


def _ride(
    day: date, *, seconds: float = 3600, np: int | None = None, hr: int | None = None, distance: int = 30000
) -> ActivityTrainingRef:
    return ActivityTrainingRef(
        id=uuid.uuid4(),
        name="ride",
        local_date=day,
        timer_seconds=seconds,
        distance_m=distance,
        elevation_gain_m=300,
        normalized_power=np,
        average_hr=hr,
    )


class TestRideLoad:
    def test_an_hour_at_ftp_is_100(self):
        load, intensity, source = ride_load(_ride(date(2026, 11, 1), np=250), ftp=250, max_hr=190, resting_hr=60)
        assert load == pytest.approx(100)
        assert intensity == pytest.approx(1.0)
        assert source is TrainingLoadSource.POWER

    def test_power_load_grows_with_the_square_of_intensity(self):
        ride = _ride(date(2026, 11, 1), seconds=7200, np=200)
        load, intensity, _ = ride_load(ride, ftp=250, max_hr=None, resting_hr=60)
        assert intensity == pytest.approx(0.8)
        assert load == pytest.approx(2 * 0.64 * 100)

    def test_falls_back_to_heart_rate_without_power(self):
        # An hour at the threshold heart rate (0.9 * 190 = 171) is 100.
        load, intensity, source = ride_load(_ride(date(2026, 11, 1), hr=171), ftp=250, max_hr=190, resting_hr=60)
        assert load == pytest.approx(100)
        assert intensity is None
        assert source is TrainingLoadSource.HEART_RATE

    def test_falls_back_to_heart_rate_without_an_ftp(self):
        _, _, source = ride_load(_ride(date(2026, 11, 1), np=250, hr=150), ftp=None, max_hr=190, resting_hr=60)
        assert source is TrainingLoadSource.HEART_RATE

    def test_easier_heart_rate_is_less_load(self):
        easy, _, _ = ride_load(_ride(date(2026, 11, 1), hr=120), ftp=None, max_hr=190, resting_hr=60)
        hard, _, _ = ride_load(_ride(date(2026, 11, 1), hr=165), ftp=None, max_hr=190, resting_hr=60)
        assert 0 < easy < hard < 100

    @pytest.mark.parametrize(
        ("ride", "ftp", "max_hr"),
        [
            (_ride(date(2026, 11, 1)), 250, 190),
            (_ride(date(2026, 11, 1), np=250), None, None),
            (_ride(date(2026, 11, 1), seconds=0, np=250), 250, 190),
            (_ride(date(2026, 11, 1), hr=150), None, 55),
            (_ride(date(2026, 11, 1), hr=150), None, 65),  # 0.9 * 65 < resting_hr (60): would yield negative TSS
        ],
    )
    def test_no_load_without_what_either_method_needs(self, ride, ftp, max_hr):
        assert ride_load(ride, ftp=ftp, max_hr=max_hr, resting_hr=60) is None

    def test_threshold_equal_to_resting_hr_returns_none_instead_of_zero_division(self):
        # 0.9 * 70 == 63 == resting_hr -> threshold == 0; must not raise ZeroDivisionError.
        assert ride_load(_ride(date(2026, 11, 1), hr=68), ftp=None, max_hr=70, resting_hr=63) is None


class TestDailyLoads:
    def test_one_entry_per_day_of_the_window(self):
        days = daily_loads({}, date(2026, 11, 1), date(2026, 11, 30))
        assert len(days) == 30
        assert days[0].date == date(2026, 11, 1)
        assert all(day.fitness == day.fatigue == day.form == 0 for day in days)

    def test_fatigue_reacts_faster_than_fitness_and_form_starts_from_the_day_before(self):
        start = date(2026, 11, 1)
        days = daily_loads({start: 100.0}, start, start + timedelta(days=1))
        assert days[0].load == 100
        assert days[0].fatigue == pytest.approx(100 / 7, abs=0.1)
        assert days[0].fitness == pytest.approx(100 / 42, abs=0.1)
        assert days[0].form == 0
        assert days[1].form == pytest.approx(days[0].fitness - days[0].fatigue, abs=0.1)

    def test_earlier_loads_warm_the_averages_up(self):
        start = date(2026, 11, 1)
        days = daily_loads({start - timedelta(days=10): 100.0}, start, start)
        assert days[0].fitness > 0
        assert days[0].load == 0


class TestBuildTrainingLoad:
    @pytest.mark.parametrize(
        ("np", "seconds", "intensity", "load"),
        [(225, 3600, 1.12, 126.6), (207, 3600, 1.04, 107.1), (100, 324, 0.5, 2.2)],
    )
    @patch(f"{_SVC}.training_crud")
    @patch(f"{_SVC}.health_sleep_integration")
    @patch(f"{_SVC}.users_integration")
    def test_rounds_only_the_reported_values_to_even(self, users, sleep, crud, np, seconds, intensity, load):
        from modules.activities.activity.training_service import build_training_load

        day = date(2026, 6, 1)
        users.local_today.return_value = day
        users.require_user.return_value = SimpleNamespace(ftp=200, max_heart_rate=None, birthdate=None)
        sleep.get_latest_resting_heart_rate.return_value = None
        crud.get_training_refs.return_value = [_ride(day, np=np, seconds=seconds)]
        result = build_training_load(USER, MagicMock(), start_date=day, end_date=day)

        assert result.rides[0].intensity_factor == intensity
        assert result.rides[0].load == result.days[0].load == load

    @patch(f"{_SVC}.training_crud")
    @patch(f"{_SVC}.health_sleep_integration")
    @patch(f"{_SVC}.users_integration")
    def test_window_rides_and_references(self, users, sleep, crud):
        from modules.activities.activity.training_service import build_training_load

        users.local_today.return_value = date(2026, 11, 30)
        users.require_user.return_value = SimpleNamespace(ftp=250, max_heart_rate=190, birthdate=date(1986, 6, 2))
        sleep.get_latest_resting_heart_rate.return_value = None
        crud.get_training_refs.return_value = [
            _ride(date(2026, 8, 1), np=250),  # warm-up only
            _ride(date(2026, 11, 20), np=250),
            _ride(date(2026, 11, 28), hr=171),
            _ride(date(2026, 11, 29)),  # neither power nor heart rate
        ]

        result = build_training_load(USER, MagicMock())

        assert (result.start_date, result.end_date) == (date(2026, 9, 2), date(2026, 11, 30))
        assert len(result.days) == 90
        assert result.max_heart_rate_bpm == 190
        assert result.max_heart_rate_estimated is False
        assert result.resting_heart_rate_bpm == 60
        assert result.has_measured_resting_heart_rate is False
        assert [(ride.date, ride.source) for ride in result.rides] == [
            (date(2026, 11, 20), TrainingLoadSource.POWER),
            (date(2026, 11, 28), TrainingLoadSource.HEART_RATE),
        ]
        assert result.rides_without_load == 1
        assert result.days[0].fitness > 0  # the August ride warmed fitness up
        warmup_start = crud.get_training_refs.call_args.args[1]
        assert warmup_start == date(2026, 9, 2) - timedelta(days=252)

    @patch(f"{_SVC}.users_integration")
    def test_refuses_a_window_over_two_years(self, users):
        from core.exceptions import InvalidInputError
        from modules.activities.activity.training_service import build_training_load

        with pytest.raises(InvalidInputError):
            build_training_load(USER, MagicMock(), start_date=date(2020, 1, 1), end_date=date(2026, 1, 1))

    @patch(f"{_SVC}.training_crud")
    @patch(f"{_SVC}.health_sleep_integration")
    @patch(f"{_SVC}.users_integration")
    def test_history_and_ride_detail_use_the_same_last_90_local_days(self, users, sleep, crud):
        from modules.activities.activity.training_service import build_training_load

        db = MagicMock()
        today = date(2026, 11, 30)
        day = date(2026, 10, 1)
        users.local_today.return_value = today
        users.require_user.return_value = SimpleNamespace(ftp=None, max_heart_rate=190, birthdate=None)
        sleep.get_latest_resting_heart_rate.side_effect = lambda _, since, until, db: 48 if until == today else 66
        crud.get_training_refs.return_value = [_ride(day, hr=145)]

        history = build_training_load(USER, db)
        detail = build_training_load(USER, db, start_date=day - timedelta(days=1), end_date=day + timedelta(days=1))

        assert detail.rides == history.rides
        assert detail.resting_heart_rate_bpm == history.resting_heart_rate_bpm == 48
        assert detail.has_measured_resting_heart_rate is True
        sleep.get_latest_resting_heart_rate.assert_called_with(USER, today - timedelta(days=89), today, db)

    @pytest.mark.parametrize(
        ("birthday", "expected_max"),
        [(date(1986, 6, 2), 180), (date(1986, 6, 3), 181), (None, None)],
    )
    @patch(f"{_SVC}.training_crud")
    @patch(f"{_SVC}.health_sleep_integration")
    @patch(f"{_SVC}.users_integration")
    def test_age_fallback_uses_completed_years_today(self, users, sleep, crud, birthday, expected_max):
        from modules.activities.activity.training_service import build_training_load

        users.local_today.return_value = date(2026, 6, 2)
        users.require_user.return_value = SimpleNamespace(ftp=None, max_heart_rate=None, birthdate=birthday)
        sleep.get_latest_resting_heart_rate.return_value = None
        day = date(2026, 6, 1)
        crud.get_training_refs.return_value = [_ride(day, hr=162)]

        result = build_training_load(USER, MagicMock(), start_date=day, end_date=day)

        assert result.max_heart_rate_bpm == expected_max
        assert result.max_heart_rate_estimated is (birthday is not None)
        if birthday is None:
            assert result.rides_without_load == 1
            assert result.rides == []
        else:
            assert result.rides_without_load == 0
            assert result.rides[0].source is TrainingLoadSource.HEART_RATE
            if expected_max == 180:
                assert result.rides[0].load == 100


class TestPersonalRecords:
    @patch(f"{_SVC}.training_crud")
    def test_maps_each_record_to_its_value(self, crud):
        from modules.activities.activity.training_service import build_personal_records

        longest = _ride(date(2026, 11, 28), seconds=22978, distance=155500)
        crud.get_record_refs.return_value = {"distance": longest, "moving_time": longest}

        records = build_personal_records(USER, MagicMock())

        assert records.longest_distance.value == 155500
        assert records.longest_moving_time.value == 22978
        assert records.longest_distance.activity_id == longest.id
        assert records.most_elevation_gain is None
