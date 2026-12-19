# Activities

An activity is one recorded workout. This page covers what VeloTrace shows for one, how you find activities, and what you can change. For getting activities in, see [Importing data](importing.md) and [Integrations](integrations.md). For who can see them, see [Sharing and privacy](sharing-and-privacy.md).

## Where activities come from

```mermaid
flowchart LR
    U[Upload a .fit, .gpx, .tcx or .gz file] --> P
    B[Bulk import ZIP or folder] --> P
    G[Garmin Connect sync] --> P
    S[Strava sync] --> P
    A[API key upload] --> P
    P[Same pipeline: validate, parse, deduplicate, store] --> N[Activity]
    N --> D[Generate the thumbnail and look up the location in the background]
```

Whatever the source, an activity goes through the same steps, so duplicates are caught the same way. The thumbnail and the reverse-geocoded location appear a little later because VeloTrace produces them in the background (see [Background work and failure handling](../getting-started/background-work-by-module.md)).

## The activity page

| Section | What it shows |
| ------- | ------------- |
| Header | Name, type, start time, location, owner and, for you, the actions menu |
| Map | The route, when the activity has GPS and its map is not hidden |
| Metrics | Distance, time, pace or speed, elevation gain and loss, calories, heart rate, power and cadence when recorded |
| Charts | One chart per recorded stream: heart rate, power, cadence, elevation, speed and pace |
| Heart-rate zones | Time spent in each zone |
| Laps | A table of laps |
| Workout sets and steps | Sets, and the steps of a structured workout |
| Gear | On your own activity, the **Gear** tab links to the [gear](gear.md) you used and offers **Add gear** or **Change gear** for supported activity types |
| Photos | The activity's gallery |

Elevation is smoothed when the activity is stored, so the chart and the elevation gain agree. See [Importing data](importing.md#notes-on-the-generic-bulk-import).

### Heart-rate zones

Zones are computed when you open the activity, not stored, so changing your maximum heart rate updates old activities too. The boundaries are 60, 70, 80 and 90 % of your maximum heart rate. The maximum is the value in your profile; without one, VeloTrace uses 220 minus your age from your birthdate. Without either there are no zones.

Zone percentages use the time covered by heart-rate readings. Gaps over 10 seconds count for one second, as does the last reading. If coverage is below 90% of the activity timer, the chart shows the recorded duration and its share of the timer. Older streams without usable timestamps show the share of readings in each zone with no duration.

## Finding activities

- **Home** shows your own rides grouped by month, newest first, alongside your totals and goal progress.
- **Search:** find activities by name, and filter by activity category.
- **Lists:** a user's page, and a gear's page, list their activities. Lists can be sorted by start time, name, type, location, distance, duration, pace, elevation, calories or average heart rate.
- **Summary:** totals for a week, month, year or your whole history, optionally for one activity type. Weeks start on your first day of the week.

## Changing an activity

Choose **Edit activity** from the actions menu on your own activity to change its details and privacy settings.

| Field | Notes |
| ----- | ----- |
| Name | |
| Description | Visible to whoever can see the activity |
| Private notes | Visible only to you |
| Type | Changing it changes how the activity counts in [goals](goals.md) and summaries |
| Gear | Choose **Add gear** or **Change gear** on the activity page's **Gear** tab. In the edit dialog, the **Hide gear** checkbox under **Hide from others** controls only visibility. |
| Visibility | Choose **Only me** or **Public**. The edit dialog still shows **[Followers](sharing-and-privacy.md#followers)** for activities saved with that legacy setting, so you can edit other fields without changing visibility. |
| Exclude from statistics | Keeps the ride private and removes it from totals, training load, goals, gear distance and heatmaps. Find it under **Excluded** in the activity list and choose **Include in statistics** on the ride to count it again. |
| Hide from others | Hides individual details: start time, location, map, heart rate, power, cadence, elevation, speed, pace, laps, workout sets and steps, gear |

You can also **add a photo** (images only) and **delete** the activity. Deleting removes its laps, streams, photos, thumbnail and stored source file as well.

### Visibility and hiding details

New activities take your defaults from **Settings → My profile → Privacy**. To change every activity you already have at once, use **Existing activities visibility** there. See [Sharing and privacy](sharing-and-privacy.md) for per-activity settings and public links.

### Saving over someone else's edit

Each activity carries a version. If you save an activity that changed since you opened it (for example you edited it on two devices), the save is refused instead of overwriting the other change. Reload and apply your change again. API clients see `412`; see [Errors, concurrency and rate limits](../integrate/errors-and-limits.md#concurrent-edits-with-etag-and-if-match).
