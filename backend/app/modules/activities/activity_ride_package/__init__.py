"""One ride's summary and merged track, for an outside editing tool such as a vlog editor.

Read-only and owner-only: the package is the rider's own data, handed to a tool the rider runs with
an ``activities:read`` API key. It is assembled from the activity and its streams on each request;
nothing is stored.
"""
