"""Schemas for the place names along an activity's route."""

from pydantic import BaseModel, ConfigDict, Field


class RoutePlaceRead(BaseModel):
    """One sampled point of the route and the place it lies in.

    Attributes:
        distance_m: Distance from the start in metres.
        latitude: Latitude in degrees.
        longitude: Longitude in degrees.
        locality: City, town or village, when known.
        sublocality: District, suburb or neighbourhood, when known.
        region: State or province, when known.
    """

    distance_m: int = Field(..., description="Distance from the start in metres")
    latitude: float = Field(..., description="Latitude in degrees")
    longitude: float = Field(..., description="Longitude in degrees")
    locality: str | None = Field(default=None, description="City, town or village")
    sublocality: str | None = Field(default=None, description="District, suburb or neighbourhood")
    region: str | None = Field(default=None, description="State or province")

    model_config = ConfigDict(extra="forbid")


class RoutePlaceList(BaseModel):
    """The resolved places along a route.

    Attributes:
        places: Points with a final answer, in route order (a point where nothing resolved has no names).
        complete: Whether every sampled point has a final answer; when false, ask again later.
    """

    places: list[RoutePlaceRead] = Field(default_factory=list, description="Resolved points in route order")
    complete: bool = Field(..., description="Whether every sampled point has been looked up")

    model_config = ConfigDict(extra="forbid")
