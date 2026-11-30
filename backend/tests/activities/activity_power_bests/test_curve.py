"""Tests for the power-bests computation."""

from datetime import datetime, timedelta

from modules.activities.activity_power_bests.curve import per_second, power_bests

START = datetime(2026, 11, 20, 7, 0, 0)


def _stream(samples: list[tuple[int, float]]) -> list[dict[str, object]]:
    """Waypoints at ``(seconds after the start, watts)``."""
    return [{"time": (START + timedelta(seconds=at)).isoformat(), "power": watts} for at, watts in samples]


class TestPerSecond:
    def test_holds_a_sample_until_the_next_one(self):
        assert per_second(_stream([(0, 100), (3, 200), (4, 300)])) == [100, 100, 100, 200, 300]

    def test_a_long_gap_is_a_stop(self):
        seconds = per_second(_stream([(0, 200), (40, 100)]))
        assert seconds[0] == 200
        assert seconds[1:40] == [0.0] * 39
        assert seconds[40] == 100

    def test_skips_unreadable_samples_and_orders_by_time(self):
        waypoints = [*_stream([(2, 300), (0, 100)]), {"time": "x", "power": 5}, {"time": START.isoformat()}]
        assert per_second(waypoints) == [100, 100, 300]

    def test_empty_stream(self):
        assert per_second([]) == []


class TestPowerBests:
    def test_best_average_per_duration(self):
        # 10 s at 100 W, then 5 s at 400 W, then 10 s at 100 W.
        stream = _stream([(0, 100), (10, 400), (15, 100), (24, 100)])
        bests = power_bests(stream)
        assert bests[1] == 400
        assert bests[5] == 400
        assert bests[10] == 250

    def test_leaves_out_durations_longer_than_the_ride(self):
        bests = power_bests(_stream([(0, 200), (59, 200)]))
        assert set(bests) == {1, 5, 10, 30, 60}

    def test_no_power_has_no_bests(self):
        assert power_bests(_stream([(0, 0), (30, 0)])) == {}
        assert power_bests([]) == {}
