# Notifications

PR #11 retired the navigation bell and the `/notifications` HTTP routes. There is no in-app inbox or unread count. [Social following, follow requests and user blocking controls](sharing-and-privacy.md#followers) were also retired.

## Where to check for updates

- Check progress on the [Import page](importing.md). If an activity appears to be missing, check [duplicate detection](importing.md#duplicate-detection).
- Open **Settings → Integrations** to check your [Garmin Connect](integrations.md#garmin-connect) or [Strava](integrations.md#when-you-revoke-access-on-strava) connection. After you revoke Strava access, the Strava card shows the deletion date.
- Check your email for [account security notices](accounts-and-sign-in.md#security-notifications) if the server has mail configured. Administrators can check for [pending sign-ups](user-management.md#approving-sign-ups) in user management.

The [internal notifications module](../reference/notifications.md) still records certain integration events. Clients may receive [WebSocket hints](../integrate/realtime.md#messages) about those events, but there is no HTTP notification list to fetch.
