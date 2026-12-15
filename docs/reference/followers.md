# Followers module reference

PR #11 retired social following, follow requests, the user blocking UI and the `/followers` HTTP routes. These legacy models, services and events remain internal to the backend. See [Sharing and privacy](../features/sharing-and-privacy.md) for current visibility options.

## Service

::: backend.app.modules.followers.service
    handler: python
    options:
      docstring_style: google

## Schemas

::: backend.app.modules.followers.schema
    handler: python
    options:
      docstring_style: google

## Events

::: backend.app.modules.followers.events
    handler: python
    options:
      docstring_style: google
