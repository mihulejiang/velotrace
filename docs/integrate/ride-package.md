# Ride package (outside editing tools)

`GET /api/v1/activities/{activity_id}/ride-package` hands one ride, with its streams merged into a single track, to a tool the rider runs outside VeloTrace, such as the VeloCut vlog editor. The format is versioned so the two can be released and hosted separately.

## Access

- **Owner only.** Another user's activity answers `404`, whatever its visibility.
- **Scope** `activities:read`. On a single-user local server (`LOCAL_AUTO_SIGN_IN_USERNAME` set), a tool may take an access token from `POST /api/v1/auth/local-sign-in` and send it as `Authorization: Bearer`; it should reuse the token until it expires, since each sign-in opens a session. Otherwise it uses an API key the rider creates for it, sent as `X-API-Key` (see [API keys](api-keys.md)). Either credential stays on the tool's server and never reaches a browser.
- Rate-limited like the other stream reads.

## Response

```json
{
  "format": "velotrace.ride-package",
  "format_version": 1,
  "web_url": "https://velotrace.example/activity/3f2a…",
  "activity": {
    "id": "3f2a…",
    "name": "流溪河骑行",
    "activity_type": "ride",
    "start_time": "2026-11-28T03:15:38Z",
    "end_time": "2026-11-28T06:00:00Z",
    "timezone": "Asia/Shanghai",
    "distance_m": 86400,
    "elevation_gain_m": 512,
    "elapsed_time_s": 9862.0,
    "moving_time_s": 8800.0,
    "average_speed_mps": 9.8,
    "average_hr_bpm": 138,
    "average_power_w": null
  },
  "athlete": {
    "ftp": 260,
    "max_heart_rate": 188,
    "weight_kg": 68.5
  },
  "points": [
    {
      "time": "2026-11-28T03:15:38Z",
      "lat": 23.5,
      "lon": 113.6,
      "elevation_m": 41.2,
      "speed_mps": 8.4,
      "heart_rate_bpm": 131,
      "power_w": null,
      "cadence_rpm": null,
      "temperature_c": 18.5
    }
  ]
}
```

- `points` are oldest first, one per moment at which any stream has a sample. A field is `null` where that stream has no sample at that moment; the package does not interpolate. `temperature_c` is optional and `null` when no temperature stream was recorded.
- `athlete` is optional and carries the activity owner's current reference metrics (`ftp` in watts, `max_heart_rate` in bpm, and latest recorded `weight_kg` from health logs) so downstream HUD overlays do not need hardcoded defaults; each field is `null` when unset.
- Times are UTC. A Strava stream timed in seconds from the start is placed using the activity's `start_time`.
- `web_url` is built from `VELOTRACE_HOST`, so a tool can link back to the ride.

## Compatibility

- `format_version` changes only when a field is removed or changes meaning. New fields may appear in the same version; a consumer ignores fields it does not know.
- A consumer checks `format` and `format_version` and refuses a package it does not understand.

## Linking from VeloTrace to the tool

When the server starts with `VELOCUT_URL` set (for example `http://127.0.0.1:8765`), the owner's activity page shows **Edit a vlog in VeloCut**, opening `VELOCUT_URL/?velotrace_activity=<activity id>`. Without it the entry is hidden. `VITE_VELOCUT_URL` is the build-time fallback. The same setting lets the page call VeloCut's browser bridge; see [VeloCut highlight clips and browser bridge](velocut-bridge.md).
