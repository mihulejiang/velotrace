"""Privacy-checked follow counts for user profiles."""

import uuid

from sqlalchemy.orm import Session

import modules.followers.contracts as followers_contracts
import modules.followers.service as followers_service


def get_profile_follow_counts(
    target_user_id: uuid.UUID,
    requester_user_id: uuid.UUID,
    db: Session,
) -> followers_contracts.ProfileFollowCounts | None:
    """Return accepted relationship counts when the viewer may see the network.

    Args:
        target_user_id: The profile owner whose network to count.
        requester_user_id: The authenticated viewer.
        db: Database session.

    Returns:
        Both accepted relationship counts, or None when the network is private to this viewer.
    """
    return followers_service.get_profile_follow_counts(target_user_id, requester_user_id, db)
