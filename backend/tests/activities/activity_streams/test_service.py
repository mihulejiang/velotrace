"""Tests for the activity streams service layer.

Streams mask per stream *type* rather than by a single parent flag, so unlike the
sibling child resources this service resolves the parent activity and filters,
then cuts the masked result into the shared page envelope.
"""

import uuid
from unittest.mock import MagicMock, patch

import pytest

import core.exceptions as core_exceptions
import modules.activities.activity_streams.schema as activity_streams_schema

ACTIVITY_ID = uuid.UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
OWNER_ID = uuid.UUID("00000000-0000-4000-8000-000000000001")
OTHER_ID = uuid.UUID("00000000-0000-4000-8000-000000000002")
STRANGER_ID = uuid.UUID("00000000-0000-4000-8000-000000000099")
STREAM_ID = uuid.UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")


def _stream(stream_type: int):
    return activity_streams_schema.ActivityStreamsRead(
        id=uuid.UUID(int=stream_type),
        activity_id=ACTIVITY_ID,
        stream_type=stream_type,
        stream_waypoints=[],
    )


class TestListActivityStreams:
    @patch("modules.activities.activity_streams.service._max_heart_rate_of", return_value=None)
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_owner_gets_every_stream_unfiltered(self, mock_gate, mock_crud, _max_hr):
        from modules.activities.activity_streams import service

        streams = [_stream(1), _stream(2)]
        mock_gate.resolve_readable_parent.return_value = MagicMock(user_id=OWNER_ID)
        mock_crud.get_activity_streams.return_value = streams

        page = service.list_activity_streams(ACTIVITY_ID, OWNER_ID, MagicMock())

        assert (page.items, page.total) == (streams, 2)

    @patch("modules.activities.activity_streams.service._max_heart_rate_of", return_value=None)
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_the_total_counts_only_what_the_page_could_hold(self, mock_gate, mock_crud, _max_hr):
        """The window is cut in Python, after the mask, so the total matches it."""
        from modules.activities.activity_streams import service

        mock_gate.resolve_readable_parent.return_value = MagicMock(user_id=OWNER_ID)
        mock_crud.get_activity_streams.return_value = [_stream(1), _stream(2), _stream(3)]

        page = service.list_activity_streams(ACTIVITY_ID, OWNER_ID, MagicMock(), page_number=2, num_records=2)

        assert ([s.stream_type for s in page.items], page.total, page.next) == ([3], 3, None)

    @patch("modules.activities.activity_streams.service._filter_visible_streams")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_non_owner_gets_the_masked_set(self, mock_gate, mock_crud, mock_filter):
        from modules.activities.activity_streams import service

        activity = MagicMock(user_id=OTHER_ID)
        mock_gate.resolve_readable_parent.return_value = activity
        mock_crud.get_activity_streams.return_value = [_stream(1)]
        mock_filter.return_value = []

        page = service.list_activity_streams(ACTIVITY_ID, OWNER_ID, MagicMock())

        assert (page.items, page.total) == ([], 0)
        mock_filter.assert_called_once_with([mock_crud.get_activity_streams.return_value[0]], activity)

    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_invisible_activity_never_touches_persistence(self, mock_gate, mock_crud):
        from modules.activities.activity_streams import service

        mock_gate.resolve_readable_parent.return_value = None

        page = service.list_activity_streams(ACTIVITY_ID, OWNER_ID, MagicMock())

        assert (page.items, page.total) == ([], 0)
        mock_crud.get_activity_streams.assert_not_called()


class TestGetActivityStream:
    @patch("modules.activities.activity_streams.service._is_stream_hidden")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_hidden_stream_is_none_for_a_non_owner(self, mock_gate, mock_crud, mock_hidden):
        from modules.activities.activity_streams import service

        mock_gate.resolve_readable_parent.return_value = MagicMock(user_id=OTHER_ID)
        mock_crud.get_activity_stream_by_type.return_value = _stream(1)
        mock_hidden.return_value = True

        with pytest.raises(core_exceptions.NotFoundError):
            service.get_activity_stream(ACTIVITY_ID, 1, OWNER_ID, MagicMock())

    @patch("modules.activities.activity_streams.service._max_heart_rate_of", return_value=None)
    @patch("modules.activities.activity_streams.service._is_stream_hidden")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_owner_sees_a_hidden_stream(self, mock_gate, mock_crud, mock_hidden, _max_hr):
        from modules.activities.activity_streams import service

        stream = _stream(1)
        mock_gate.resolve_readable_parent.return_value = MagicMock(user_id=OWNER_ID)
        mock_crud.get_activity_stream_by_type.return_value = stream
        mock_hidden.return_value = True

        assert service.get_activity_stream(ACTIVITY_ID, 1, OWNER_ID, MagicMock()) is stream

    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_missing_stream_is_none(self, mock_gate, mock_crud):
        from modules.activities.activity_streams import service

        mock_gate.resolve_readable_parent.return_value = MagicMock(user_id=OWNER_ID)
        mock_crud.get_activity_stream_by_type.return_value = None

        with pytest.raises(core_exceptions.NotFoundError):
            service.get_activity_stream(ACTIVITY_ID, 1, OWNER_ID, MagicMock())


class TestPublicStreams:
    @patch("modules.activities.activity_streams.service._filter_visible_streams")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_public_list_is_always_masked(self, mock_gate, mock_crud, mock_filter):
        """An anonymous caller is never the owner, so the mask always applies."""
        from modules.activities.activity_streams import service

        activity = MagicMock()
        mock_gate.resolve_public_parent.return_value = activity
        mock_crud.get_activity_streams.return_value = [_stream(1)]
        mock_filter.return_value = []

        page = service.list_public_activity_streams(ACTIVITY_ID, MagicMock())

        assert (page.items, page.total) == ([], 0)
        mock_filter.assert_called_once()

    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_non_public_activity_never_touches_persistence(self, mock_gate, mock_crud):
        from modules.activities.activity_streams import service

        mock_gate.resolve_public_parent.return_value = None

        page = service.list_public_activity_streams(ACTIVITY_ID, MagicMock())

        assert (page.items, page.total) == ([], 0)
        with pytest.raises(core_exceptions.NotFoundError):
            service.get_public_activity_stream(ACTIVITY_ID, 1, MagicMock())
        mock_crud.get_activity_streams.assert_not_called()
        mock_crud.get_activity_stream_by_type.assert_not_called()

    @patch("modules.activities.activity_streams.service._is_stream_hidden")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_public_hidden_stream_is_none(self, mock_gate, mock_crud, mock_hidden):
        from modules.activities.activity_streams import service

        mock_gate.resolve_public_parent.return_value = MagicMock()
        mock_crud.get_activity_stream_by_type.return_value = _stream(1)
        mock_hidden.return_value = True

        with pytest.raises(core_exceptions.NotFoundError):
            service.get_public_activity_stream(ACTIVITY_ID, 1, MagicMock())


_EVERY_FLAG = (
    "hide_start_time",
    "hide_location",
    "hide_map",
    "hide_hr",
    "hide_power",
    "hide_cadence",
    "hide_elevation",
    "hide_speed",
    "hide_pace",
    "hide_laps",
    "hide_workout_sets_steps",
    "hide_gear",
)


class TestStreamMask:
    """The per-type mask: each stream type is gated by its own parent flag."""

    def test_a_stream_is_hidden_by_its_own_flag_only(self):
        from modules.activities.activity_streams import constants, service

        activity = MagicMock(hide_hr=True, hide_map=False)

        assert service._is_stream_hidden(activity, constants.STREAM_TYPE_HR) is True
        assert service._is_stream_hidden(activity, constants.STREAM_TYPE_MAP) is False

    def test_a_stream_type_without_a_rule_is_hidden(self):
        """A type the mask does not know is withheld, so a new stream type cannot ship visible by omission."""
        from modules.activities.activity_streams import service

        assert service._is_stream_hidden(MagicMock(), 999) is True

    def test_every_stored_stream_type_has_a_rule(self):
        from modules.activities.activity_streams import constants, service

        stored = {value for name, value in vars(constants).items() if name.startswith("STREAM_TYPE_")}

        assert set(service._STREAM_HIDE_MAP) == stored

    def test_no_flag_hides_the_temperature(self):
        """There is no ``hide_temperature``: ambient temperature is none of the data a flag covers."""
        from modules.activities.activity_streams import constants, service

        activity = MagicMock(**dict.fromkeys(_EVERY_FLAG, True))

        assert service._is_stream_hidden(activity, constants.STREAM_TYPE_TEMPERATURE) is False

    def test_filter_keeps_only_the_visible_streams(self):
        from modules.activities.activity_streams import constants, service

        activity = MagicMock(hide_hr=True, hide_map=False)
        streams = [_stream(constants.STREAM_TYPE_HR), _stream(constants.STREAM_TYPE_MAP)]

        visible = service._filter_visible_streams(streams, activity)

        assert [s.stream_type for s in visible] == [constants.STREAM_TYPE_MAP]


def _timed_stream(stream_type: int = 2) -> activity_streams_schema.ActivityStreamsRead:
    return activity_streams_schema.ActivityStreamsRead(
        id=uuid.UUID(int=stream_type),
        activity_id=ACTIVITY_ID,
        stream_type=stream_type,
        stream_waypoints=[
            {"time": "2024-01-15T08:00:00Z", "power": 200},
            {"time": "2024-01-15T08:00:01Z", "power": 210},
        ],
    )


def _hidden_start(user_id: uuid.UUID = STRANGER_ID) -> MagicMock:
    return MagicMock(user_id=user_id, hide_start_time=True, hide_power=False)


class TestSampleTimes:
    """Every sample carries an absolute instant, so ``hide_start_time`` withholds them too."""

    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_a_non_owner_list_drops_the_times_and_keeps_the_values(self, mock_gate, mock_crud):
        from modules.activities.activity_streams import service

        mock_gate.resolve_readable_parent.return_value = _hidden_start()
        mock_crud.get_activity_streams.return_value = [_timed_stream()]

        page = service.list_activity_streams(ACTIVITY_ID, OWNER_ID, MagicMock())

        assert page.items[0].stream_waypoints == [{"power": 200}, {"power": 210}]

    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_a_non_owner_single_read_drops_the_times(self, mock_gate, mock_crud):
        from modules.activities.activity_streams import service

        mock_gate.resolve_readable_parent.return_value = _hidden_start()
        mock_crud.get_activity_stream_by_type.return_value = _timed_stream()

        stream = service.get_activity_stream(ACTIVITY_ID, 2, OWNER_ID, MagicMock())

        assert stream.stream_waypoints == [{"power": 200}, {"power": 210}]

    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_public_reads_drop_the_times(self, mock_gate, mock_crud):
        from modules.activities.activity_streams import service

        mock_gate.resolve_public_parent.return_value = _hidden_start()
        mock_crud.get_activity_streams.return_value = [_timed_stream()]
        mock_crud.get_activity_stream_by_type.return_value = _timed_stream()

        page = service.list_public_activity_streams(ACTIVITY_ID, MagicMock())
        stream = service.get_public_activity_stream(ACTIVITY_ID, 2, MagicMock())

        assert page.items[0].stream_waypoints == [{"power": 200}, {"power": 210}]
        assert stream.stream_waypoints == [{"power": 200}, {"power": 210}]

    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_the_owner_keeps_the_times(self, mock_gate, mock_crud):
        from modules.activities.activity_streams import service

        mock_gate.resolve_readable_parent.return_value = _hidden_start(user_id=OWNER_ID)
        mock_crud.get_activity_streams.return_value = [_timed_stream()]
        mock_crud.get_activity_stream_by_type.return_value = _timed_stream()

        page = service.list_activity_streams(ACTIVITY_ID, OWNER_ID, MagicMock())
        stream = service.get_activity_stream(ACTIVITY_ID, 2, OWNER_ID, MagicMock())

        assert page.items[0].stream_waypoints == _timed_stream().stream_waypoints
        assert stream.stream_waypoints == _timed_stream().stream_waypoints

    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_a_non_owner_keeps_the_times_when_the_start_is_shown(self, mock_gate, mock_crud):
        from modules.activities.activity_streams import service

        mock_gate.resolve_readable_parent.return_value = MagicMock(
            user_id=STRANGER_ID, hide_start_time=False, hide_power=False
        )
        mock_crud.get_activity_streams.return_value = [_timed_stream()]

        page = service.list_activity_streams(ACTIVITY_ID, OWNER_ID, MagicMock())

        assert page.items[0].stream_waypoints == _timed_stream().stream_waypoints


def _hr_stream(waypoints=None) -> activity_streams_schema.ActivityStreamsRead:
    return activity_streams_schema.ActivityStreamsRead(
        id=STREAM_ID,
        activity_id=ACTIVITY_ID,
        stream_type=1,
        stream_waypoints=waypoints if waypoints is not None else [{"hr": 100}, {"hr": 150}, {"hr": 180}],
    )


class TestZonesAreComputedWhenServed:
    """Zones follow the owner's current thresholds; nothing is stored, so nothing goes stale."""

    @pytest.fixture
    def parent(self):
        return MagicMock(user_id=OWNER_ID, total_timer_time=3.0)

    @patch("modules.activities.activity_streams.service.server_settings_integration")
    @patch("modules.activities.activity_streams.service.users_integration.get_user")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_hidden_start_preserves_zone_durations_without_exposing_timestamps(
        self, mock_gate, mock_crud, mock_get_user, settings, parent
    ):
        from modules.activities.activity_streams import service

        parent.hide_start_time = True
        parent.hide_hr = False
        parent.total_timer_time = 60
        mock_gate.resolve_readable_parent.return_value = parent
        mock_gate.resolve_public_parent.return_value = parent
        mock_get_user.return_value = MagicMock(max_heart_rate=200)
        settings.public_shareable_links_user_info_enabled.return_value = True
        hr = _hr_stream([{"time": 0, "hr": 100}, {"time": 5, "hr": 180}])
        mock_crud.get_activity_streams.return_value = [hr]
        mock_crud.get_activity_stream_by_type.return_value = hr
        db = MagicMock()

        for stream in [
            service.list_activity_streams(ACTIVITY_ID, OTHER_ID, db).items[0],
            service.get_activity_stream(ACTIVITY_ID, 1, OTHER_ID, db),
            service.list_public_activity_streams(ACTIVITY_ID, db).items[0],
            service.get_public_activity_stream(ACTIVITY_ID, 1, db),
        ]:
            assert stream.stream_waypoints == [{"hr": 100}, {"hr": 180}]
            assert stream.zone_percentages.hr["zone_1"]["time_seconds"] == 5
            assert stream.zone_percentages.hr["zone_5"]["time_seconds"] == 1

    @patch("modules.activities.activity_streams.service.users_integration.get_user")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_an_hr_stream_carries_its_breakdown(self, mock_gate, mock_crud, mock_get_user, parent):
        from modules.activities.activity_streams import service

        mock_get_user.return_value = MagicMock(max_heart_rate=200, birthdate=None, timezone="UTC")
        mock_gate.resolve_readable_parent.return_value = parent
        mock_crud.get_activity_stream_by_type.return_value = _hr_stream()

        stream = service.get_activity_stream(ACTIVITY_ID, 1, OWNER_ID, MagicMock())

        hr = stream.zone_percentages.hr
        # 100 < 120 (zone 1), 150 in [140,160) (zone 3), 180 >= 180 (zone 5)
        assert [hr[f"zone_{n}"]["percent"] for n in range(1, 6)] == [33.33, 0.0, 33.33, 0.0, 33.33]

    @patch("modules.activities.activity_streams.service.users_integration.get_user")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_a_changed_max_heart_rate_is_reflected_on_the_next_read(self, mock_gate, mock_crud, mock_get_user, parent):
        """The regression the stored design had: a profile edit left old activities on the old zones."""
        from modules.activities.activity_streams import service

        mock_gate.resolve_readable_parent.return_value = parent
        mock_crud.get_activity_stream_by_type.return_value = _hr_stream()

        mock_get_user.return_value = MagicMock(max_heart_rate=200, birthdate=None, timezone="UTC")
        before = service.get_activity_stream(ACTIVITY_ID, 1, OWNER_ID, MagicMock()).zone_percentages
        mock_get_user.return_value = MagicMock(max_heart_rate=150, birthdate=None, timezone="UTC")
        after = service.get_activity_stream(ACTIVITY_ID, 1, OWNER_ID, MagicMock()).zone_percentages

        assert before != after

    @patch("modules.activities.activity_streams.service.users_integration.get_user")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_no_known_max_heart_rate_means_no_zones(self, mock_gate, mock_crud, mock_get_user, parent):
        from modules.activities.activity_streams import service

        mock_get_user.return_value = MagicMock(max_heart_rate=None, birthdate=None, timezone="UTC")
        mock_gate.resolve_readable_parent.return_value = parent
        mock_crud.get_activity_stream_by_type.return_value = _hr_stream()

        assert service.get_activity_stream(ACTIVITY_ID, 1, OWNER_ID, MagicMock()).zone_percentages is None

    @patch("modules.activities.activity_streams.service.users_integration.get_user")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_the_owner_is_looked_up_once_and_only_for_hr(self, mock_gate, mock_crud, mock_get_user, parent):
        from modules.activities.activity_streams import service

        mock_get_user.return_value = MagicMock(max_heart_rate=200, birthdate=None, timezone="UTC")
        mock_gate.resolve_readable_parent.return_value = parent
        mock_crud.get_activity_streams.return_value = [_hr_stream(), _stream(2), _stream(3)]

        page = service.list_activity_streams(ACTIVITY_ID, OWNER_ID, MagicMock())

        mock_get_user.assert_called_once()
        assert [s.zone_percentages is not None for s in page.items] == [True, False, False]

        mock_get_user.reset_mock()
        mock_crud.get_activity_streams.return_value = [_stream(2), _stream(3)]
        service.list_activity_streams(ACTIVITY_ID, OWNER_ID, MagicMock())
        mock_get_user.assert_not_called()

    @patch("modules.activities.activity_streams.service.users_integration.get_user")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_a_stream_hidden_from_the_viewer_is_never_computed(self, mock_gate, mock_crud, mock_get_user, parent):
        from modules.activities.activity_streams import service

        parent.user_id = STRANGER_ID
        parent.hide_hr = True
        mock_gate.resolve_readable_parent.return_value = parent
        mock_crud.get_activity_streams.return_value = [_hr_stream()]

        page = service.list_activity_streams(ACTIVITY_ID, OWNER_ID, MagicMock())

        assert page.items == []
        mock_get_user.assert_not_called()

    @pytest.mark.parametrize("viewer", [None, OTHER_ID, OWNER_ID], ids=["public", "non_owner", "owner"])
    @pytest.mark.parametrize(
        ("links", "user_info"),
        [(True, False), (True, True), (False, True), (None, None)],
        ids=["private_profile", "shared_profile", "links_disabled", "missing_settings"],
    )
    @patch("modules.server_settings.crud.get_server_settings")
    @patch("modules.activities.activity_streams.service.users_integration.get_user")
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_hr_zones_require_owner_or_shared_profile(
        self, mock_gate, mock_crud, mock_get_user, settings, parent, viewer, links, user_info
    ):
        from modules.activities.activity_streams import service

        parent.hide_hr = False
        parent.hide_start_time = False
        mock_get_user.return_value = MagicMock(max_heart_rate=200, birthdate=None, timezone="UTC")
        settings.return_value = (
            MagicMock(public_shareable_links=links, public_shareable_links_user_info=user_info)
            if links is not None
            else None
        )
        mock_crud.get_activity_streams.return_value = [_hr_stream()]
        mock_crud.get_activity_stream_by_type.return_value = _hr_stream()
        db = MagicMock()
        if viewer is None:
            mock_gate.resolve_public_parent.return_value = parent
            page = service.list_public_activity_streams(ACTIVITY_ID, db)
            stream = service.get_public_activity_stream(ACTIVITY_ID, 1, db)
        else:
            mock_gate.resolve_readable_parent.return_value = parent
            page = service.list_activity_streams(ACTIVITY_ID, viewer, db)
            stream = service.get_activity_stream(ACTIVITY_ID, 1, viewer, db)

        if viewer == OWNER_ID:
            settings.assert_not_called()
        if viewer == OWNER_ID or (links and user_info):
            assert stream.zone_percentages is not None
            assert page.items[0].zone_percentages == stream.zone_percentages
        else:
            assert page.items[0].zone_percentages is None
            assert stream.zone_percentages is None
            mock_get_user.assert_not_called()


class TestDownsampleSeries:
    def test_averages_equal_shares_of_the_samples(self):
        from modules.activities.activity_streams import service

        assert service.downsample_series([100, 200, 300, 400, 500, 600], 3) == [150, 350, 550]

    def test_keeps_a_short_series_whole(self):
        from modules.activities.activity_streams import service

        assert service.downsample_series([100.4, 199.6], 96) == [100, 200]
        assert service.downsample_series([100, 101, 102, 103], 2) == [100, 102]

    def test_a_share_without_readings_is_a_gap(self):
        from modules.activities.activity_streams import service

        assert service.downsample_series([100, 120, None, None, 200, 220], 3) == [110, None, 210]

    def test_too_few_readings_give_no_outline(self):
        from modules.activities.activity_streams import service

        assert service.downsample_series([], 96) == []
        assert service.downsample_series([None, 150, None], 96) == []


class TestBuildEffortPreview:
    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_owner_gets_power_and_heart_rate(self, mock_gate, mock_crud):
        from modules.activities.activity_streams import service

        mock_gate.owns_activity.return_value = True
        streams = {
            2: activity_streams_schema.ActivityStreamsRead(
                id=STREAM_ID,
                activity_id=ACTIVITY_ID,
                stream_type=2,
                stream_waypoints=[{"time": "t", "power": 100}, {"power": None}, {"power": 140}],
            ),
            1: None,
        }
        mock_crud.get_activity_stream_by_type.side_effect = lambda _id, stream_type, _db: streams[stream_type]

        preview = service.build_effort_preview(ACTIVITY_ID, OWNER_ID, MagicMock())

        assert (preview.id, preview.power, preview.heart_rate) == (ACTIVITY_ID, [100, None, 140], [])

    @patch("modules.activities.activity_streams.service.activity_streams_crud")
    @patch("modules.activities.activity_streams.service.activity_integration")
    def test_someone_elses_activity_is_not_found_and_never_read(self, mock_gate, mock_crud):
        from modules.activities.activity_streams import service

        mock_gate.owns_activity.return_value = False

        with pytest.raises(core_exceptions.NotFoundError):
            service.build_effort_preview(ACTIVITY_ID, STRANGER_ID, MagicMock())
        mock_crud.get_activity_stream_by_type.assert_not_called()
