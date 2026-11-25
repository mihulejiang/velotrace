"""Unit tests for the activity heatmap service helpers."""

import math

import modules.activities.activity.heatmap_service as heatmap_service


def test_extract_simplified_points_filters_invalid_and_preserves_endpoints() -> None:
    """Invalid coordinates are dropped and downsampling preserves start and end points."""
    waypoints = [
        {"lat": None, "lon": 116.3},
        {"lat": 95.0, "lon": 116.3},
        {"lat": float("nan"), "lon": 116.3},
        *[{"lat": 39.9 + i * 0.0005, "lon": 116.3 + i * 0.0005} for i in range(100)],
    ]
    pts = heatmap_service._extract_simplified_points(waypoints, max_points=25)
    assert len(pts) == 25
    assert pts[0] == (116.3, 39.9)
    assert pts[-1] == (round(116.3 + 99 * 0.0005, 5), round(39.9 + 99 * 0.0005, 5))
    assert all(math.isfinite(lon) and math.isfinite(lat) for lon, lat in pts)


def test_extract_simplified_points_keeps_short_tracks_intact() -> None:
    """Tracks shorter than max_points are kept without dropping samples."""
    waypoints = [{"lat": 31.2 + i * 0.001, "lon": 121.4 + i * 0.001} for i in range(5)]
    pts = heatmap_service._extract_simplified_points(waypoints, max_points=50)
    assert len(pts) == 5
