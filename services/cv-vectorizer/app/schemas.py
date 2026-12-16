from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

SourceType = Literal["cad", "marketing_color", "photo", "sketch"]
OcrParsedKind = Literal["room_name", "area_sqm", "dimension_mm", "room_dims", "other"]
CalibrationSource = Literal["ocr_area", "ocr_dimension", "arch_prior", "user_calibrated"]
StructuralRole = Literal["load_bearing_wall", "partition_wall", "column", "balcony_railing"]
OpeningCategory = Literal["door", "window", "archway"]
OpeningSubtype = Literal[
    "entry_door",
    "swing_door",
    "sliding_door",
    "regular_window",
    "bay_window",
    "french_window",
    "archway",
]
SwingDir = Literal["left_in", "right_in", "left_out", "right_out"]
MepNodeType = Literal["flue", "sewage_stack"]


class ClassificationSignals(BaseModel):
    high_sat_ratio: float
    white_bg_ratio: float
    dark_bg_ratio: float
    mid_tone_ratio: float
    flat_mid_ratio: float
    lighting_range: float
    border_white_ratio: float
    is_dark_background: bool = False


class PreprocessRequest(BaseModel):
    image_base64: str = Field(..., min_length=16)
    mime_type: str = Field(default="image/png")
    source_type_override: SourceType | None = None


class PreprocessResponse(BaseModel):
    normalized_image_base64: str
    mime_type: str = "image/png"
    width_px: int
    height_px: int
    scale_ratio: float
    skew_angle_deg: float
    source_type: SourceType
    detected_source_type: SourceType | None = None
    classification_reason: str = ""
    classification_signals: ClassificationSignals | None = None
    dark_bg_inverted: bool = False


class OcrRequest(BaseModel):
    normalized_image_base64: str = Field(..., min_length=16)


class OcrItem(BaseModel):
    text: str
    confidence: float
    center_px: tuple[float, float]
    bbox_px: list[list[float]]
    parsed_kind: OcrParsedKind
    numeric_value: float | None = None
    dims_m: list[float] | None = None
    room_type: str | None = None


class OcrResponse(BaseModel):
    items: list[OcrItem] = Field(default_factory=list)
    latency_ms: int = 0


class ImageSizePx(BaseModel):
    width: int
    height: int


class QualityGateResult(BaseModel):
    passed: bool
    structure_ratio: float
    closed_room_count: int
    wall_vs_opening_ok: bool
    noise_color_ratio: float
    reasons: list[str] = Field(default_factory=list)


class CalibrationResult(BaseModel):
    mm_per_pixel: float
    source: CalibrationSource
    confidence: float
    reference_summary: str


class VectorWall(BaseModel):
    id: str
    start_mm: tuple[float, float]
    end_mm: tuple[float, float]
    thickness_mm: float
    is_load_bearing: bool
    structural_role: StructuralRole
    confidence: float


class VectorOpening(BaseModel):
    id: str
    wall_id: str
    t_start: float
    t_end: float
    width_mm: float
    category: OpeningCategory
    subtype: OpeningSubtype
    sill_height_mm: float
    opening_height_mm: float
    swing_dir: SwingDir | None = None


class VectorMepNode(BaseModel):
    id: str
    type: MepNodeType
    center_mm: tuple[float, float]
    radius_mm: float
    polygon_mm: list[tuple[float, float]] = Field(default_factory=list)
    room_id: str | None = None
    is_suggested_ghost: bool = False


class VectorRoom(BaseModel):
    id: str
    name: str
    room_type: str
    polygon_mm: list[tuple[float, float]]
    area_sqm: float
    wall_ids: list[str] = Field(default_factory=list)


class VectorizeRequest(BaseModel):
    normalized_image_base64: str = Field(..., min_length=16)
    semantic_image_base64: str = Field(..., min_length=16)
    ocr_items: list[OcrItem] = Field(default_factory=list)
    target_total_width_mm: float | None = None
    source_type: SourceType = "cad"


class VectorizeResponse(BaseModel):
    quality_gate: QualityGateResult
    underlay_align_matrix: list[float]
    plan_origin_offset_mm: tuple[float, float] = (0.0, 0.0)
    aligned_semantic_preview_base64: str | None = None
    image_size_px: ImageSizePx
    calibration: CalibrationResult | None = None
    walls: list[VectorWall] = Field(default_factory=list)
    openings: list[VectorOpening] = Field(default_factory=list)
    mep_nodes: list[VectorMepNode] = Field(default_factory=list)
    rooms: list[VectorRoom] = Field(default_factory=list)
    latency_ms: int = 0
