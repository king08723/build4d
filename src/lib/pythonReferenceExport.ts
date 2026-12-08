/**
 * Executable Python Milestone 1 Starter Kit generators matching Sections 4, 5 & 7 of the spec.
 * Designers and BIM engineers can inspect or download `schema.py` and `dxf_exporter.py`
 * directly from Stage 4 alongside the live 4-sheet DXF and 2.5D BIM JSON.
 */

export const PYTHON_SCHEMA_PY = `"""
2.5D BIM Data Contract (Pydantic v2)
Matches Section 4 of the Architectural AI Floorplan & CAD Generation Specification.
"""
from typing import List, Literal, Optional, Tuple
from pydantic import BaseModel, Field

Point2D = Tuple[float, float]


class BimMeta(BaseModel):
    unit: Literal["mm"] = "mm"
    north_angle_deg: float = 0.0
    usable_area_m2: float
    scale_mm_per_px: float = 12.45
    project_name: Optional[str] = "Residential CAD Floorplan"


class Wall(BaseModel):
    id: str
    start: Point2D
    end: Point2D
    thickness: int = Field(..., description="Snapped to 100/120/180/200/240 mm")
    is_load_bearing: bool
    demolishable: bool


class Opening(BaseModel):
    id: str
    wall_id: str
    type: Literal["window", "door", "entry_door", "sliding_door", "bay_window"]
    offset_from_start: float
    width: float
    height: float
    sill_height_ld: float = 0.0
    swing_dir: Optional[Literal["left_in", "right_in", "left_out", "right_out"]] = None


class Beam(BaseModel):
    id: str
    start: Point2D
    end: Point2D
    width_lk: float
    height_lg: float


class MepNode(BaseModel):
    id: str
    type: Literal["sewage_stack", "flue", "water_riser", "floor_drain"]
    center: Point2D
    radius: float
    movable: bool = False


class Room(BaseModel):
    id: str
    original_label: str
    polygon: List[Point2D]
    elevation_mm: float = 0.0
    adjacent_room_ids: List[str] = Field(default_factory=list)


class BaseStructure(BaseModel):
    walls: List[Wall]
    openings: List[Opening]
    beams: List[Beam]
    mep_nodes: List[MepNode]
    rooms: List[Room]


class DemolishedWallSegment(BaseModel):
    wall_id: str
    segment: Tuple[Point2D, Point2D]


class NewWall(BaseModel):
    start: Point2D
    end: Point2D
    thickness: int = 120
    material: Literal["light_brick", "gypsum_board", "glass_partition"] = "light_brick"


class FurnitureBlock(BaseModel):
    block_name: str
    room_id: str
    insert_point: Point2D
    rotation_deg: float = 0.0
    width: float
    depth: float


class ProposalMepPoint(BaseModel):
    id: str
    system: Literal["electrical", "plumbing"]
    kind: Literal[
        "socket_5hole",
        "socket_high_power",
        "socket_splashproof",
        "data_network",
        "switch_panel",
        "water_cold_hot",
        "drain_outlet",
    ]
    position: Point2D
    elevation_mm: float = 300.0
    label: str
    circuit_note: Optional[str] = None
    host_block_name: Optional[str] = None
    source: Literal["auto", "manual"] = "auto"


class DesignProposal(BaseModel):
    proposal_id: str
    proposal_name: str
    design_rationale: str
    demolished_walls: List[DemolishedWallSegment] = Field(default_factory=list)
    new_walls: List[NewWall] = Field(default_factory=list)
    new_openings: List[Opening] = Field(default_factory=list)
    furniture_blocks: List[FurnitureBlock] = Field(default_factory=list)
    mep_points: List[ProposalMepPoint] = Field(default_factory=list)


class BimDocument(BaseModel):
    meta: BimMeta
    base_structure: BaseStructure
    design_proposals: List[DesignProposal] = Field(default_factory=list)
`;

export const PYTHON_DXF_EXPORTER_PY = `"""
Industrial-Grade 5-Sheet CAD DXF Exporter (ezdxf)
Matches 11-Layer Standards (01_WALL_LOAD .. 11_MEP_PLUMB) & Non-Exploded BLOCK Inserts (A-01 ~ A-05).
Usage:
    pip install ezdxf pydantic
    python dxf_exporter.py bim_project.json output_5sheets.dxf
"""
import json
import math
import sys
import ezdxf
from schema import BimDocument

LAYER_SPECS = [
    ("01_WALL_LOAD", 7, "CONTINUOUS"),
    ("02_WALL_ORIG", 4, "CONTINUOUS"),
    ("03_WALL_DEMO", 2, "DASHED"),
    ("04_WALL_NEW", 1, "CONTINUOUS"),
    ("05_BEAM_MEP", 6, "DASHED"),
    ("06_DOOR_WIN", 3, "CONTINUOUS"),
    ("07_FURN_FIXED", 5, "CONTINUOUS"),
    ("08_FURN_MOVE", 8, "CONTINUOUS"),
    ("09_DIM_ANNO", 9, "CONTINUOUS"),
    ("10_MEP_ELEC", 30, "CONTINUOUS"),
    ("11_MEP_PLUMB", 140, "CONTINUOUS"),
]


def wall_quad(p1, p2, thickness):
    dx, dy = p2[0] - p1[0], p2[1] - p1[1]
    length = math.hypot(dx, dy) or 1.0
    nx, ny = (-dy / length) * (thickness / 2.0), (dx / length) * (thickness / 2.0)
    return [
        (p1[0] + nx, p1[1] + ny),
        (p2[0] + nx, p2[1] + ny),
        (p2[0] - nx, p2[1] - ny),
        (p1[0] - nx, p1[1] - ny),
    ]


def export_four_sheet_dxf(bim: BimDocument, output_path: str):
    doc = ezdxf.new("R2010", setup=True)
    doc.header["$INSUNITS"] = 4  # mm
    msp = doc.modelspace()

    for name, color, linetype in LAYER_SPECS:
        layer = doc.layers.add(name)
        layer.color = color
        layer.dxf.linetype = linetype
        if name == "01_WALL_LOAD":
            layer.lock()

    max_x = max(max(w.start[0], w.end[0]) for w in bim.base_structure.walls)
    max_y = max(max(w.start[1], w.end[1]) for w in bim.base_structure.walls)
    stride = max_x + 4600.0
    proposal = bim.design_proposals[0] if bim.design_proposals else None
    demo_ids = {d.wall_id for d in proposal.demolished_walls} if proposal else set()

    def to_cad(pt, ox):
        return (pt[0] + ox, max_y - pt[1])

    # Register reusable parametric furniture blocks
    if proposal:
        for fb in proposal.furniture_blocks:
            if fb.block_name not in doc.blocks:
                blk = doc.blocks.new(name=fb.block_name)
                hw, hd = fb.width / 2.0, fb.depth / 2.0
                blk.add_lwpolyline([(-hw, -hd), (hw, -hd), (hw, hd), (-hw, hd)], close=True)

    sheets = ["original", "demolition", "construction", "layout", "mep"]
    for idx, sheet in enumerate(sheets):
        ox = idx * stride
        for wall in bim.base_structure.walls:
            s, e = to_cad(wall.start, ox), to_cad(wall.end, ox)
            pts = wall_quad(s, e, wall.thickness)
            if wall.is_load_bearing:
                msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": "01_WALL_LOAD"})
                hatch = msp.add_hatch(dxfattribs={"layer": "01_WALL_LOAD"})
                hatch.set_solid_fill()
                hatch.paths.add_polyline_path(pts, is_closed=True)
            elif sheet == "demolition" and wall.id in demo_ids:
                msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": "03_WALL_DEMO"})
            elif sheet in ("construction", "layout", "mep") and wall.id in demo_ids:
                continue
            else:
                msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": "02_WALL_ORIG"})

        if sheet in ("construction", "layout", "mep") and proposal:
            for nw in proposal.new_walls:
                pts = wall_quad(to_cad(nw.start, ox), to_cad(nw.end, ox), nw.thickness)
                msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": "04_WALL_NEW"})
                if sheet == "construction":
                    hatch = msp.add_hatch(dxfattribs={"layer": "04_WALL_NEW"})
                    hatch.set_pattern_fill("ANSI31", scale=25.0)
                    hatch.paths.add_polyline_path(pts, is_closed=True)

        if sheet in ("layout", "mep") and proposal:
            for fb in proposal.furniture_blocks:
                msp.add_blockref(
                    fb.block_name,
                    insert=to_cad(fb.insert_point, ox),
                    dxfattribs={"layer": "08_FURN_MOVE", "rotation": -fb.rotation_deg},
                )

        if sheet == "mep" and proposal:
            for mp in proposal.mep_points:
                layer = "10_MEP_ELEC" if mp.system == "electrical" else "11_MEP_PLUMB"
                pt = to_cad(mp.position, ox)
                msp.add_circle(pt, radius=80.0, dxfattribs={"layer": layer})
                msp.add_text(
                    f"{mp.label} H+{int(mp.elevation_mm)}",
                    dxfattribs={"layer": layer, "height": 110.0, "insert": (pt[0] + 100.0, pt[1] - 35.0)},
                )

    doc.saveas(output_path)


if __name__ == "__main__":
    data = json.loads(open(sys.argv[1], "r", encoding="utf-8").read())
    export_four_sheet_dxf(BimDocument.model_validate(data), sys.argv[2])
`;
