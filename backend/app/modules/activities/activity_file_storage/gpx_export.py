"""Generate a standard GPX 1.1 document from an activity and its stored streams."""

import math
import xml.etree.ElementTree as ET
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import modules.activities.activity.schema as activity_schema
import modules.activities.activity_streams.constants as activity_streams_constants
import modules.activities.activity_streams.schema as activity_streams_schema

_GPX_NS = "http://www.topografix.com/GPX/1/1"
_XSI_NS = "http://www.w3.org/2001/XMLSchema-instance"
_GPXTPX_NS = "http://www.garmin.com/xmlschemas/TrackPointExtension/v1"
_SCHEMA_LOCATION = (
    "http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd "
    "http://www.garmin.com/xmlschemas/TrackPointExtension/v1 "
    "http://www.garmin.com/xmlschemas/TrackPointExtensionv1.xsd"
)

_SENSOR_STREAMS: dict[int, tuple[str, str]] = {
    activity_streams_constants.STREAM_TYPE_ELEVATION: ("ele", "ele"),
    activity_streams_constants.STREAM_TYPE_HR: ("hr", "hr"),
    activity_streams_constants.STREAM_TYPE_POWER: ("power", "power"),
    activity_streams_constants.STREAM_TYPE_CADENCE: ("cad", "cad"),
    activity_streams_constants.STREAM_TYPE_TEMPERATURE: ("temp", "temp"),
}


def _finite_number(value: Any) -> float | None:
    """Return a finite float, or ``None`` for booleans, non-numbers or NaN/Inf."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _sample_time(value: Any, start_time: datetime | None) -> datetime | None:
    """Resolve a stream waypoint's ``time`` to an aware UTC datetime."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        if start_time is None or not math.isfinite(float(value)):
            return None
        start = start_time if start_time.tzinfo else start_time.replace(tzinfo=UTC)
        return start.astimezone(UTC) + timedelta(seconds=float(value))
    if isinstance(value, str) and value:
        try:
            moment = datetime.fromisoformat(value)
        except ValueError:
            return None
        return moment.replace(tzinfo=UTC) if moment.tzinfo is None else moment.astimezone(UTC)
    return None


def _iso_utc(moment: datetime) -> str:
    """Format an aware datetime as an RFC 3339 UTC timestamp for GPX ``<time>``."""
    utc = moment.replace(tzinfo=UTC) if moment.tzinfo is None else moment.astimezone(UTC)
    return utc.isoformat(timespec="seconds").replace("+00:00", "Z")


def _index_sensors(
    streams: Sequence[activity_streams_schema.ActivityStreamsRead],
    start_time: datetime | None,
) -> dict[datetime, dict[str, float]]:
    """Index non-GPS sensor streams by UTC sample timestamp."""
    by_time: dict[datetime, dict[str, float]] = {}
    for stream in streams:
        mapping = _SENSOR_STREAMS.get(stream.stream_type)
        if mapping is None:
            continue
        source_key, target_key = mapping
        for waypoint in stream.stream_waypoints:
            moment = _sample_time(waypoint.get("time"), start_time)
            if moment is None:
                continue
            number = _finite_number(waypoint.get(source_key))
            if number is not None:
                by_time.setdefault(moment, {})[target_key] = number
    return by_time


def _append_extensions(trkpt: ET.Element, sensors: dict[str, float]) -> None:
    """Attach power and Garmin TrackPointExtension metrics to a ``<trkpt>`` element."""
    power = sensors.get("power")
    hr = sensors.get("hr")
    cad = sensors.get("cad")
    temp = sensors.get("temp")
    if power is None and hr is None and cad is None and temp is None:
        return

    extensions = ET.SubElement(trkpt, "extensions")
    if power is not None:
        ET.SubElement(extensions, "power").text = str(round(power))
    if hr is not None or cad is not None or temp is not None:
        tpx = ET.SubElement(extensions, f"{{{_GPXTPX_NS}}}TrackPointExtension")
        if temp is not None:
            ET.SubElement(tpx, f"{{{_GPXTPX_NS}}}atemp").text = f"{temp:.1f}"
        if hr is not None:
            ET.SubElement(tpx, f"{{{_GPXTPX_NS}}}hr").text = str(round(hr))
        if cad is not None:
            ET.SubElement(tpx, f"{{{_GPXTPX_NS}}}cad").text = str(round(cad))


def build_gpx(
    activity: activity_schema.ActivityRead,
    streams: Sequence[activity_streams_schema.ActivityStreamsRead],
) -> bytes | None:
    """Serialize an activity's GPS and sensor streams into a standard GPX 1.1 document.

    Args:
        activity: The activity's metadata (name, type, description, start time).
        streams: Stored streams for the activity.

    Returns:
        UTF-8 encoded GPX 1.1 XML bytes, or ``None`` when the activity has no valid GPS trackpoints.
    """
    map_waypoints: list[dict[str, Any]] = []
    for stream in streams:
        if stream.stream_type == activity_streams_constants.STREAM_TYPE_MAP:
            map_waypoints = stream.stream_waypoints
            break
    if not map_waypoints:
        return None

    sensors_by_time = _index_sensors(streams, activity.start_time)

    ET.register_namespace("", _GPX_NS)
    ET.register_namespace("xsi", _XSI_NS)
    ET.register_namespace("gpxtpx", _GPXTPX_NS)

    gpx = ET.Element(
        f"{{{_GPX_NS}}}gpx",
        {
            "version": "1.1",
            "creator": "VeloTrace",
            f"{{{_XSI_NS}}}schemaLocation": _SCHEMA_LOCATION,
        },
    )
    metadata = ET.SubElement(gpx, "metadata")
    ET.SubElement(metadata, "name").text = activity.name
    if activity.start_time is not None:
        ET.SubElement(metadata, "time").text = _iso_utc(activity.start_time)

    trk = ET.SubElement(gpx, "trk")
    ET.SubElement(trk, "name").text = activity.name
    if activity.description:
        ET.SubElement(trk, "desc").text = activity.description
    ET.SubElement(trk, "type").text = str(activity.activity_type)

    current_segment: ET.Element | None = None
    point_count = 0
    for waypoint in map_waypoints:
        lat = _finite_number(waypoint.get("lat"))
        lon = _finite_number(waypoint.get("lon"))
        if lat is None or lon is None or not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
            continue
        if current_segment is None or (waypoint.get("segment_start") is True and len(current_segment) > 0):
            current_segment = ET.SubElement(trk, "trkseg")

        trkpt = ET.SubElement(current_segment, "trkpt", {"lat": f"{lat:.7f}", "lon": f"{lon:.7f}"})
        moment = _sample_time(waypoint.get("time"), activity.start_time)
        sensors = sensors_by_time.get(moment, {}) if moment is not None else {}

        ele = sensors.get("ele")
        if ele is not None:
            ET.SubElement(trkpt, "ele").text = f"{ele:.2f}"
        if moment is not None:
            ET.SubElement(trkpt, "time").text = _iso_utc(moment)
        _append_extensions(trkpt, sensors)
        point_count += 1

    if point_count == 0:
        return None

    return ET.tostring(gpx, encoding="utf-8", xml_declaration=True)
