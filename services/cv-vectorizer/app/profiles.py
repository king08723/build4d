from __future__ import annotations

from dataclasses import dataclass

from .schemas import SourceType


@dataclass(frozen=True)
class FloorplanProfile:
    """
    Conservative per-source-type parameter profile.
    Core 5-color semantic slicing and vectorization geometry remain frozen;
    profiles only tune safe preprocessing flags and mild quality-gate tolerances.
    """

    source_type: SourceType
    allow_dark_bg_invert: bool = False
    max_deskew_deg: float = 12.0
    min_structure_ratio: float = 0.02
    max_structure_ratio: float = 0.35
    max_noise_color_ratio: float = 0.08
    min_closed_room_area_ratio: float = 0.03


FLOORPLAN_PROFILES: dict[SourceType, FloorplanProfile] = {
    "cad": FloorplanProfile(
        source_type="cad",
        allow_dark_bg_invert=True,
        max_deskew_deg=12.0,
        min_structure_ratio=0.02,
        max_structure_ratio=0.35,
        max_noise_color_ratio=0.08,
        min_closed_room_area_ratio=0.03,
    ),
    "marketing_color": FloorplanProfile(
        source_type="marketing_color",
        allow_dark_bg_invert=False,
        max_deskew_deg=12.0,
        min_structure_ratio=0.02,
        max_structure_ratio=0.38,
        max_noise_color_ratio=0.10,
        min_closed_room_area_ratio=0.025,
    ),
    "photo": FloorplanProfile(
        source_type="photo",
        allow_dark_bg_invert=False,
        max_deskew_deg=18.0,
        min_structure_ratio=0.015,
        max_structure_ratio=0.38,
        max_noise_color_ratio=0.10,
        min_closed_room_area_ratio=0.025,
    ),
    "sketch": FloorplanProfile(
        source_type="sketch",
        allow_dark_bg_invert=False,
        max_deskew_deg=15.0,
        min_structure_ratio=0.015,
        max_structure_ratio=0.35,
        max_noise_color_ratio=0.10,
        min_closed_room_area_ratio=0.025,
    ),
}


def get_floorplan_profile(source_type: SourceType | None = None) -> FloorplanProfile:
    if source_type and source_type in FLOORPLAN_PROFILES:
        return FLOORPLAN_PROFILES[source_type]
    return FLOORPLAN_PROFILES["cad"]
