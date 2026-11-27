"""Pydantic schemas for explorer tiles."""

from pydantic import BaseModel, ConfigDict, Field


class ExplorerSquare(BaseModel):
    """The largest square of explored tiles.

    Attributes:
        x: Tile x of its left column.
        y: Tile y of its top row.
        size: Side length, in tiles.
    """

    x: int = Field(..., description="Tile x of the left column")
    y: int = Field(..., description="Tile y of the top row")
    size: int = Field(..., description="Side length in tiles")

    model_config = ConfigDict(extra="forbid")


class ExplorerResponse(BaseModel):
    """Explorer tiles of the user's rides: map tiles at a fixed zoom any ride passed through.

    Attributes:
        zoom: Tile zoom level of the grid (14).
        rides: Rides with GPS that were counted.
        tile_count: Explored tiles.
        cluster_size: Tiles in the largest cluster (explored tiles with all four neighbours explored).
        square_size: Side of the largest all-explored square, in tiles.
        square: That square, when there is one.
        tiles: Explored tiles as ``[x, y]``.
        cluster_tiles: Tiles of the largest cluster as ``[x, y]``.
        truncated: Whether the ride cap was reached and older rides were not counted.
    """

    zoom: int = Field(..., description="Tile zoom level")
    rides: int = Field(default=0, description="Rides with GPS counted")
    tile_count: int = Field(default=0, description="Explored tiles")
    cluster_size: int = Field(default=0, description="Tiles in the largest cluster")
    square_size: int = Field(default=0, description="Side of the largest explored square, in tiles")
    square: ExplorerSquare | None = Field(default=None, description="The largest explored square")
    tiles: list[tuple[int, int]] = Field(default_factory=list, description="Explored tiles as [x, y]")
    cluster_tiles: list[tuple[int, int]] = Field(
        default_factory=list, description="Tiles of the largest cluster as [x, y]"
    )
    truncated: bool = Field(default=False, description="Whether older rides were not counted")

    model_config = ConfigDict(extra="forbid")
