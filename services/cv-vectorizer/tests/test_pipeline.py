from __future__ import annotations

import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.bim_rules import assemble_bim_topology
from app.main import app
from app.ocr_engine import parse_ocr_text
from app.preprocess import encode_bgr_to_png_base64, preprocess_floorplan
from app.registration import align_semantic_to_normalized, evaluate_quality_gate, segment_5color_masks
from app.schemas import OcrItem
from app.vectorizer import vectorize_aligned_semantic_map


def _make_synthetic_floorplan(width: int = 800, height: int = 640) -> tuple[np.ndarray, np.ndarray]:
    """
    Build a paired (original_bgr, semantic_5color_bgr) synthetic floorplan with:
    - L-shaped / 45-degree chamfer corner on bottom-right
    - Load-bearing exterior walls (pure black) + interior non-load-bearing blue wall
    - Red doors (including anti-aliased red/blue magenta edge pixels)
    - Green regular window & protruding bay window
    - Isolated structural column
    """
    orig = np.full((height, width, 3), 255, dtype=np.uint8)
    sem = np.full((height, width, 3), 255, dtype=np.uint8)

    # BGR colors
    BLACK = (0, 0, 0)
    BLUE = (255, 0, 0)
    RED = (0, 0, 255)
    GREEN = (0, 255, 0)

    # Outer perimeter walls (load-bearing, 14px thick) with 45-degree chamfer on bottom-right
    pts_outer = [
        ((100, 100), (700, 100)),  # Top
        ((100, 100), (100, 540)),  # Left
        ((100, 540), (580, 540)),  # Bottom
        ((580, 540), (700, 420)),  # 45-deg chamfer
        ((700, 100), (700, 420)),  # Right
    ]
    for p1, p2 in pts_outer:
        cv2.line(orig, p1, p2, BLACK, 14)
        cv2.line(sem, p1, p2, BLACK, 14)

    # Interior partition wall (vertical at x=380, blue in semantic, thin black in orig)
    cv2.line(orig, (380, 100), (380, 540), (40, 40, 40), 8)
    cv2.line(sem, (380, 100), (380, 540), BLUE, 8)

    # Interior horizontal partition wall (left room split at y=310, blue in semantic)
    cv2.line(orig, (100, 310), (380, 310), (40, 40, 40), 8)
    cv2.line(sem, (100, 310), (380, 310), BLUE, 8)

    # Red entry door on bottom wall (x=220..290, y=540)
    cv2.line(sem, (220, 540), (290, 540), RED, 14)
    # Red interior door on blue partition wall (x=380, y=170..235) + intentional magenta AA border!
    cv2.line(sem, (380, 170), (380, 235), RED, 8)
    # Inject magenta (#FF00FF in BGR=(255,0,255)) and cyan transition pixels along edges
    sem[168:171, 376:385] = (255, 0, 255)
    sem[235:238, 376:385] = (255, 0, 255)
    sem[93:95, 220:260] = (255, 255, 0)  # Cyan edge

    # Green regular window on top wall (x=180..290, y=100)
    cv2.line(sem, (180, 100), (290, 100), GREEN, 14)

    # Green thick protruding bay window on right wall (x=700, y=180..290)
    cv2.rectangle(sem, (693, 180), (730, 290), GREEN, -1)

    # Isolated structural column inside right room
    cv2.rectangle(orig, (530, 220), (558, 248), BLACK, -1)
    cv2.rectangle(sem, (530, 220), (558, 248), BLACK, -1)

    return orig, sem


def test_1_anti_aliasing_5color_slicing_blocks_magenta_and_cyan():
    _orig, sem = _make_synthetic_floorplan()
    masks = segment_5color_masks(sem)
    # Magenta transition at red+blue border and cyan transition must never leak into yellow MEP
    assert int(np.count_nonzero(masks.yellow)) == 0
    assert int(np.count_nonzero(masks.red)) > 200
    assert int(np.count_nonzero(masks.blue)) > 1000
    assert int(np.count_nonzero(masks.green)) > 1000
    assert int(np.count_nonzero(masks.black)) > 5000


def test_2_quality_gate_rejects_blank_noisy_and_unclosed_inputs():
    blank = np.full((400, 400, 3), 255, dtype=np.uint8)
    g_blank = evaluate_quality_gate(blank)
    assert not g_blank.passed

    noisy = np.full((400, 400, 3), (120, 160, 190), dtype=np.uint8)
    g_noisy = evaluate_quality_gate(noisy)
    assert not g_noisy.passed

    # Unclosed single bar
    open_bar = np.full((400, 400, 3), 255, dtype=np.uint8)
    cv2.line(open_bar, (40, 200), (360, 200), (0, 0, 0), 16)
    g_open = evaluate_quality_gate(open_bar)
    assert not g_open.passed

    _orig, sem = _make_synthetic_floorplan()
    g_ok = evaluate_quality_gate(sem)
    assert g_ok.passed, f"Expected valid semantic map to pass gate, got {g_ok.reasons}"
    assert g_ok.closed_room_count >= 3


def test_3_ecc_registration_recovers_scale_and_translation_drift():
    orig, sem = _make_synthetic_floorplan(800, 640)
    # Introduce 2.5% scale + (12px, -9px) translation drift to semantic image
    M_drift = np.array([[1.025, 0.0, 12.0], [0.0, 1.025, -9.0]], dtype=np.float32)
    sem_drifted = cv2.warpAffine(
        sem,
        M_drift,
        (800, 640),
        flags=cv2.INTER_NEAREST,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )

    aligned, matrix = align_semantic_to_normalized(orig, sem_drifted)
    assert len(matrix) == 6

    # Compare wall masks overlap (IoU) before vs after registration against ground truth sem
    gt_black = (segment_5color_masks(sem).black > 0).astype(np.uint8)
    drifted_black = (segment_5color_masks(sem_drifted).black > 0).astype(np.uint8)
    aligned_black = (segment_5color_masks(aligned).black > 0).astype(np.uint8)

    iou_before = np.sum(gt_black & drifted_black) / max(1, np.sum(gt_black | drifted_black))
    iou_after = np.sum(gt_black & aligned_black) / max(1, np.sum(gt_black | aligned_black))
    assert iou_after > iou_before
    assert iou_after >= 0.78, f"Expected aligned wall IoU >= 0.78, got {iou_after:.3f}"


def test_4_vectorization_preserves_45deg_chamfer_openings_and_100pct_closed_rooms():
    _orig, sem = _make_synthetic_floorplan()
    raw = vectorize_aligned_semantic_map(sem)

    # Walls must remain continuous across red/green openings and include column + 45deg chamfer
    assert len(raw.walls) >= 6
    assert any(w.structural_role == "column" for w in raw.walls)
    assert any(w.is_load_bearing for w in raw.walls)
    assert any(not w.is_load_bearing for w in raw.walls)

    # Check 45-degree chamfer wall preserved
    has_oblique = any(
        abs(w.end_px[0] - w.start_px[0]) > 40 and abs(w.end_px[1] - w.start_px[1]) > 40
        for w in raw.walls
    )
    assert has_oblique, "Expected 45-degree chamfer wall to be preserved"

    # Check doors & bay window projected
    assert any(o.category == "door" for o in raw.openings)
    assert any(o.category == "window" and o.is_bay_window for o in raw.openings)

    # Check 100% closed valid rooms
    assert len(raw.rooms) >= 3
    for r in raw.rooms:
        assert r.shapely_poly.is_valid
        assert len(r.polygon_px) >= 4


def test_5_calibration_l1_l3_and_ghost_mep_generation():
    _orig, sem = _make_synthetic_floorplan()
    raw = vectorize_aligned_semantic_map(sem)

    # Inject OCR items inside rooms (kitchen at top-left, living on right)
    # Top-left room spans roughly x=100..380 (280px), y=100..310 (210px) -> ~58800 px^2
    # If true scale is 15 mm/px -> 58800 * 225 / 1e6 = 13.23 sqm
    ocr_items = [
        OcrItem(
            text="厨房",
            confidence=0.98,
            center_px=(240.0, 190.0),
            bbox_px=[[220, 180], [260, 180], [260, 200], [220, 200]],
            parsed_kind="room_name",
            room_type="kitchen",
        ),
        OcrItem(
            text="13.2㎡",
            confidence=0.97,
            center_px=(240.0, 225.0),
            bbox_px=[[220, 215], [260, 215], [260, 235], [220, 235]],
            parsed_kind="area_sqm",
            numeric_value=13.2,
        ),
    ]

    cal_l1, _offset, walls, openings, mep_nodes, rooms = assemble_bim_topology(raw, ocr_items)
    assert cal_l1.source == "ocr_area"
    assert abs(cal_l1.mm_per_pixel - 15.0) <= 1.2, f"Expected ~15 mm/px, got {cal_l1.mm_per_pixel}"

    # Kitchen has no yellow flue -> must auto-generate a suggested ghost flue node
    assert any(m.is_suggested_ghost and m.type == "flue" for m in mep_nodes)
    assert any(r.room_type == "kitchen" for r in rooms)
    assert any(o.subtype == "bay_window" and o.sill_height_mm == 500.0 for o in openings)
    assert len(walls) >= 6

    # L3 prior fallback when no OCR text is present
    cal_l3, *_ = assemble_bim_topology(raw, [])
    assert cal_l3.source == "arch_prior"
    assert 5.0 <= cal_l3.mm_per_pixel <= 25.0


def test_6_ocr_text_parser_and_fastapi_endpoints():
    assert parse_ocr_text("14.2㎡") == ("area_sqm", 14.2, None, None)
    assert parse_ocr_text("3.6×4.2m") == ("room_dims", None, [3.6, 4.2], None)
    assert parse_ocr_text("主卧") == ("room_name", None, None, "bedroom")
    assert parse_ocr_text("3600") == ("dimension_mm", 3600.0, None, None)

    orig, sem = _make_synthetic_floorplan()
    pre = preprocess_floorplan(encode_bgr_to_png_base64(orig), "image/png")
    assert pre.width_px == 800
    assert pre.scale_ratio == 1.0

    client = TestClient(app)
    r_health = client.get("/health")
    assert r_health.status_code == 200
    assert r_health.json()["status"] == "ok"

    r_vec = client.post(
        "/api/v1/vectorize",
        json={
            "normalized_image_base64": pre.normalized_image_base64,
            "semantic_image_base64": encode_bgr_to_png_base64(sem),
            "ocr_items": [],
        },
    )
    assert r_vec.status_code == 200
    data = r_vec.json()
    assert data["quality_gate"]["passed"] is True
    assert len(data["walls"]) >= 6
    assert len(data["rooms"]) >= 3


def test_7_orthogonal_walls_bare_shell_doorway_bridging_hollow_flue_and_outer_chain_scale():
    """
    Regression test for:
      - Zero diagonal corner fragments on orthogonal 90-deg L/T-junctions
      - CV doorway-gap bridging closes bare-shell interior doorways (without red blocks)
      - Hollow yellow X-box flues classified as 'flue', small dots as 'sewage_stack'
      - CAD outer dimension chain calibration + L1 unsplit-room guard
    """
    sem = np.full((600, 700, 3), 255, dtype=np.uint8)
    BLACK = (0, 0, 0)
    BLUE = (255, 0, 0)
    GREEN = (0, 255, 0)
    YELLOW = (0, 255, 255)

    # Outer 500x400px orthogonal perimeter (at 20mm/px -> 10000 x 8000mm)
    cv2.line(sem, (100, 100), (600, 100), BLACK, 12)
    cv2.line(sem, (100, 100), (100, 500), BLACK, 12)
    cv2.line(sem, (100, 500), (600, 500), BLACK, 12)
    cv2.line(sem, (600, 100), (600, 500), BLACK, 12)

    # Top window (100px = 2000mm)
    cv2.line(sem, (160, 100), (260, 100), GREEN, 12)

    # Interior vertical partition with a 50px (~1000mm) bare-shell doorway gap (NO red block!)
    cv2.line(sem, (350, 100), (350, 260), BLUE, 10)
    cv2.line(sem, (350, 310), (350, 500), BLUE, 10)

    # Hollow yellow X-box flue (20x20px -> 400x400mm) with 2px stroke outline + X
    cv2.rectangle(sem, (120, 120), (140, 140), YELLOW, 2)
    cv2.line(sem, (120, 120), (140, 140), YELLOW, 1)
    cv2.line(sem, (140, 120), (120, 140), YELLOW, 1)

    # Small yellow circular riser dot (6x6px -> 120mm)
    cv2.circle(sem, (560, 140), 3, YELLOW, -1)

    raw = vectorize_aligned_semantic_map(sem)

    # 1. Zero diagonal corner fragments
    diag_walls = [
        w for w in raw.walls
        if abs(w.end_px[0] - w.start_px[0]) > 1.0 and abs(w.end_px[1] - w.start_px[1]) > 1.0
    ]
    assert len(diag_walls) == 0, f"Expected 0 diagonal walls, got {diag_walls}"

    # 2. Bare-shell doorway gap bridged into 2 distinct closed rooms
    assert len(raw.rooms) == 2, f"Expected 2 rooms after doorway bridging, got {len(raw.rooms)}"

    # 3. Outer dimension chain calibration (5000 + 5000 = 10000mm over 500px -> 20 mm/px)
    ocr_items = [
        OcrItem(
            text="5000",
            confidence=0.99,
            center_px=(225.0, 60.0),
            bbox_px=[[200, 50], [250, 50], [250, 70], [200, 70]],
            parsed_kind="dimension_mm",
            numeric_value=5000.0,
        ),
        OcrItem(
            text="5000",
            confidence=0.99,
            center_px=(475.0, 60.0),
            bbox_px=[[450, 50], [500, 50], [500, 70], [450, 70]],
            parsed_kind="dimension_mm",
            numeric_value=5000.0,
        ),
    ]
    cal, _offset, walls, openings, mep_nodes, rooms = assemble_bim_topology(raw, ocr_items)
    assert cal.source == "ocr_dimension"
    assert abs(cal.mm_per_pixel - 20.0) <= 1.0, f"Expected ~20 mm/px, got {cal.mm_per_pixel}"

    # 4. Hollow yellow X-box -> flue; small dot -> sewage_stack
    flues = [m for m in mep_nodes if m.type == "flue" and not m.is_suggested_ghost]
    risers = [m for m in mep_nodes if m.type == "sewage_stack" and not m.is_suggested_ghost]
    assert len(flues) == 1, f"Expected 1 hollow X-box flue, got {mep_nodes}"
    assert len(risers) == 1, f"Expected 1 riser dot, got {mep_nodes}"


def test_8_partial_outer_chain_rejected_and_window_spanning_wall_not_false_bay():
    """
    Regression test for:
      - Partial outer dimension chain with a >56% internal OCR gap is rejected instead of corrupting scale
      - Single overall dimension (总深 8000mm) cross-validates and dominates incomplete chains
      - A regular window spanning an entire wall bay (90%+ green) retains normal thickness and is NOT misclassified as bay_window
    """
    sem = np.full((600, 700, 3), 255, dtype=np.uint8)
    BLACK = (0, 0, 0)
    GREEN = (0, 255, 0)

    # Outer 500x400px orthogonal perimeter with thick 14px walls (20 mm/px -> 10000 x 8000mm)
    cv2.line(sem, (100, 100), (600, 100), BLACK, 14)
    cv2.line(sem, (100, 100), (100, 500), BLACK, 14)
    cv2.line(sem, (100, 500), (600, 500), BLACK, 14)
    cv2.line(sem, (600, 100), (600, 500), BLACK, 14)
    # Full-span regular window on top wall (same 14px thickness as wall, NOT a bay window)
    cv2.line(sem, (112, 100), (588, 100), GREEN, 14)

    raw = vectorize_aligned_semantic_map(sem)
    assert len(raw.openings) == 1
    assert not raw.openings[0].is_bay_window, "Full-span regular window must not be falsely flagged as bay_window"

    # Left overall total dim = 8000mm (exact 20 mm/px), plus a corrupted right vertical chain
    # missing middle segments (gap = 280px = 70% of 400px height -> sum 2000mm would give 5 mm/px!).
    ocr_items = [
        OcrItem(
            text="8000",
            confidence=0.98,
            center_px=(50.0, 300.0),
            bbox_px=[[35, 280], [65, 280], [65, 320], [35, 320]],
            parsed_kind="dimension_mm",
            numeric_value=8000.0,
        ),
        OcrItem(
            text="1000",
            confidence=0.95,
            center_px=(650.0, 140.0),
            bbox_px=[[635, 130], [665, 130], [665, 150], [635, 150]],
            parsed_kind="dimension_mm",
            numeric_value=1000.0,
        ),
        OcrItem(
            text="1000",
            confidence=0.95,
            center_px=(650.0, 460.0),
            bbox_px=[[635, 450], [665, 450], [665, 470], [635, 470]],
            parsed_kind="dimension_mm",
            numeric_value=1000.0,
        ),
    ]
    cal, _offset, _walls, _openings, _mep, _rooms = assemble_bim_topology(raw, ocr_items)
    assert cal.source == "ocr_dimension"
    assert abs(cal.mm_per_pixel - 20.0) <= 1.0, f"Partial chain corrupted scale: {cal.mm_per_pixel}"


def test_9_bay_window_return_walls_protected_and_window_endpoints_snapped():
    """
    Regression test for Issue 1 (P0):
      - Short blue L-shaped return walls framing a protruding thick green bay window are NEVER
        pruned by stub pruning or swallowed by union_mask max_thick.
      - Every window's host wall connects cleanly to perpendicular walls (zero floating ends)
        and window t_start/t_end snap flush to flanking wall inner faces.
    """
    sem = np.full((600, 700, 3), 255, dtype=np.uint8)
    BLACK = (0, 0, 0)
    BLUE = (255, 0, 0)
    GREEN = (0, 255, 0)

    # Outer room perimeter: x=100..500, y=140..460, wall thickness 14px
    cv2.line(sem, (100, 140), (100, 460), BLUE, 14)
    cv2.line(sem, (100, 460), (500, 460), BLACK, 14)
    cv2.line(sem, (500, 140), (500, 460), BLACK, 14)

    # Top wall with protruding thick bay window at x=160..320, y=95..145 (50px thick green!)
    # Framed by short horizontal step (100..150 at y=140) and short vertical return walls
    # at x=150 (y=95..140) and x=330 (y=95..140), plus top right wall (330..500 at y=140).
    cv2.line(sem, (100, 140), (150, 140), BLUE, 14)
    cv2.line(sem, (150, 95), (150, 140), BLUE, 14)
    cv2.rectangle(sem, (157, 95), (323, 145), GREEN, -1)
    cv2.line(sem, (330, 95), (330, 140), BLUE, 14)
    cv2.line(sem, (330, 140), (500, 140), BLUE, 14)

    raw = vectorize_aligned_semantic_map(sem)
    bay_wins = [o for o in raw.openings if o.category == "window" and o.is_bay_window]
    assert len(bay_wins) == 1, f"Expected 1 bay window, got {raw.openings}"

    wall_map = {w.id: w for w in raw.walls}
    bw = bay_wins[0]
    host = wall_map[bw.wall_id]

    # Both endpoints of the bay window host wall must connect tightly to perpendicular walls (<= 4px)
    for pt in (host.start_px, host.end_px):
        min_d = min(
            float(
                np.hypot(
                    pt[0] - (o.start_px[0] + max(0.0, min(1.0, ((pt[0] - o.start_px[0]) * (o.end_px[0] - o.start_px[0]) + (pt[1] - o.start_px[1]) * (o.end_px[1] - o.start_px[1])) / max(1e-6, (o.end_px[0] - o.start_px[0]) ** 2 + (o.end_px[1] - o.start_px[1]) ** 2))) * (o.end_px[0] - o.start_px[0])),
                    pt[1] - (o.start_px[1] + max(0.0, min(1.0, ((pt[0] - o.start_px[0]) * (o.end_px[0] - o.start_px[0]) + (pt[1] - o.start_px[1]) * (o.end_px[1] - o.start_px[1])) / max(1e-6, (o.end_px[0] - o.start_px[0]) ** 2 + (o.end_px[1] - o.start_px[1]) ** 2))) * (o.end_px[1] - o.start_px[1])),
                )
            )
            for o in raw.walls
            if o.id != host.id
        )
        assert min_d <= 4.0, f"Bay window host endpoint {pt} is floating (min_d={min_d:.1f}px)"

    assert len(raw.rooms) == 1, f"Expected 1 closed room, got {len(raw.rooms)}"


def test_10_room_naming_priority_window_callout_calibration_and_kitchen_door_swing():
    """
    Regression test for Issues 2, 3, and 4B:
      - Multi-label room naming hierarchy: 客餐厅 > 主卧室 > 厨房 > 过道 (even when 过道 has higher confidence)
      - Explicit CK window callout OCR parsing & L1.5 linear calibration priority over area calibration
      - Kitchen door (<1200mm) swings inward into kitchen; kitchen door (>=1200mm) becomes sliding_door
    """
    # 1. Verify CK window callout OCR parsing (including compact LD suffix without whitespace)
    assert parse_ocr_text("CK: 1560") == ("dimension_mm", 1560.0, None, None)
    assert parse_ocr_text("CK2060") == ("dimension_mm", 2060.0, None, None)
    assert parse_ocr_text("CK 3550 LD500") == ("dimension_mm", 3550.0, None, None)
    assert parse_ocr_text("CK1560LD500") == ("dimension_mm", 1560.0, None, None)

    # Build a 2-room orthogonal plan:
    # Left room (厨房): x=100..260 (160px = 2400mm at 15mm/px), y=100..400 (300px = 4500mm)
    # Right room (客餐厅 + 过道): x=260..600 (340px = 5100mm), y=100..400
    # Top windows: left 80px (CK1200), right 160px (CK2400)
    # Door between kitchen and living on vertical wall x=260: 60px wide (= 900mm < 1200mm)
    sem = np.full((520, 720, 3), 255, dtype=np.uint8)
    BLACK = (0, 0, 0)
    BLUE = (255, 0, 0)
    RED = (0, 0, 255)
    GREEN = (0, 255, 0)

    cv2.line(sem, (100, 100), (600, 100), BLACK, 16)
    cv2.line(sem, (100, 100), (100, 400), BLACK, 16)
    cv2.line(sem, (100, 400), (600, 400), BLACK, 16)
    cv2.line(sem, (600, 100), (600, 400), BLACK, 16)
    cv2.line(sem, (260, 100), (260, 400), BLUE, 14)

    # Two top windows (use rectangle for exact 80px and 160px widths without cv2.line round caps)
    cv2.rectangle(sem, (140, 92), (220, 108), GREEN, -1)  # 80px -> 1200mm at 15mm/px
    cv2.rectangle(sem, (340, 92), (500, 108), GREEN, -1)  # 160px -> 2400mm at 15mm/px
    # Kitchen door on x=260, y=220..280 (60px -> 900mm)
    cv2.rectangle(sem, (253, 220), (267, 280), RED, -1)

    raw = vectorize_aligned_semantic_map(sem)
    assert len(raw.rooms) == 2

    ocr_items = [
        # Right room has BOTH 过道 (higher confidence!) and 客餐厅 (lower confidence)
        OcrItem(
            text="过道",
            confidence=0.99,
            center_px=(310.0, 250.0),
            bbox_px=[[295, 240], [325, 240], [325, 260], [295, 260]],
            parsed_kind="room_name",
            room_type="corridor",
        ),
        OcrItem(
            text="客餐厅",
            confidence=0.91,
            center_px=(460.0, 250.0),
            bbox_px=[[440, 240], [480, 240], [480, 260], [440, 260]],
            parsed_kind="room_name",
            room_type="ldk",
        ),
        # Left room is 厨房
        OcrItem(
            text="厨房",
            confidence=0.96,
            center_px=(180.0, 250.0),
            bbox_px=[[165, 240], [195, 240], [195, 260], [165, 260]],
            parsed_kind="room_name",
            room_type="kitchen",
        ),
        # Explicit CK window width callouts (true scale = 15.0 mm/px)
        OcrItem(
            text="CK: 1200",
            confidence=0.95,
            center_px=(180.0, 80.0),
            bbox_px=[[155, 70], [205, 70], [205, 90], [155, 90]],
            parsed_kind="dimension_mm",
            numeric_value=1200.0,
        ),
        OcrItem(
            text="CK: 2400",
            confidence=0.95,
            center_px=(420.0, 80.0),
            bbox_px=[[395, 70], [445, 70], [445, 90], [395, 90]],
            parsed_kind="dimension_mm",
            numeric_value=2400.0,
        ),
    ]

    cal, _offset, walls, openings, _mep, rooms = assemble_bim_topology(raw, ocr_items)

    # 2. L1.5 linear window callout calibration beats fallback and recovers ~15.0 mm/px
    assert cal.source == "ocr_dimension"
    assert abs(cal.mm_per_pixel - 15.0) <= 0.8, f"Expected ~15.0 mm/px, got {cal.mm_per_pixel}"

    # 3. Right room MUST be named 客餐厅, NOT 过道
    room_names = {r.name for r in rooms}
    assert "客餐厅" in room_names, f"Expected 客餐厅 to beat 过道, got {room_names}"
    assert "过道" not in room_names

    # 4. Kitchen door (<1200mm) must be a swing_door swinging INWARD into the kitchen (left of x=260)
    doors = [o for o in openings if o.category == "door"]
    assert len(doors) == 1
    kd = doors[0]
    assert kd.subtype == "swing_door", f"Expected swing_door for 900mm kitchen door, got {kd.subtype}"
    # Host wall x=260 goes top->bottom (vy > 0, vx = 0):
    # SVG +normal (-uy, +ux) = (-1, 0) points LEFT into the kitchen -> swing_in must be True (*_in)!
    assert kd.swing_dir in ("left_in", "right_in"), (
        f"Kitchen door must swing inward into kitchen (*_in), got {kd.swing_dir}"
    )

    # 5. Kitchen door >= 1200mm (e.g. 90px = 1350mm) must become sliding_door
    sem_wide = sem.copy()
    cv2.rectangle(sem_wide, (253, 200), (267, 290), RED, -1)
    raw_wide = vectorize_aligned_semantic_map(sem_wide)
    _cal2, _off2, _w2, ops2, _m2, _r2 = assemble_bim_topology(raw_wide, ocr_items)
    doors_wide = [o for o in ops2 if o.category == "door"]
    assert len(doors_wide) == 1
    assert doors_wide[0].subtype == "sliding_door", (
        f"Expected sliding_door for >=1200mm kitchen door, got {doors_wide[0].subtype}"
    )


def test_11_real_last_semantic_map_end_to_end():
    """
    End-to-end verification on debug_outputs/stage2-seedream/last-semantic-map.png:
      (1) Zero floating window ends (including CK500 top-right corner at 1.0x AND 0.75x)
      (2) 31.7 m² open-plan zone labeled 客餐厅 when both 客餐厅 and 过道 fall inside
      (3) Top 3 windows within +-6% of 1560 / 2060 / 3550mm and total width near 10800mm
      (4) Kitchen right doorway (virtual bridge) promoted into clickable door swinging inward into 厨房
      (5) 卧室 8.3 m² has 0 flues and 0 risers; 主卫 ghost riser is far from CK860 LD900 window
    """
    from pathlib import Path

    sem_path = Path(__file__).resolve().parents[3] / "debug_outputs" / "stage2-seedream" / "last-semantic-map.png"
    if not sem_path.exists():
        return

    bgr = cv2.imread(str(sem_path))
    assert bgr is not None
    raw = vectorize_aligned_semantic_map(bgr)
    assert len(raw.rooms) == 11, f"Expected 11 closed rooms, got {len(raw.rooms)}"
    assert len(raw.mep_items) >= 3, f"Expected >=3 raw yellow blobs, got {len(raw.mep_items)}"

    # Zero degenerate/zero-length walls
    for w in raw.walls:
        wlen = float(np.hypot(w.end_px[0] - w.start_px[0], w.end_px[1] - w.start_px[1]))
        assert wlen >= 6.0, f"Degenerate wall {w.id} with length {wlen:.2f}px"

    # (1) Zero floating window host wall endpoints at 1.0x, plus CK500 top-right corner 100% closed at 0.75x & 0.5x
    def _min_dist_to_other_walls(pt: tuple[float, float], exclude_id: str, walls_list: list) -> float:
        return min(
            float(
                np.hypot(
                    pt[0] - (o.start_px[0] + max(0.0, min(1.0, ((pt[0] - o.start_px[0]) * (o.end_px[0] - o.start_px[0]) + (pt[1] - o.start_px[1]) * (o.end_px[1] - o.start_px[1])) / max(1e-6, (o.end_px[0] - o.start_px[0]) ** 2 + (o.end_px[1] - o.start_px[1]) ** 2))) * (o.end_px[0] - o.start_px[0])),
                    pt[1] - (o.start_px[1] + max(0.0, min(1.0, ((pt[0] - o.start_px[0]) * (o.end_px[0] - o.start_px[0]) + (pt[1] - o.start_px[1]) * (o.end_px[1] - o.start_px[1])) / max(1e-6, (o.end_px[0] - o.start_px[0]) ** 2 + (o.end_px[1] - o.start_px[1]) ** 2))) * (o.end_px[1] - o.start_px[1])),
                )
            )
            for o in walls_list
            if o.id != exclude_id
        )

    wall_map = {w.id: w for w in raw.walls}
    windows = [o for o in raw.openings if o.category == "window"]
    assert len(windows) >= 7
    for win in windows:
        hw = wall_map[win.wall_id]
        for pt in (hw.start_px, hw.end_px):
            min_d = _min_dist_to_other_walls(pt, hw.id, raw.walls)
            assert min_d <= 4.0, f"Floating window {win.id} on {hw.id} at {pt} (min_d={min_d:.1f}px)"

    for scale in (0.75, 0.5):
        h0, w0 = bgr.shape[:2]
        r_s = vectorize_aligned_semantic_map(
            cv2.resize(bgr, (int(w0 * scale), int(h0 * scale)), interpolation=cv2.INTER_AREA)
        )
        wmap_s = {w.id: w for w in r_s.walls}
        ck500_wins = [
            o for o in r_s.openings
            if o.category == "window"
            and 1200 * scale <= o.center_px[0] <= 1360 * scale
            and 320 * scale <= o.center_px[1] <= 385 * scale
        ]
        assert len(ck500_wins) == 1, f"scale={scale}: Expected CK500 window, got {ck500_wins}"
        hw_s = wmap_s[ck500_wins[0].wall_id]
        for pt in (hw_s.start_px, hw_s.end_px):
            min_d = _min_dist_to_other_walls(pt, hw_s.id, r_s.walls)
            assert min_d <= 4.0, f"scale={scale}: CK500 host wall {hw_s.id} unclosed at {pt} (min_d={min_d:.1f}px)"

    # (2) & (3) & (4) & (5): Test with realistic CAD OCR labels (area-only fallback AND linear CK/outer dims)
    base_room_ocr = [
        OcrItem(text="客餐厅", confidence=0.92, center_px=(1620.0, 900.0), bbox_px=[[1580, 880], [1660, 880], [1660, 920], [1580, 920]], parsed_kind="room_name", room_type="ldk"),
        OcrItem(text="过道", confidence=0.99, center_px=(1100.0, 1010.0), bbox_px=[[1080, 1000], [1120, 1000], [1120, 1020], [1080, 1020]], parsed_kind="room_name", room_type="corridor"),
        OcrItem(text="31.7㎡", confidence=0.97, center_px=(1620.0, 960.0), bbox_px=[[1580, 945], [1660, 945], [1660, 975], [1580, 975]], parsed_kind="area_sqm", numeric_value=31.7),
        OcrItem(text="主卧室", confidence=0.96, center_px=(780.0, 560.0), bbox_px=[[740, 540], [820, 540], [820, 580], [740, 580]], parsed_kind="room_name", room_type="bedroom"),
        OcrItem(text="12.6㎡", confidence=0.96, center_px=(780.0, 610.0), bbox_px=[[740, 595], [820, 595], [820, 625], [740, 625]], parsed_kind="area_sqm", numeric_value=12.6),
        OcrItem(text="卧室", confidence=0.96, center_px=(1180.0, 560.0), bbox_px=[[1140, 540], [1220, 540], [1220, 580], [1140, 580]], parsed_kind="room_name", room_type="bedroom"),
        OcrItem(text="卧室", confidence=0.96, center_px=(750.0, 1100.0), bbox_px=[[710, 1080], [790, 1080], [790, 1120], [710, 1120]], parsed_kind="room_name", room_type="bedroom"),
        OcrItem(text="主卫", confidence=0.96, center_px=(680.0, 820.0), bbox_px=[[640, 800], [720, 800], [720, 840], [640, 840]], parsed_kind="room_name", room_type="bathroom"),
        OcrItem(text="公卫", confidence=0.96, center_px=(1080.0, 1180.0), bbox_px=[[1040, 1160], [1120, 1160], [1120, 1200], [1040, 1200]], parsed_kind="room_name", room_type="bathroom"),
        OcrItem(text="厨房", confidence=0.97, center_px=(1280.0, 1280.0), bbox_px=[[1250, 1265], [1310, 1265], [1310, 1295], [1250, 1295]], parsed_kind="room_name", room_type="kitchen"),
        OcrItem(text="玄关", confidence=0.96, center_px=(1495.0, 1500.0), bbox_px=[[1460, 1480], [1530, 1480], [1530, 1520], [1460, 1520]], parsed_kind="room_name", room_type="entry"),
    ]

    # Case A: Area-only fallback (tests centerline + bay-window shrinkage compensation)
    cal_a, _off_a, walls_a, ops_a, mep_a, rooms_a = assemble_bim_topology(raw, base_room_ocr)
    assert cal_a.source == "ocr_area"
    ldk_rooms = [r for r in rooms_a if r.name == "客餐厅"]
    assert len(ldk_rooms) == 1, f"Expected 客餐厅 to win over 过道, got {[r.name for r in rooms_a]}"
    assert not any(r.name == "过道" for r in rooms_a)

    # (5a) Zero flues and zero risers in bedrooms (all hallucinated bedroom yellow blobs discarded)
    room_by_id_a = {r.id: r for r in rooms_a}
    bedroom_mep = [
        m for m in mep_a if m.room_id and room_by_id_a[m.room_id].room_type == "bedroom"
    ]
    assert len(bedroom_mep) == 0, f"Hallucinated bedroom MEP leaked: {bedroom_mep}"

    # (5b) 主卫 & 公卫 ghost risers are placed far from windows AND doors (>= 650mm clearance)
    master_bath_ids = {r.id for r in rooms_a if r.name == "主卫"}
    master_bath_ghosts = [m for m in mep_a if m.is_suggested_ghost and m.room_id in master_bath_ids]
    assert len(master_bath_ghosts) == 1
    g_center = master_bath_ghosts[0].center_mm
    assert g_center[0] > 1200.0, f"主卫 ghost riser too close to left exterior window: {g_center}"

    wmap_mm_a = {w.id: w for w in walls_a}
    for op in ops_a:
        hw_mm = wmap_mm_a[op.wall_id]
        hw_len = float(np.hypot(hw_mm.end_mm[0] - hw_mm.start_mm[0], hw_mm.end_mm[1] - hw_mm.start_mm[1]))
        assert op.t_start * hw_len + op.width_mm <= hw_len + 15.0, (
            f"Opening {op.id} overflows host wall {hw_mm.id}: t_start={op.t_start}, w={op.width_mm}, len={hw_len:.1f}"
        )

    for gm in [m for m in mep_a if m.is_suggested_ghost]:
        for op in ops_a:
            hw_mm = wmap_mm_a[op.wall_id]
            p0 = (
                hw_mm.start_mm[0] + (hw_mm.end_mm[0] - hw_mm.start_mm[0]) * op.t_start,
                hw_mm.start_mm[1] + (hw_mm.end_mm[1] - hw_mm.start_mm[1]) * op.t_start,
            )
            p1 = (
                hw_mm.start_mm[0] + (hw_mm.end_mm[0] - hw_mm.start_mm[0]) * op.t_end,
                hw_mm.start_mm[1] + (hw_mm.end_mm[1] - hw_mm.start_mm[1]) * op.t_end,
            )
            vx, vy = p1[0] - p0[0], p1[1] - p0[1]
            l2 = max(1e-6, vx * vx + vy * vy)
            t = max(0.0, min(1.0, ((gm.center_mm[0] - p0[0]) * vx + (gm.center_mm[1] - p0[1]) * vy) / l2))
            d_op = float(np.hypot(gm.center_mm[0] - (p0[0] + t * vx), gm.center_mm[1] - (p0[1] + t * vy)))
            assert d_op >= 650.0, f"Ghost {gm.id} at {gm.center_mm} too close ({d_op:.0f}mm) to opening {op.id}"

    # Check top 3 main facade windows (y < 320) within +-6% of 1560 / 2060 / 3550mm and total width near 10800mm
    top_wins = sorted(
        [o for o in ops_a if o.category == "window" and wall_map[o.wall_id].start_px[1] < 320],
        key=lambda o: wall_map[o.wall_id].start_px[0],
    )
    assert len(top_wins) == 3
    for win_op, target in zip(top_wins, (1560.0, 2060.0, 3550.0), strict=False):
        err_pct = abs(win_op.width_mm - target) / target
        assert err_pct <= 0.06, f"Window {win_op.id} width {win_op.width_mm}mm vs {target}mm ({err_pct*100:.1f}%)"

    xs_mm = [p[0] for w in walls_a for p in (w.start_mm, w.end_mm)]
    total_w_mm = max(xs_mm) - min(xs_mm)
    assert 10150.0 <= total_w_mm <= 11450.0, f"Total width {total_w_mm}mm far from ~10800mm"

    # Kitchen door (on vertical wall x≈1404 between 厨房 on left and 客餐厅 on right) must exist
    # (promoted from virtual bridge when red was omitted) and swing INWARD into 厨房 (*_in)
    kitchen_doors = [
        o for o in ops_a
        if o.category == "door"
        and o.wall_id in wall_map
        and abs(wall_map[o.wall_id].start_px[0] - 1404.0) < 15.0
        and abs(wall_map[o.wall_id].end_px[0] - wall_map[o.wall_id].start_px[0]) < 5.0
        and wall_map[o.wall_id].start_px[1] > 1000.0
    ]
    assert len(kitchen_doors) == 1, f"Expected 1 kitchen door on right wall, got {kitchen_doors}"
    assert kitchen_doors[0].swing_dir in ("left_in", "right_in"), (
        f"Kitchen door swung outward: {kitchen_doors[0].swing_dir}"
    )

    # Case B: Linear outer CAD dimensions + CK window widths present -> L1.5 prioritizes linear OCR
    linear_ocr = base_room_ocr + [
        OcrItem(text="10800", confidence=0.98, center_px=(1170.0, 170.0), bbox_px=[[1130, 160], [1210, 160], [1210, 180], [1130, 180]], parsed_kind="dimension_mm", numeric_value=10800.0),
        OcrItem(text="CK: 1560", confidence=0.95, center_px=(730.0, 260.0), bbox_px=[[700, 250], [760, 250], [760, 270], [700, 270]], parsed_kind="dimension_mm", numeric_value=1560.0),
        OcrItem(text="CK: 2060", confidence=0.95, center_px=(1115.0, 260.0), bbox_px=[[1085, 250], [1145, 250], [1145, 270], [1085, 270]], parsed_kind="dimension_mm", numeric_value=2060.0),
        OcrItem(text="CK: 3550", confidence=0.95, center_px=(1625.0, 260.0), bbox_px=[[1595, 250], [1655, 250], [1655, 270], [1595, 270]], parsed_kind="dimension_mm", numeric_value=3550.0),
    ]
    cal_b, _off_b, walls_b, ops_b, _mep_b, _rooms_b = assemble_bim_topology(raw, linear_ocr)
    assert cal_b.source == "ocr_dimension"
    xs_b = [p[0] for w in walls_b for p in (w.start_mm, w.end_mm)]
    total_w_b = max(xs_b) - min(xs_b)
    assert abs(total_w_b - 10800.0) <= 400.0, f"L1.5 total width {total_w_b}mm far from 10800mm"
    top_wins_b = sorted(
        [o for o in ops_b if o.category == "window" and wall_map[o.wall_id].start_px[1] < 320],
        key=lambda o: wall_map[o.wall_id].start_px[0],
    )
    for win_op, target in zip(top_wins_b, (1560.0, 2060.0, 3550.0), strict=False):
        err_pct = abs(win_op.width_mm - target) / target
        assert err_pct <= 0.06, f"L1.5 Window {win_op.id} width {win_op.width_mm}mm vs {target}mm ({err_pct*100:.1f}%)"

    # Case C: Real CAD top axis chain (3260, 3390, 3550, 10120) + CK window callouts -> facade-span calibration
    axis_ck_ocr = base_room_ocr + [
        OcrItem(text="3260", confidence=0.96, center_px=(780.0, 210.0), bbox_px=[[750, 200], [810, 200], [810, 220], [750, 220]], parsed_kind="dimension_mm", numeric_value=3260.0),
        OcrItem(text="3390", confidence=0.96, center_px=(1190.0, 210.0), bbox_px=[[1160, 200], [1220, 200], [1220, 220], [1160, 220]], parsed_kind="dimension_mm", numeric_value=3390.0),
        OcrItem(text="3550", confidence=0.96, center_px=(1625.0, 210.0), bbox_px=[[1595, 200], [1655, 200], [1655, 220], [1595, 220]], parsed_kind="dimension_mm", numeric_value=3550.0),
        OcrItem(text="10120", confidence=0.97, center_px=(1190.0, 160.0), bbox_px=[[1150, 150], [1230, 150], [1230, 170], [1150, 170]], parsed_kind="dimension_mm", numeric_value=10120.0),
        OcrItem(text="CK: 1560", confidence=0.95, center_px=(730.0, 260.0), bbox_px=[[700, 250], [760, 250], [760, 270], [700, 270]], parsed_kind="dimension_mm", numeric_value=1560.0),
        OcrItem(text="CK: 2060", confidence=0.95, center_px=(1115.0, 260.0), bbox_px=[[1085, 250], [1145, 250], [1145, 270], [1085, 270]], parsed_kind="dimension_mm", numeric_value=2060.0),
        OcrItem(text="CK: 3550", confidence=0.95, center_px=(1625.0, 260.0), bbox_px=[[1595, 250], [1655, 250], [1655, 270], [1595, 270]], parsed_kind="dimension_mm", numeric_value=3550.0),
    ]
    cal_c, _off_c, walls_c, ops_c, _mep_c, _rooms_c = assemble_bim_topology(raw, axis_ck_ocr)
    assert cal_c.source == "ocr_dimension"
    xs_c = [p[0] for w in walls_c for p in (w.start_mm, w.end_mm)]
    total_w_c = max(xs_c) - min(xs_c)
    assert abs(total_w_c - 10800.0) <= 400.0, f"L1.5 axis+CK total width {total_w_c}mm far from 10800mm"
    top_wins_c = sorted(
        [o for o in ops_c if o.category == "window" and wall_map[o.wall_id].start_px[1] < 320],
        key=lambda o: wall_map[o.wall_id].start_px[0],
    )
    for win_op, target in zip(top_wins_c, (1560.0, 2060.0, 3550.0), strict=False):
        err_pct = abs(win_op.width_mm - target) / target
        assert err_pct <= 0.06, f"L1.5 axis+CK Window {win_op.id} width {win_op.width_mm}mm vs {target}mm ({err_pct*100:.1f}%)"


def test_12_four_targeted_fixes_regression():
    """
    Deterministic synthetic regression for all 4 targeted fixes:
      1. Window gap-bridging: green window between perpendicular blue drop wall and short black
         horizontal stub extends host wall across full opening span (never clamped onto stub).
      2. BIM spatial whitelist + flue rectangularity + <400mm corner deduplication:
         - Yellow blobs in bedroom (dry space) discarded
         - Duplicate flues <400mm apart in kitchen deduplicated to 1
         - Valid bathroom/kitchen flues preserved
      3. Virtual doorway bridge (700~1400mm) between 厨房 and 客餐厅 promoted into editable door,
         while open 玄关 <-> 客餐厅 pass-through is not turned into a door.
      4. Ghost riser in 主卫 placed at interior corner farthest from top-left exterior window.
    """
    sem = np.full((600, 760, 3), 255, dtype=np.uint8)
    BLACK = (0, 0, 0)
    BLUE = (255, 0, 0)
    GREEN = (0, 255, 0)
    YELLOW = (0, 255, 255)

    # Outer perimeter: 540x400px (at 20mm/px -> 10800 x 8000mm)
    # Top edge has a recessed step on right: blue drop wall at x=420 (y=100..150),
    # green window bridging x=428..474 (with 2px seam!), black stub x=476..640 at y=150.
    cv2.line(sem, (100, 100), (420, 100), BLACK, 12)
    cv2.line(sem, (420, 100), (420, 150), BLUE, 12)
    cv2.line(sem, (428, 150), (474, 150), GREEN, 12)
    cv2.line(sem, (476, 150), (640, 150), BLACK, 12)
    cv2.line(sem, (640, 150), (640, 500), BLACK, 12)
    cv2.line(sem, (100, 500), (640, 500), BLACK, 12)
    cv2.line(sem, (100, 100), (100, 500), BLACK, 12)

    # Left top-left bathroom (主卫): x=100..260, y=100..280 with top-left window at y=120..200
    cv2.line(sem, (100, 125), (100, 195), GREEN, 12)
    cv2.line(sem, (100, 280), (260, 280), BLUE, 10)
    cv2.line(sem, (260, 100), (260, 280), BLUE, 10)

    # Bottom-left bedroom (卧室): x=100..300, y=280..500
    cv2.line(sem, (300, 280), (300, 500), BLUE, 10)
    cv2.line(sem, (260, 280), (300, 280), BLUE, 10)

    # Bottom-middle kitchen (厨房): x=300..460, y=280..500 with MISSING red doorway on right wall (x=460, y=280..330)
    cv2.line(sem, (300, 280), (460, 280), BLUE, 10)
    cv2.line(sem, (460, 330), (460, 500), BLUE, 10)  # 50px = 1000mm blank gap at y=280..330!

    # Hallucinated yellow blobs inside bedroom (must ALL be discarded!)
    cv2.rectangle(sem, (125, 430), (145, 450), YELLOW, -1)
    cv2.circle(sem, (165, 440), 5, YELLOW, -1)

    # Two separate duplicate flues <400mm apart (4px gap = 80mm, center-to-center ~340mm) in kitchen corner
    cv2.rectangle(sem, (315, 295), (329, 309), YELLOW, -1)  # 15x15px = 300x300mm
    cv2.rectangle(sem, (334, 295), (346, 307), YELLOW, -1)  # 13x13px = 260x260mm, 5px apart -> 2 raw components!

    raw = vectorize_aligned_semantic_map(sem)
    assert len(raw.rooms) >= 4
    kitchen_raw_mep = [m for m in raw.mep_items if 305 <= m.center_px[0] <= 360 and 290 <= m.center_px[1] <= 330]
    assert len(kitchen_raw_mep) == 2, f"Expected 2 separate raw kitchen flue blobs, got {kitchen_raw_mep}"

    ocr_items = [
        OcrItem(text="10800", confidence=0.98, center_px=(370.0, 60.0), bbox_px=[[340, 50], [400, 50], [400, 70], [340, 70]], parsed_kind="dimension_mm", numeric_value=10800.0),
        OcrItem(text="主卫", confidence=0.98, center_px=(180.0, 190.0), bbox_px=[[160, 180], [200, 180], [200, 200], [160, 200]], parsed_kind="room_name", room_type="bathroom"),
        OcrItem(text="卧室", confidence=0.98, center_px=(200.0, 390.0), bbox_px=[[180, 380], [220, 380], [220, 400], [180, 400]], parsed_kind="room_name", room_type="bedroom"),
        OcrItem(text="厨房", confidence=0.98, center_px=(380.0, 390.0), bbox_px=[[360, 380], [400, 380], [400, 400], [360, 400]], parsed_kind="room_name", room_type="kitchen"),
        OcrItem(text="客餐厅", confidence=0.98, center_px=(540.0, 350.0), bbox_px=[[510, 340], [570, 340], [570, 360], [510, 360]], parsed_kind="room_name", room_type="ldk"),
    ]

    cal, _off, walls, ops, mep, rooms = assemble_bim_topology(raw, ocr_items)
    wmap = {w.id: w for w in walls}
    rmap = {r.id: r for r in rooms}

    # (1) Gap-bridging window at y≈150 must sit on a wall spanning cleanly from x=420 to x=640 (zero gap)
    step_wins = [o for o in ops if o.category == "window" and abs(wmap[o.wall_id].start_mm[1] - wmap[o.wall_id].end_mm[1]) < 20.0]
    assert len(step_wins) == 1, f"Expected 1 horizontal bridging window, got {step_wins}"
    hw = wmap[step_wins[0].wall_id]
    assert abs(hw.start_mm[0] - (420 - 100) * cal.mm_per_pixel) <= 220.0, f"Host wall did not extend to drop wall: {hw}"
    assert step_wins[0].width_mm >= 700.0, f"Gap-bridging window was clamped too short: {step_wins[0].width_mm}"

    # (2) Zero bedroom MEP + kitchen flues deduplicated to 1
    bed_mep = [m for m in mep if m.room_id and rmap[m.room_id].room_type == "bedroom"]
    assert len(bed_mep) == 0, f"Expected 0 bedroom MEP, got {bed_mep}"
    kit_flues = [m for m in mep if m.type == "flue" and not m.is_suggested_ghost and m.room_id and rmap[m.room_id].room_type == "kitchen"]
    assert len(kit_flues) == 1, f"Expected 1 deduplicated kitchen flue, got {kit_flues}"

    # (3) Virtual doorway bridge on kitchen right wall promoted into clickable door swinging into 厨房
    bridge_doors = [o for o in ops if o.id.startswith("D_BRIDGE_") and o.category == "door"]
    assert len(bridge_doors) == 1, f"Expected 1 promoted kitchen doorway bridge, got {bridge_doors}"
    assert 700.0 <= bridge_doors[0].width_mm <= 1400.0

    # (4) 主卫 ghost riser placed away from left exterior window (x=0)
    bath_ghosts = [m for m in mep if m.is_suggested_ghost and m.room_id and rmap[m.room_id].room_type == "bathroom"]
    assert len(bath_ghosts) == 1
    assert bath_ghosts[0].center_mm[0] > 1500.0, f"Ghost riser placed too close to left window: {bath_ghosts[0].center_mm}"


def test_explainable_classifier_dark_cad_invert_and_override():
    # 1. Dark-background AutoCAD screenshot -> classified as cad with dark_bg_inverted=True
    dark_cad = np.full((480, 640, 3), (35, 30, 26), dtype=np.uint8)
    cv2.rectangle(dark_cad, (80, 80), (560, 400), (0, 220, 0), 4)
    cv2.line(dark_cad, (320, 80), (320, 400), (220, 220, 220), 4)
    pre_dark = preprocess_floorplan(encode_bgr_to_png_base64(dark_cad), "image/png")
    assert pre_dark.source_type == "cad"
    assert pre_dark.detected_source_type == "cad"
    assert pre_dark.dark_bg_inverted is True
    assert pre_dark.classification_signals is not None
    assert pre_dark.classification_signals.is_dark_background is True
    assert "dark_cad_canvas" in pre_dark.classification_reason

    # 2. Manual source_type_override bypasses dark-CAD invert when forced to photo
    pre_override = preprocess_floorplan(
        encode_bgr_to_png_base64(dark_cad),
        "image/png",
        source_type_override="photo",
    )
    assert pre_override.source_type == "photo"
    assert pre_override.detected_source_type == "cad"
    assert pre_override.dark_bg_inverted is False
    assert "manual_override" in pre_override.classification_reason

    # 3. Clean white-background CAD linework -> cad without inversion
    orig, _sem = _make_synthetic_floorplan()
    pre_white = preprocess_floorplan(encode_bgr_to_png_base64(orig), "image/png")
    assert pre_white.source_type == "cad"
    assert pre_white.dark_bg_inverted is False
    assert pre_white.classification_signals is not None
    assert pre_white.classification_signals.white_bg_ratio >= 0.72


def test_bim_rules_degenerate_opening_guard_and_calibration_sanity():
    from app.vectorizer import PixelOpening

    _orig, sem = _make_synthetic_floorplan()
    raw = vectorize_aligned_semantic_map(sem)
    assert len(raw.walls) >= 4
    first_wall_id = raw.walls[0].id

    # Inject a degenerate zero-span opening (t_start == t_end == 0.0)
    raw.openings.append(
        PixelOpening(
            id="D_DEGEN",
            wall_id=first_wall_id,
            t_start=0.0,
            t_end=0.0,
            width_px=6.0,
            thickness_px=8.0,
            category="door",
            is_bay_window=False,
            center_px=(100.0, 100.0),
        )
    )

    # Inject thin hand-drawn wall thickness (4.5px -> wall_scale ~48.8, diverging >1.5x from door_scale ~12.5)
    for w in raw.walls:
        if w.is_load_bearing and w.structural_role != "column":
            w.thickness_px = 4.5

    # Stray single-number OCR mismatch near wall midpoint (1000mm on a 300px wall -> 3.3 mm/px vs door prior ~12.5)
    w0 = raw.walls[0]
    mx = (w0.start_px[0] + w0.end_px[0]) * 0.5
    my = (w0.start_px[1] + w0.end_px[1]) * 0.5
    stray_ocr = [
        OcrItem(
            text="1000",
            confidence=0.99,
            center_px=(mx, my + 20.0),
            bbox_px=[[mx - 10, my + 10], [mx + 10, my + 10], [mx + 10, my + 30], [mx - 10, my + 30]],
            parsed_kind="dimension_mm",
            numeric_value=1000.0,
        )
    ]

    cal, _off, _walls, ops, _mep, _rooms = assemble_bim_topology(raw, stray_ocr)
    # 1. Degenerate opening must be filtered out
    assert not any(o.id == "D_DEGEN" for o in ops)
    assert all(0.0 <= o.t_start < o.t_end <= 1.0 for o in ops)
    # 2. Stray single-number L2b mismatch must be rejected, falling back to L3 door prior (~12-14 mm/px)
    assert cal.source == "arch_prior"
    assert 9.0 <= cal.mm_per_pixel <= 18.0, f"Unexpected scale {cal.mm_per_pixel}"




