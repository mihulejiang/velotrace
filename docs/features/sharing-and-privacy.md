# Sharing and privacy

New activities are **Private** by default. You can make an activity **Public** and, if your administrator enables [public links](#public-links), share it with someone who has no account.

## Who can see an activity

For new activities, choose one of two visibility settings.

| Visibility | Who sees it |
| ---------- | ----------- |
| Only me | Only you. This is the default for new accounts. |
| Public | Signed-in users on your server. Anyone with the link can also view it when an administrator enables public links. |

Hidden activities and activities synced through the Strava API stay visible only to you, even if marked Public. Activities you upload from a [Strava bulk export](importing.md#importing-data-from-a-strava-bulk-export-beta) follow the usual visibility settings.

Set the default for new activities in **Settings → My profile → Privacy → Default activity visibility**. This affects only future activities. To change the activities you already have, use **Existing activities visibility**, which updates every activity in your account after a confirmation. You can also change one activity from its edit dialog.

## Hiding details

For activities that others can see, you can hide individual details: start time, location, map, heart rate, power, cadence, elevation, speed, pace, laps, workout sets and steps, and gear. Set your defaults under **Hide from shared activities** in your privacy settings. New activities, including imported ones, get these defaults. Each activity can override them in its edit dialog under **Hide from others**.

VeloTrace removes hidden details before sending an activity to anyone else. Hiding the start time also hides the activity's end time and its created and updated times, which would place the start within minutes. Hiding the location also hides the activity's time zone, so times are then shown in the viewer's own zone. Ids that tie an activity to a provider account (Garmin Connect, Strava) and the record of how it was imported are never shown to others, whatever you hide. You always see your own activities in full.

**Only me** rides still count in your statistics. **Exclude from statistics** makes a ride private and excludes it from totals. VeloTrace also excludes [possible duplicates](importing.md#duplicate-detection). To restore one, filter the activity list by **Excluded** and choose **Include in statistics** on the ride. It stays private.

### Shared images and films

Posters, image sets, ride films, recaps and comparisons use the ride’s privacy settings for both preview and export. Hiding the map removes the route from shared media. Check your own captions and photos before sharing.

Under **Settings → My profile → Privacy**, **Hide route endpoints in shared media on this device** removes route sections and location markers near either endpoint, including return visits. Choose 200 m, 500 m or 1 km. The default is off. This preference is local to the current browser or phone. It leaves your activity details, original files, backups and public links unchanged.

## Finding people

On a multi-user server, signed-in users can find each other by username in **Search**. A search by part of a username needs at least 3 characters, a lookup of one exact username has no minimum length, and there is no way to list every user without one of the two. It shows one page of matches, sized by the server's records-per-page setting. Switch off **Let others find me in search** in your privacy settings to stay out of the results; it is on by default. Other signed-in users can still open your profile from a direct link. Public activity links do not make your profile page public. Inactive accounts and accounts awaiting approval are never listed or shown.

## Public links

An administrator controls public links in **Settings → Server settings → Access & security → Public sharing**.

- **Enable public shareable links** is off by default. When enabled, share the URL of an eligible Public activity (`/activity/<id>`) to let someone view it without signing in.
- **Show user info on public links** adds the owner's name and profile photo to the shared page.

Anonymous access requires an active, approved owner, a shareable Public activity that is not hidden, and public links enabled on the server. Viewers can see laps, sets, streams and workout steps only when those details are visible.

Opening `/activity/<id>` directly returns the web app shell with `200 OK`. For anonymous viewers, the page then requests `GET /api/v1/public/activities/{id}/detail` for the activity, visible laps, sets and workout steps, and the owner's profile if enabled. If the activity cannot be shared, the API returns `404` and the page shows a not-found message.

!!! warning
    Anyone who has a public link can open it and pass it on. Treat a public activity as published.

## Followers

PR #11 retired following, follow requests, the user blocking UI and the `/followers` HTTP routes. Followers you accepted before that change can still see activities marked **Followers**. If you previously saved **Followers** as your **Default activity visibility**, newly imported regular activities inherit that setting until you change it.

To stop sharing with those followers, set **Default activity visibility** to **Only me** and change existing **Followers** activities to **Private** too. Use **Existing activities visibility** to update all activities, or edit individual activities. Choosing **Public** for either setting gives all signed-in users access, including those followers.

## For administrators

- Public links are off until you enable them in server settings. Review the "user info" option before turning it on.
- Sign-up approval, email verification and password rules are in the same settings page.
- Users can export their own data; see [Exporting and importing your data](export-import.md).
