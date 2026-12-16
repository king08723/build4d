from __future__ import annotations

import re

import numpy as np
from shapely.geometry import Point

from .schemas import (
    CalibrationResult,
    OcrItem,
    OpeningSubtype,
    SwingDir,
    VectorMepNode,
    VectorOpening,
    VectorRoom,
    VectorWall,
)
from .vectorizer import PixelOpening, PixelRoom, VectorizeRawResult

DEFAULT_DOOR_PRIOR_MM = 850.0
DEFAULT_LOAD_WALL_PRIOR_MM = 220.0
DEFAULT_PLAN_SPAN_MM = 11500.0

WINDOW_CALLOUT_TEXT_RE = re.compile(
    r"^\s*(?:CK|C)\s*[:：\-]?\s*(\d{3,4})(?:\s*mm)?(?:\s*[,/]?\s*LD\s*[:：\-]?\s*\d{2,4})?\s*$",
    re.IGNORECASE,
)

# Domain priority hierarchy when multiple OCR room labels fall inside the same closed polygon:
# Primary living spaces > Bedrooms & study > Service rooms > Circulation
ROOM_TYPE_PRIORITY: dict[str, int] = {
    "ldk": 40,       # 客餐厅
    "living": 38,    # 客厅 / 起居室
    "dining": 36,    # 餐厅
    "bedroom": 30,   # 主卧室 / 卧室 / 次卧 / 客卧
    "study": 28,     # 书房
    "kitchen": 20,   # 厨房
    "bathroom": 18,  # 主卫 / 公卫 / 客卫 / 卫生间
    "balcony": 16,   # 阳台 / 生活阳台 / 露台
    "storage": 14,   # 储物间 / 储藏间 / 衣帽间
    "corridor": 5,   # 过道 / 走廊
    "entry": 4,      # 玄关 / 门厅 / 入户
    "other": 1,
}

# Target priority for swing-door inward direction (doors swing INTO higher-priority private/service rooms,
# away from open circulation / living / dining spaces).
DOOR_SWING_TARGET_PRIORITY: dict[str, int] = {
    "kitchen": 40,
    "bathroom": 38,
    "storage": 34,
    "bedroom": 30,
    "study": 28,
    "balcony": 18,
    "other": 10,
    "entry": 6,
    "corridor": 5,
    "dining": 4,
    "living": 3,
    "ldk": 2,
}


# Residential BIM spatial whitelist for MEP flues & risers (烟道 / 立管)
WET_SERVICE_ROOM_TYPES: set[str] = {"kitchen", "bathroom", "balcony"}
DRY_LIVING_ROOM_TYPES: set[str] = {
    "bedroom",
    "living",
    "dining",
    "ldk",
    "study",
    "storage",
    "corridor",
    "entry",
}
CLOSED_FUNCTIONAL_ROOM_TYPES: set[str] = {"kitchen", "bedroom", "bathroom", "storage", "study"}
OPEN_CIRCULATION_ROOM_TYPES: set[str] = {"ldk", "living", "dining", "corridor", "entry"}


def _snap_wall_thickness_mm(raw_mm: float, is_load_bearing: bool, role: str) -> float:
    if role == "column":
        return float(max(200, min(600, round(raw_mm / 20.0) * 20)))
    if is_load_bearing:
        return 240.0 if raw_mm >= 215.0 else 200.0
    return 120.0 if raw_mm >= 110.0 else 100.0


def _match_ocr_to_rooms(
    rooms: list[PixelRoom], ocr_items: list[OcrItem]
) -> dict[str, list[OcrItem]]:
    """Assign each OCR item to the containing room polygon via Point-in-Polygon (or tight 25px fallback)."""
    mapping: dict[str, list[OcrItem]] = {r.id: [] for r in rooms}
    for item in ocr_items:
        pt = Point(item.center_px[0], item.center_px[1])
        hit_id: str | None = None
        for r in rooms:
            if r.shapely_poly.contains(pt):
                hit_id = r.id
                break
        if hit_id is None and rooms:
            best_dist = 25.0
            for r in rooms:
                d = float(r.shapely_poly.distance(pt))
                if d < best_dist:
                    best_dist = d
                    hit_id = r.id
        if hit_id is not None:
            mapping[hit_id].append(item)
    return mapping


def _room_label_rank(item: OcrItem) -> tuple[int, float]:
    rtype = item.room_type or "other"
    tier = ROOM_TYPE_PRIORITY.get(rtype, 1)
    if rtype == "bedroom" and "主卧" in item.text:
        tier += 1
    return (tier, item.confidence)


def _infer_room_identity(
    room: PixelRoom,
    items: list[OcrItem],
    fallback_idx: int,
) -> tuple[str, str]:
    name_items = [it for it in items if it.parsed_kind == "room_name" and it.room_type]
    if name_items:
        best = max(name_items, key=_room_label_rank)
        return best.text, best.room_type or "other"
    return f"空间 {fallback_idx}", "other"


def _is_window_callout_item(item: OcrItem) -> bool:
    return bool(WINDOW_CALLOUT_TEXT_RE.match(item.text.strip()))


def _estimate_scale_from_window_callouts(
    ocr_items: list[OcrItem],
    openings: list[PixelOpening],
    bounds: tuple[float, float, float, float],
) -> tuple[list[float], list[str]]:
    """
    Match explicit CAD window width callouts (e.g., 'CK: 1560', 'CK2060', 'CK3550') to the
    nearest extracted window opening and derive direct linear mm_per_pixel estimates.
    """
    windows = [op for op in openings if op.category == "window" and op.width_px >= 12.0]
    if not windows:
        return [], []

    min_x, _min_y, max_x, _max_y = bounds
    span_w_px = max(80.0, max_x - min_x)
    max_match_dist = max(120.0, span_w_px * 0.16)

    scales: list[float] = []
    refs: list[str] = []
    for it in ocr_items:
        if it.parsed_kind != "dimension_mm" or not it.numeric_value or it.confidence < 0.65:
            continue
        if not _is_window_callout_item(it):
            continue
        val_mm = float(it.numeric_value)
        if not (450.0 <= val_mm <= 6500.0):
            continue
        best_win: PixelOpening | None = None
        best_dist = max_match_dist
        for win in windows:
            d = float(np.hypot(it.center_px[0] - win.center_px[0], it.center_px[1] - win.center_px[1]))
            if d < best_dist:
                best_dist = d
                best_win = win
        if best_win is None:
            continue
        cand = val_mm / best_win.width_px
        implied_w = cand * span_w_px
        if 2.0 <= cand <= 45.0 and 3500.0 <= implied_w <= 35000.0:
            scales.append(cand)
            refs.append(f"CK{int(round(val_mm))}")

    return scales, refs


def _estimate_scale_from_outer_dim_chains(
    ocr_items: list[OcrItem],
    bounds: tuple[float, float, float, float],
    walls: list[object] | None = None,
) -> tuple[list[float], list[str]]:
    """
    Calibrate mm_per_pixel from CAD exterior dimension chains (top/bottom horizontal rows
    and left/right vertical columns) and overall dimension labels.
    Uses facade-specific wall spans (top/bottom/left/right) when a side facade covers >=75%
    of the overall bounding box, so protruding mid-building bump-outs don't shrink mm_per_pixel.
    """
    min_x, min_y, max_x, max_y = bounds
    span_w_px = max(80.0, max_x - min_x)
    span_h_px = max(80.0, max_y - min_y)

    # Compute facade-specific spans for top/bottom/left/right edges
    top_span_px = span_w_px
    bot_span_px = span_w_px
    left_span_px = span_h_px
    right_span_px = span_h_px
    if walls:
        top_xs = [
            x
            for w in walls
            if getattr(w, "structural_role", "") != "column"
            and min(w.start_px[1], w.end_px[1]) <= min_y + 0.25 * span_h_px  # type: ignore[attr-defined]
            for x in (w.start_px[0], w.end_px[0])  # type: ignore[attr-defined]
        ]
        if top_xs and (max(top_xs) - min(top_xs)) >= 0.75 * span_w_px:
            top_span_px = max(top_xs) - min(top_xs)

        bot_xs = [
            x
            for w in walls
            if getattr(w, "structural_role", "") != "column"
            and max(w.start_px[1], w.end_px[1]) >= max_y - 0.25 * span_h_px  # type: ignore[attr-defined]
            for x in (w.start_px[0], w.end_px[0])  # type: ignore[attr-defined]
        ]
        if bot_xs and (max(bot_xs) - min(bot_xs)) >= 0.75 * span_w_px:
            bot_span_px = max(bot_xs) - min(bot_xs)

        left_ys = [
            y
            for w in walls
            if getattr(w, "structural_role", "") != "column"
            and min(w.start_px[0], w.end_px[0]) <= min_x + 0.25 * span_w_px  # type: ignore[attr-defined]
            for y in (w.start_px[1], w.end_px[1])  # type: ignore[attr-defined]
        ]
        if left_ys and (max(left_ys) - min(left_ys)) >= 0.75 * span_h_px:
            left_span_px = max(left_ys) - min(left_ys)

        right_ys = [
            y
            for w in walls
            if getattr(w, "structural_role", "") != "column"
            and max(w.start_px[0], w.end_px[0]) >= max_x - 0.25 * span_w_px  # type: ignore[attr-defined]
            for y in (w.start_px[1], w.end_px[1])  # type: ignore[attr-defined]
        ]
        if right_ys and (max(right_ys) - min(right_ys)) >= 0.75 * span_h_px:
            right_span_px = max(right_ys) - min(right_ys)
    dim_items = [
        it for it in ocr_items
        if it.parsed_kind == "dimension_mm"
        and it.numeric_value
        and it.confidence >= 0.70
        and not _is_window_callout_item(it)
    ]
    if not dim_items:
        return [], []

    overall_scales: list[float] = []
    overall_refs: list[str] = []
    chain_scales: list[float] = []
    chain_refs: list[str] = []

    def _cluster_1d(items: list[OcrItem], axis: int, tol: float = 14.0) -> list[list[OcrItem]]:
        sorted_it = sorted(items, key=lambda x: x.center_px[axis])
        clusters: list[list[OcrItem]] = []
        for it in sorted_it:
            if not clusters or abs(it.center_px[axis] - clusters[-1][-1].center_px[axis]) > tol:
                clusters.append([it])
            else:
                clusters[-1].append(it)
        return clusters

    def _is_complete_chain(sorted_items: list[OcrItem], axis: int, lo: float, hi: float) -> bool:
        """Reject partial OCR chains with large internal gaps or missing ends."""
        span = max(80.0, hi - lo)
        coords = [it.center_px[axis] for it in sorted_items]
        if coords[-1] - coords[0] < span * 0.45:
            return False
        # Must cover near both ends of the building bbox (not just half the building)
        if (coords[0] - lo) > span * 0.30 or (hi - coords[-1]) > span * 0.30:
            return False
        # No huge missing interior gap where intermediate OCR numbers were dropped
        # (a valid 2-number chain has center gap ~0.50*span, so reject > 0.56*span)
        for k in range(len(coords) - 1):
            if (coords[k + 1] - coords[k]) > span * 0.56:
                return False
        return True

    # Horizontal dimension rows (above min_y or below max_y)
    horiz_cands = [
        it for it in dim_items
        if (it.center_px[1] < min_y - 4.0 or it.center_px[1] > max_y + 4.0)
        and (min_x - 45.0 <= it.center_px[0] <= max_x + 45.0)
    ]
    h_rows = _cluster_1d(horiz_cands, axis=1, tol=14.0)
    # First pass: collect multi-number horizontal chains per side (top vs bottom) using facade span
    h_chain_totals: dict[str, list[float]] = {"top": [], "bottom": []}
    h_singles: list[tuple[str, float, float]] = []
    for row in h_rows:
        row_sorted = sorted(row, key=lambda it: it.center_px[0])
        side = "top" if row_sorted[0].center_px[1] < min_y else "bottom"
        facade_span = top_span_px if side == "top" else bot_span_px
        if len(row_sorted) == 1:
            val = float(row_sorted[0].numeric_value or 0.0)
            cx = row_sorted[0].center_px[0]
            if 5000.0 <= val <= 35000.0 and abs(cx - (min_x + max_x) / 2.0) <= span_w_px * 0.35:
                h_singles.append((side, val, facade_span))
        elif len(row_sorted) >= 2:
            in_span = [
                it for it in row_sorted
                if (min_x - 10.0 <= it.center_px[0] <= max_x + 10.0)
            ]
            if len(in_span) >= 2 and _is_complete_chain(in_span, axis=0, lo=min_x, hi=max_x):
                total_mm = sum(float(it.numeric_value or 0.0) for it in in_span)
                if 4500.0 <= total_mm <= 35000.0:
                    cand = total_mm / facade_span
                    if 2.0 <= cand <= 45.0:
                        chain_scales.append(cand)
                        chain_refs.append(f"横向链{int(round(total_mm))}mm")
                        h_chain_totals[side].append(total_mm)

    for side, val, facade_span in h_singles:
        # If a single overall dimension matches a multi-number chain on the same side (within 3%),
        # it measures that same facade span; otherwise treat it as overall building bbox width.
        matches_side_chain = any(
            abs(val - ct) / max(1.0, ct) <= 0.03 for ct in h_chain_totals[side]
        )
        eff_span = facade_span if matches_side_chain else span_w_px
        cand = val / eff_span
        if 2.0 <= cand <= 45.0:
            overall_scales.append(cand)
            overall_refs.append(f"总宽{int(round(val))}mm")

    # Vertical dimension columns (left of min_x or right of max_x)
    vert_cands = [
        it for it in dim_items
        if (it.center_px[0] < min_x - 4.0 or it.center_px[0] > max_x + 4.0)
        and (min_y - 45.0 <= it.center_px[1] <= max_y + 45.0)
    ]
    v_cols = _cluster_1d(vert_cands, axis=0, tol=14.0)
    v_chain_totals: dict[str, list[float]] = {"left": [], "right": []}
    v_singles: list[tuple[str, float, float]] = []
    for col in v_cols:
        col_sorted = sorted(col, key=lambda it: it.center_px[1])
        side = "left" if col_sorted[0].center_px[0] < min_x else "right"
        facade_span = left_span_px if side == "left" else right_span_px
        if len(col_sorted) == 1:
            val = float(col_sorted[0].numeric_value or 0.0)
            cy = col_sorted[0].center_px[1]
            if 5000.0 <= val <= 35000.0 and abs(cy - (min_y + max_y) / 2.0) <= span_h_px * 0.35:
                v_singles.append((side, val, facade_span))
        elif len(col_sorted) >= 2:
            in_span = [
                it for it in col_sorted
                if (min_y - 10.0 <= it.center_px[1] <= max_y + 10.0)
            ]
            if len(in_span) >= 2 and _is_complete_chain(in_span, axis=1, lo=min_y, hi=max_y):
                total_mm = sum(float(it.numeric_value or 0.0) for it in in_span)
                if 4500.0 <= total_mm <= 35000.0:
                    cand = total_mm / facade_span
                    if 2.0 <= cand <= 45.0:
                        chain_scales.append(cand)
                        chain_refs.append(f"纵向链{int(round(total_mm))}mm")
                        v_chain_totals[side].append(total_mm)

    for side, val, facade_span in v_singles:
        matches_side_chain = any(
            abs(val - ct) / max(1.0, ct) <= 0.03 for ct in v_chain_totals[side]
        )
        eff_span = facade_span if matches_side_chain else span_h_px
        cand = val / eff_span
        if 2.0 <= cand <= 45.0:
            overall_scales.append(cand)
            overall_refs.append(f"总深{int(round(val))}mm")

    # Single overall dimensions (总宽/总深) are immune to dropped segments in multi-number chains.
    # Use them to filter out incomplete/corrupted chains (>12% deviation).
    if overall_scales:
        ov_med = float(np.median(overall_scales))
        scales = list(overall_scales)
        refs = list(overall_refs)
        for cs, cr in zip(chain_scales, chain_refs, strict=False):
            if max(cs, ov_med) / max(1e-6, min(cs, ov_med)) <= 1.12:
                scales.append(cs)
                refs.append(cr)
        return scales, refs

    return chain_scales, chain_refs


def estimate_mm_per_pixel(
    raw: VectorizeRawResult,
    ocr_items: list[OcrItem],
    room_ocr_map: dict[str, list[OcrItem]],
    target_total_width_mm: float | None = None,
) -> tuple[CalibrationResult, dict[str, tuple[str, str]]]:
    """
    4-level automatic scale estimation:
      L1: OCR room area labels inside closed polygons (guarded against unsplit multi-room polygons)
      L2: CAD exterior dimension chains / overall dimensions or OCR room dimensions
      L3: Architectural priors (interior door width=850mm & load-bearing wall=220mm)
      L4: Explicit user target width override if passed
    """
    room_identities: dict[str, tuple[str, str]] = {}
    for idx, r in enumerate(raw.rooms, start=1):
        room_identities[r.id] = _infer_room_identity(r, room_ocr_map.get(r.id, []), idx)

    min_x, _min_y, max_x, _max_y = raw.plan_bounds_px
    span_w_px = max(80.0, max_x - min_x)

    if target_total_width_mm and target_total_width_mm >= 3000:
        mm_per_px = float(target_total_width_mm) / span_w_px
        return (
            CalibrationResult(
                mm_per_pixel=round(mm_per_px, 4),
                source="user_calibrated",
                confidence=1.0,
                reference_summary=f"已按指定外宽 {int(round(target_total_width_mm))} mm 定尺",
            ),
            room_identities,
        )

    # Pre-compute L1.5 linear OCR scales: CAD outer/axis dimension chains + explicit window callouts (CK...)
    outer_chain_scales, outer_chain_refs = _estimate_scale_from_outer_dim_chains(
        ocr_items, raw.plan_bounds_px, walls=raw.walls
    )
    window_callout_scales, window_callout_refs = _estimate_scale_from_window_callouts(
        ocr_items, raw.openings, raw.plan_bounds_px
    )
    outer_chain_med = float(np.median(outer_chain_scales)) if outer_chain_scales else None

    # Validate window callout consistency (if >=2 callouts agree within 18%, treat as strong linear ground truth)
    consistent_win_scales: list[float] = []
    consistent_win_refs: list[str] = []
    if len(window_callout_scales) >= 2:
        w_med = float(np.median(window_callout_scales))
        for ws, wr in zip(window_callout_scales, window_callout_refs, strict=False):
            if max(ws, w_med) / max(1e-6, min(ws, w_med)) <= 1.18:
                consistent_win_scales.append(ws)
                consistent_win_refs.append(wr)
    elif len(window_callout_scales) == 1:
        consistent_win_scales = list(window_callout_scales)
        consistent_win_refs = list(window_callout_refs)

    # L1.5: Prioritize explicit linear CAD dimensions (outer/axis chains or >=2 consistent CK window widths)
    # over Flood-Fill area calibration, because thick walls & solid bay windows systematically shrink A_px.
    linear_scales: list[float] = []
    linear_refs: list[str] = []
    if outer_chain_scales and outer_chain_med is not None:
        linear_scales.extend(outer_chain_scales)
        linear_refs.extend(outer_chain_refs)
        for ws, wr in zip(consistent_win_scales, consistent_win_refs, strict=False):
            if max(ws, outer_chain_med) / max(1e-6, min(ws, outer_chain_med)) <= 1.12:
                linear_scales.append(ws)
                linear_refs.append(wr)
    elif len(consistent_win_scales) >= 2:
        linear_scales.extend(consistent_win_scales)
        linear_refs.extend(consistent_win_refs)

    if linear_scales:
        # All entries in linear_scales are already consistency-filtered (within 12-18%),
        # so averaging them balances outer axis chains and explicit CK window widths smoothly.
        linear_est = float(np.mean(linear_scales)) if len(linear_scales) >= 3 else float(np.median(linear_scales))
        conf = min(0.95, 0.82 + 0.04 * min(3, len(linear_scales)))
        return (
            CalibrationResult(
                mm_per_pixel=round(linear_est, 4),
                source="ocr_dimension",
                confidence=round(conf, 2),
                reference_summary=f"已依据线性尺寸标注 {'、'.join(linear_refs[:3])} 自动定尺",
            ),
            room_identities,
        )

    # Compute average wall thickness in pixels to compensate Flood-Fill area shrinkage back to wall centerlines
    linear_wall_thicks = [
        w.thickness_px
        for w in raw.walls
        if w.structural_role != "column" and w.thickness_px >= 4.0
    ]
    avg_wall_thick_px = float(np.median(linear_wall_thicks)) if linear_wall_thicks else 0.0
    # Flood-Fill also dilates enclosure by a 5x5 kernel (+2px per side) before inverting
    centerline_expand_px = (0.5 * avg_wall_thick_px + 2.0) if avg_wall_thick_px > 0 else 0.0

    # Map bay windows by host wall_id so bedroom area matching can account for adjacent bay-window footprints
    bay_windows_by_wall: dict[str, list[PixelOpening]] = {}
    for op in raw.openings:
        if op.category == "window" and op.is_bay_window:
            bay_windows_by_wall.setdefault(op.wall_id, []).append(op)

    # L1: OCR area tags inside closed rooms (compensated to wall centerlines + adjacent bay footprint)
    l1_scales: list[float] = []
    l1_refs: list[str] = []
    single_win_ref_scale = consistent_win_scales[0] if len(consistent_win_scales) == 1 else None
    for r in raw.rooms:
        items = room_ocr_map.get(r.id, [])
        area_items = [it for it in items if it.parsed_kind == "area_sqm" and it.numeric_value]
        if len(area_items) != 1 or r.area_px <= 100.0:
            # Multiple area tags in one polygon means unsplit rooms -> do not corrupt scale!
            continue
        best_area = area_items[0]
        if centerline_expand_px > 0 and r.shapely_poly is not None:
            effective_area_px = float(r.shapely_poly.buffer(centerline_expand_px, join_style=2).area)
        else:
            effective_area_px = r.area_px
        rname, rtype = room_identities[r.id]
        if rtype == "bedroom":
            seen_bay_ids: set[str] = set()
            for wid in r.wall_ids:
                for bay in bay_windows_by_wall.get(wid, []):
                    if bay.id not in seen_bay_ids:
                        seen_bay_ids.add(bay.id)
                        # Include half of adjacent bay-window footprint (per GB/T 17986 / CAD area conventions)
                        effective_area_px += 0.5 * bay.width_px * bay.thickness_px
        scale = float(np.sqrt((float(best_area.numeric_value) * 1_000_000.0) / max(100.0, effective_area_px)))
        implied_w_mm = scale * span_w_px
        if not (2.0 <= scale <= 45.0 and 3500.0 <= implied_w_mm <= 35000.0):
            continue
        # Cross-check against single linear window callout if available (reject >25% mismatch)
        if single_win_ref_scale is not None:
            ratio = max(scale, single_win_ref_scale) / max(1e-6, min(scale, single_win_ref_scale))
            if ratio > 1.25:
                continue
        l1_scales.append(scale)
        l1_refs.append(f"{rname}({best_area.numeric_value}㎡)")

    if l1_scales:
        med = float(np.median(l1_scales))
        if single_win_ref_scale is not None:
            ratio = max(med, single_win_ref_scale) / max(1e-6, min(med, single_win_ref_scale))
            if ratio <= 1.15:
                med = 0.5 * med + 0.5 * single_win_ref_scale
        conf = min(0.95, 0.72 + 0.08 * min(3, len(l1_scales)))
        return (
            CalibrationResult(
                mm_per_pixel=round(med, 4),
                source="ocr_area",
                confidence=round(conf, 2),
                reference_summary=f"已依据 {'、'.join(l1_refs[:3])} 自动定尺",
            ),
            room_identities,
        )

    if single_win_ref_scale is not None:
        return (
            CalibrationResult(
                mm_per_pixel=round(single_win_ref_scale, 4),
                source="ocr_dimension",
                confidence=0.80,
                reference_summary=f"已依据窗宽标注 {consistent_win_refs[0]} 自动定尺",
            ),
            room_identities,
        )

    # L2b: OCR room_dims or standalone dimension_mm matched against room bounds or parallel wall lengths
    l2_scales: list[float] = []
    l2_refs: list[str] = []
    for r in raw.rooms:
        items = room_ocr_map.get(r.id, [])
        dim_items = [it for it in items if it.parsed_kind == "room_dims" and it.dims_m]
        if dim_items and r.shapely_poly:
            bx0, by0, bx1, by1 = r.shapely_poly.bounds
            px_pair = sorted([max(10.0, bx1 - bx0), max(10.0, by1 - by0)])
            m_pair = sorted([dim_items[0].dims_m[0] * 1000.0, dim_items[0].dims_m[1] * 1000.0])
            s0, s1 = m_pair[0] / px_pair[0], m_pair[1] / px_pair[1]
            if 2.0 <= s0 <= 45.0 and 2.0 <= s1 <= 45.0 and max(s0, s1) / min(s0, s1) <= 1.35:
                l2_scales.append((s0 + s1) / 2.0)
                l2_refs.append(f"{room_identities[r.id][0]}({dim_items[0].text})")

    # Precompute architectural door-width prior for physical sanity checks in L2b and L3
    door_widths = [o.width_px for o in raw.openings if o.category == "door" and o.width_px >= 12.0]
    door_prior_scale = (
        (DEFAULT_DOOR_PRIOR_MM / float(np.median(door_widths)))
        if len(door_widths) >= 2
        else None
    )

    if not l2_scales:
        dim_mm_items = [it for it in ocr_items if it.parsed_kind == "dimension_mm" and it.numeric_value]
        for item in dim_mm_items:
            val_mm = float(item.numeric_value or 0)
            cx, cy = item.center_px
            best_wall_len = None
            best_dist = 140.0
            for w in raw.walls:
                if w.structural_role == "column":
                    continue
                wlen = float(np.hypot(w.end_px[0] - w.start_px[0], w.end_px[1] - w.start_px[1]))
                if wlen < 30.0:
                    continue
                mx = (w.start_px[0] + w.end_px[0]) / 2.0
                my = (w.start_px[1] + w.end_px[1]) / 2.0
                d = float(np.hypot(cx - mx, cy - my))
                if d < best_dist:
                    best_dist = d
                    best_wall_len = wlen
            if best_wall_len:
                cand = val_mm / best_wall_len
                implied_w = cand * span_w_px
                if not (2.0 <= cand <= 45.0 and 3500.0 <= implied_w <= 35000.0):
                    continue
                # Guard against stray single-number wall mismatch implying physically impossible door widths
                if door_prior_scale is not None and 2.0 <= door_prior_scale <= 45.0:
                    ratio = max(cand, door_prior_scale) / max(1e-6, min(cand, door_prior_scale))
                    if ratio > 1.45:
                        continue
                l2_scales.append(cand)
                l2_refs.append(f"{int(round(val_mm))}mm")

    if l2_scales:
        med = float(np.median(l2_scales))
        return (
            CalibrationResult(
                mm_per_pixel=round(med, 4),
                source="ocr_dimension",
                confidence=0.76,
                reference_summary=f"已依据尺寸标注 {'、'.join(l2_refs[:3])} 自动定尺",
            ),
            room_identities,
        )

    # L3: Architectural priors (door width=850mm + load-bearing thickness=220mm)
    lb_thicks = [
        w.thickness_px
        for w in raw.walls
        if w.is_load_bearing and w.structural_role != "column" and w.thickness_px >= 4.0
    ]

    door_scale = (DEFAULT_DOOR_PRIOR_MM / float(np.median(door_widths))) if door_widths else None
    wall_scale = (DEFAULT_LOAD_WALL_PRIOR_MM / float(np.median(lb_thicks))) if lb_thicks else None

    if door_scale and wall_scale and 2.0 <= door_scale <= 45.0 and 2.0 <= wall_scale <= 45.0:
        # On thin hand-drawn sketches or stylized thick walls, pixel stroke thickness diverges
        # sharply from true architectural scale (>1.5x); trust door opening span in that case.
        if max(door_scale, wall_scale) / max(1e-6, min(door_scale, wall_scale)) > 1.5:
            scale = door_scale
            summary = "未检出文字标注，已按标准室内门洞宽(850mm)先验估算"
            conf = 0.52
        else:
            scale = 0.7 * door_scale + 0.3 * wall_scale
            summary = "未检出面积/尺寸标注，已按标准门洞(850mm)与承重墙厚(220mm)先验估算"
            conf = 0.55
    elif door_scale and 2.0 <= door_scale <= 45.0:
        scale = door_scale
        summary = "未检出文字标注，已按标准室内门洞宽(850mm)先验估算"
        conf = 0.50
    elif wall_scale and 2.0 <= wall_scale <= 45.0:
        scale = wall_scale
        summary = "未检出文字标注，已按承重墙厚(220mm)先验估算"
        conf = 0.42
    else:
        scale = DEFAULT_PLAN_SPAN_MM / span_w_px
        summary = "未检出文字与门洞特征，已按标准住宅外宽(11.5m)兜底估算"
        conf = 0.32

    return (
        CalibrationResult(
            mm_per_pixel=round(float(scale), 4),
            source="arch_prior",
            confidence=conf,
            reference_summary=summary,
        ),
        room_identities,
    )


def _find_flanking_rooms_for_opening(
    op: PixelOpening,
    host_wall: VectorWall,
    raw_rooms: list[PixelRoom],
    room_by_id: dict[str, VectorRoom],
    raw_wall_by_id: dict[str, object],
) -> tuple[VectorRoom | None, VectorRoom | None]:
    """
    Probe perpendicular to the host wall on both sides of the opening center in pixel space
    to identify the exact room on the 'in' side (SVG +normal: (-uy, +ux)) and 'out' side (+uy, -ux).
    """
    pw = raw_wall_by_id.get(op.wall_id)
    if pw is None or not raw_rooms:
        return None, None
    sx, sy = pw.start_px  # type: ignore[attr-defined]
    ex, ey = pw.end_px  # type: ignore[attr-defined]
    vx, vy = ex - sx, ey - sy
    wlen = float(np.hypot(vx, vy))
    if wlen < 1e-3:
        return None, None
    ux, uy = vx / wlen, vy / wlen
    t_mid = (op.t_start + op.t_end) * 0.5
    mx = sx + vx * t_mid
    my = sy + vy * t_mid
    thick = float(getattr(pw, "thickness_px", 16.0))
    # Try multiple probe distances to safely clear wall thickness & Flood-Fill seal
    probe_dists = (max(14.0, thick * 0.9 + 6.0), max(24.0, thick * 1.5 + 12.0))

    def _probe_side(nx: float, ny: float) -> VectorRoom | None:
        for dist in probe_dists:
            pt = Point(mx + nx * dist, my + ny * dist)
            for pr in raw_rooms:
                if pr.shapely_poly.contains(pt):
                    return room_by_id.get(pr.id)
        return None

    # In SVG coordinates (y-down), rotate(angle) maps local (0, +1) -> (-uy, +ux) => 'in' side
    room_in = _probe_side(-uy, ux)
    room_out = _probe_side(uy, -ux)
    return room_in, room_out


def _infer_opening_bim_semantics(
    op: PixelOpening,
    width_mm: float,
    adjacent_rooms: list[VectorRoom],
    wall_by_id: dict[str, VectorWall],
    flanking_rooms: tuple[VectorRoom | None, VectorRoom | None] = (None, None),
) -> tuple[OpeningSubtype, float, float, SwingDir | None]:
    """Heuristic BIM enrichment for opening subtype, sill height, opening height, and swing."""
    room_in, room_out = flanking_rooms
    direct_rooms = [r for r in (room_in, room_out) if r is not None]
    eff_rooms = direct_rooms if direct_rooms else adjacent_rooms
    room_types = {r.room_type for r in eff_rooms}

    if op.category == "window":
        if op.is_bay_window:
            return "bay_window", 500.0, 1600.0, None
        if "balcony" in room_types and width_mm >= 2000.0:
            return "french_window", 100.0, 2100.0, None
        return "regular_window", 900.0, 1500.0, None

    # Door classification
    if len(eff_rooms) <= 1:
        # Exterior perimeter wall door -> entry door
        return "entry_door", 0.0, 2100.0, "right_in"

    # Kitchen doors >= 1200mm, balcony doors, or wide doors >= 1450mm -> sliding door
    if "balcony" in room_types or ("kitchen" in room_types and width_mm >= 1200.0) or width_mm >= 1450.0:
        return "sliding_door", 0.0, 2100.0, None

    # Swing door: open inward into kitchen / bathroom / bedroom / study / storage rather than
    # outward into living / dining / corridor / entry spaces.
    w = wall_by_id.get(op.wall_id)
    hinge_left = op.t_start <= (1.0 - op.t_end)
    swing_in = True

    def _swing_target_rank(r: VectorRoom) -> tuple[int, float]:
        return (DOOR_SWING_TARGET_PRIORITY.get(r.room_type, 10), -r.area_sqm)

    if room_in is not None and room_out is not None and room_in.id != room_out.id:
        swing_in = _swing_target_rank(room_in) >= _swing_target_rank(room_out)
    elif len(eff_rooms) >= 2 and w is not None:
        target_room = max(eff_rooms, key=_swing_target_rank)
        cx = sum(p[0] for p in target_room.polygon_mm) / len(target_room.polygon_mm)
        cy = sum(p[1] for p in target_room.polygon_mm) / len(target_room.polygon_mm)
        vx = w.end_mm[0] - w.start_mm[0]
        vy = w.end_mm[1] - w.start_mm[1]
        cross = vx * (cy - w.start_mm[1]) - vy * (cx - w.start_mm[0])
        swing_in = cross >= 0

    if swing_in:
        swing_dir: SwingDir = "left_in" if hinge_left else "right_in"
    else:
        swing_dir = "left_out" if hinge_left else "right_out"
    return "swing_door", 0.0, 2100.0, swing_dir


def assemble_bim_topology(
    raw: VectorizeRawResult,
    ocr_items: list[OcrItem],
    target_total_width_mm: float | None = None,
) -> tuple[
    CalibrationResult,
    tuple[float, float],
    list[VectorWall],
    list[VectorOpening],
    list[VectorMepNode],
    list[VectorRoom],
]:
    """Convert pixel geometry into millimeter BIM topology with 4-level calibration & ghost MEP."""
    room_ocr_map = _match_ocr_to_rooms(raw.rooms, ocr_items)
    calibration, room_identities = estimate_mm_per_pixel(
        raw, ocr_items, room_ocr_map, target_total_width_mm=target_total_width_mm
    )
    mm_per_px = calibration.mm_per_pixel

    min_x, min_y, _max_x, _max_y = raw.plan_bounds_px
    offset_x_mm = round(-min_x * mm_per_px, 2)
    offset_y_mm = round(-min_y * mm_per_px, 2)

    def to_mm(pt: tuple[float, float]) -> tuple[float, float]:
        x_mm = round(((pt[0] - min_x) * mm_per_px) / 5.0) * 5.0
        y_mm = round(((pt[1] - min_y) * mm_per_px) / 5.0) * 5.0
        return (float(x_mm), float(y_mm))

    walls: list[VectorWall] = []
    wall_by_id: dict[str, VectorWall] = {}
    for pw in raw.walls:
        thick_mm = _snap_wall_thickness_mm(pw.thickness_px * mm_per_px, pw.is_load_bearing, pw.structural_role)
        vw = VectorWall(
            id=pw.id,
            start_mm=to_mm(pw.start_px),
            end_mm=to_mm(pw.end_px),
            thickness_mm=thick_mm,
            is_load_bearing=pw.is_load_bearing,
            structural_role=pw.structural_role,  # type: ignore[arg-type]
            confidence=pw.confidence,
        )
        walls.append(vw)
        wall_by_id[vw.id] = vw

    rooms: list[VectorRoom] = []
    rooms_by_wall: dict[str, list[VectorRoom]] = {w.id: [] for w in walls}
    for pr in raw.rooms:
        poly_mm = [to_mm(p) for p in pr.polygon_px]
        area_sqm = round((pr.area_px * mm_per_px * mm_per_px) / 1_000_000.0, 2)
        name, rtype = room_identities.get(pr.id, (f"空间 {pr.id}", "other"))
        vr = VectorRoom(
            id=pr.id,
            name=name,
            room_type=rtype,
            polygon_mm=poly_mm,
            area_sqm=area_sqm,
            wall_ids=list(pr.wall_ids),
        )
        rooms.append(vr)
        for wid in pr.wall_ids:
            if wid in rooms_by_wall:
                rooms_by_wall[wid].append(vr)

    openings: list[VectorOpening] = []
    room_by_id = {vr.id: vr for vr in rooms}
    raw_wall_by_id = {pw.id: pw for pw in raw.walls}
    for po in raw.openings:
        host = wall_by_id.get(po.wall_id)
        if not host:
            continue
        t_start = float(np.clip(min(po.t_start, po.t_end), 0.0, 1.0))
        t_end = float(np.clip(max(po.t_start, po.t_end), 0.0, 1.0))
        wlen_mm = float(np.hypot(host.end_mm[0] - host.start_mm[0], host.end_mm[1] - host.start_mm[1]))
        if wlen_mm < 150.0 or (t_end - t_start) <= 1e-3:
            # Skip degenerate zero-span projections on short/perpendicular stub walls
            continue
        raw_w_mm = round(((t_end - t_start) * wlen_mm) / 10.0) * 10.0
        min_w_mm = 300.0 if po.category == "window" else 500.0
        max_avail_mm = max(100.0, round(((1.0 - t_start) * wlen_mm) / 10.0) * 10.0)
        width_mm = min(max_avail_mm, max(min_w_mm, raw_w_mm))
        adj_rooms = rooms_by_wall.get(po.wall_id, [])
        flanking = _find_flanking_rooms_for_opening(po, host, raw.rooms, room_by_id, raw_wall_by_id)
        subtype, sill_mm, height_mm, swing_dir = _infer_opening_bim_semantics(
            po, width_mm, adj_rooms, wall_by_id, flanking_rooms=flanking
        )
        openings.append(
            VectorOpening(
                id=po.id,
                wall_id=po.wall_id,
                t_start=round(t_start, 4),
                t_end=round(t_end, 4),
                width_mm=float(width_mm),
                category=po.category,  # type: ignore[arg-type]
                subtype=subtype,
                sill_height_mm=sill_mm,
                opening_height_mm=height_mm,
                swing_dir=swing_dir,
            )
        )

    # Promote qualifying virtual doorway bridges (700mm ~ 1400mm) between a closed functional
    # room (厨房/卧室/卫生间/储物间/书房) and 客餐厅/过道 (or another functional room) into real
    # editable door openings attached to their host wall so users never see a broken blank gap.
    def _probe_bridge_flanking_rooms(
        p0_px: tuple[float, float],
        p1_px: tuple[float, float],
        wall_ux: float,
        wall_uy: float,
    ) -> tuple[VectorRoom | None, VectorRoom | None]:
        mx = (p0_px[0] + p1_px[0]) * 0.5
        my = (p0_px[1] + p1_px[1]) * 0.5
        probe_dists = (max(16.0, 180.0 / max(1.0, mm_per_px)), max(28.0, 360.0 / max(1.0, mm_per_px)))

        def _probe(nx: float, ny: float) -> VectorRoom | None:
            for dist in probe_dists:
                pt = Point(mx + nx * dist, my + ny * dist)
                for pr in raw.rooms:
                    if pr.shapely_poly.contains(pt):
                        return room_by_id.get(pr.id)
            return None

        return _probe(-wall_uy, wall_ux), _probe(wall_uy, -wall_ux)

    bridge_idx = 1
    for bridge in raw.virtual_bridges:
        gap_mm = bridge.gap_px * mm_per_px
        if not (700.0 <= gap_mm <= 1400.0):
            continue
        bdx = bridge.end_px[0] - bridge.start_px[0]
        bdy = bridge.end_px[1] - bridge.start_px[1]
        blen_px = float(np.hypot(bdx, bdy))
        if blen_px < 4.0:
            continue
        bux, buy = bdx / blen_px, bdy / blen_px
        r_a, r_b = _probe_bridge_flanking_rooms(bridge.start_px, bridge.end_px, bux, buy)
        if r_a is None or r_b is None or r_a.id == r_b.id:
            continue
        pair_types = {r_a.room_type, r_b.room_type}
        has_closed_func = bool(pair_types & CLOSED_FUNCTIONAL_ROOM_TYPES)
        other_is_valid = bool(pair_types & OPEN_CIRCULATION_ROOM_TYPES) or (
            r_a.room_type in CLOSED_FUNCTIONAL_ROOM_TYPES and r_b.room_type in CLOSED_FUNCTIONAL_ROOM_TYPES
        )
        if not (has_closed_func and other_is_valid):
            continue

        b_start_mm = to_mm(bridge.start_px)
        b_end_mm = to_mm(bridge.end_px)
        b_mid_mm = ((b_start_mm[0] + b_end_mm[0]) * 0.5, (b_start_mm[1] + b_end_mm[1]) * 0.5)

        # Skip if an existing opening already covers this doorway midpoint
        already_covered = False
        for ex_op in openings:
            hw = wall_by_id.get(ex_op.wall_id)
            if hw is None:
                continue
            tm = (ex_op.t_start + ex_op.t_end) * 0.5
            ex_mx = hw.start_mm[0] + (hw.end_mm[0] - hw.start_mm[0]) * tm
            ex_my = hw.start_mm[1] + (hw.end_mm[1] - hw.start_mm[1]) * tm
            if float(np.hypot(ex_mx - b_mid_mm[0], ex_my - b_mid_mm[1])) <= max(250.0, gap_mm * 0.55):
                already_covered = True
                break
        if already_covered:
            continue

        host_wall = wall_by_id.get(bridge.source_wall_id)
        attached_wall: VectorWall | None = None
        t0_bridge, t1_bridge = 0.0, 1.0

        if host_wall is not None:
            hwx = host_wall.end_mm[0] - host_wall.start_mm[0]
            hwy = host_wall.end_mm[1] - host_wall.start_mm[1]
            hw_len = float(np.hypot(hwx, hwy))
            if hw_len >= 10.0:
                hux, huy = hwx / hw_len, hwy / hw_len
                if abs(hux * bux + huy * buy) >= 0.95:
                    d_to_start = float(np.hypot(b_start_mm[0] - host_wall.start_mm[0], b_start_mm[1] - host_wall.start_mm[1]))
                    d_to_end = float(np.hypot(b_start_mm[0] - host_wall.end_mm[0], b_start_mm[1] - host_wall.end_mm[1]))
                    end_tol = max(80.0, host_wall.thickness_mm)
                    if min(d_to_start, d_to_end) <= end_tol:
                        old_start = host_wall.start_mm
                        old_end = host_wall.end_mm
                        # Project b_end_mm onto host_wall's exact line so orthogonality is preserved
                        s_end = (b_end_mm[0] - old_start[0]) * hux + (b_end_mm[1] - old_start[1]) * huy
                        proj_end_mm = (
                            round((old_start[0] + hux * s_end) / 5.0) * 5.0,
                            round((old_start[1] + huy * s_end) / 5.0) * 5.0,
                        )
                        if d_to_start <= d_to_end:
                            host_wall.start_mm = proj_end_mm
                        else:
                            host_wall.end_mm = proj_end_mm
                        new_vx = host_wall.end_mm[0] - host_wall.start_mm[0]
                        new_vy = host_wall.end_mm[1] - host_wall.start_mm[1]
                        new_len = float(np.hypot(new_vx, new_vy))
                        if new_len > hw_len + 10.0:
                            nux, nuy = new_vx / new_len, new_vy / new_len
                            # Remap existing openings on host_wall
                            for prev_op in openings:
                                if prev_op.wall_id != host_wall.id:
                                    continue
                                pp0 = (old_start[0] + hwx * prev_op.t_start, old_start[1] + hwy * prev_op.t_start)
                                pp1 = (old_start[0] + hwx * prev_op.t_end, old_start[1] + hwy * prev_op.t_end)
                                nt0 = ((pp0[0] - host_wall.start_mm[0]) * nux + (pp0[1] - host_wall.start_mm[1]) * nuy) / new_len
                                nt1 = ((pp1[0] - host_wall.start_mm[0]) * nux + (pp1[1] - host_wall.start_mm[1]) * nuy) / new_len
                                prev_op.t_start = round(float(np.clip(min(nt0, nt1), 0.0, 1.0)), 4)
                                prev_op.t_end = round(float(np.clip(max(nt0, nt1), 0.0, 1.0)), 4)
                            # Compute bridge opening span along extended host_wall
                            tb0 = ((b_start_mm[0] - host_wall.start_mm[0]) * nux + (b_start_mm[1] - host_wall.start_mm[1]) * nuy) / new_len
                            tb1 = ((proj_end_mm[0] - host_wall.start_mm[0]) * nux + (proj_end_mm[1] - host_wall.start_mm[1]) * nuy) / new_len
                            lo_t, hi_t = min(tb0, tb1), max(tb0, tb1)
                            # Inset from perpendicular target wall half-thickness so door jamb sits flush
                            tgt_w = wall_by_id.get(bridge.target_wall_id) if bridge.target_wall_id else None
                            inset_t = ((tgt_w.thickness_mm * 0.5) / new_len) if tgt_w is not None else 0.0
                            if d_to_start <= d_to_end:
                                lo_t = min(hi_t - 0.05, lo_t + inset_t)
                            else:
                                hi_t = max(lo_t + 0.05, hi_t - inset_t)
                            t0_bridge = round(float(np.clip(lo_t, 0.0, 1.0)), 4)
                            t1_bridge = round(float(np.clip(hi_t, 0.0, 1.0)), 4)
                            attached_wall = host_wall

        if attached_wall is None:
            new_wid = f"W_BRIDGE_{bridge_idx}"
            attached_wall = VectorWall(
                id=new_wid,
                start_mm=b_start_mm,
                end_mm=b_end_mm,
                thickness_mm=120.0,
                is_load_bearing=False,
                structural_role="partition_wall",
                confidence=0.78,
            )
            walls.append(attached_wall)
            wall_by_id[new_wid] = attached_wall
            rooms_by_wall[new_wid] = [r_a, r_b]
            t0_bridge, t1_bridge = 0.0, 1.0

        aw_vx = attached_wall.end_mm[0] - attached_wall.start_mm[0]
        aw_vy = attached_wall.end_mm[1] - attached_wall.start_mm[1]
        aw_len = float(np.hypot(aw_vx, aw_vy))
        if aw_len < 10.0 or t1_bridge <= t0_bridge + 0.02:
            continue
        aw_ux, aw_uy = aw_vx / aw_len, aw_vy / aw_len
        flanking_aligned = _probe_bridge_flanking_rooms(bridge.start_px, bridge.end_px, aw_ux, aw_uy)
        width_mm = max(700.0, round(((t1_bridge - t0_bridge) * aw_len) / 10.0) * 10.0)
        synth_po = PixelOpening(
            id=f"D_BRIDGE_{bridge_idx}",
            wall_id=attached_wall.id,
            t_start=t0_bridge,
            t_end=t1_bridge,
            width_px=round(bridge.gap_px, 2),
            thickness_px=round(attached_wall.thickness_mm / max(1.0, mm_per_px), 2),
            category="door",
            is_bay_window=False,
            center_px=(
                round((bridge.start_px[0] + bridge.end_px[0]) * 0.5, 2),
                round((bridge.start_px[1] + bridge.end_px[1]) * 0.5, 2),
            ),
        )
        subtype, sill_mm, height_mm, swing_dir = _infer_opening_bim_semantics(
            synth_po, width_mm, [r_a, r_b], wall_by_id, flanking_rooms=flanking_aligned
        )
        openings.append(
            VectorOpening(
                id=synth_po.id,
                wall_id=attached_wall.id,
                t_start=t0_bridge,
                t_end=t1_bridge,
                width_mm=float(width_mm),
                category="door",
                subtype=subtype,
                sill_height_mm=sill_mm,
                opening_height_mm=height_mm,
                swing_dir=swing_dir,
            )
        )
        bridge_idx += 1

    # Convert yellow MEP items with strict residential BIM spatial whitelist, flue rectangularity
    # guard, and corner deduplication (>= 400mm), then generate smart ghost MEP suggestions.
    mep_nodes: list[VectorMepNode] = []
    rooms_with_flue: set[str] = set()
    rooms_with_riser: set[str] = set()
    has_wet_rooms = any(vr.room_type in WET_SERVICE_ROOM_TYPES for vr in rooms)
    touch_tol_px = max(30.0, 450.0 / max(1.0, mm_per_px))

    def _assign_mep_room(center_px: tuple[float, float]) -> VectorRoom | None:
        pt = Point(center_px[0], center_px[1])
        for pr in raw.rooms:
            if pr.shapely_poly.contains(pt):
                return room_by_id.get(pr.id)
        # Boxed flues in wet corners often sit just across a thin partition wall from the room
        best_wet: tuple[float, VectorRoom] | None = None
        best_any: tuple[float, VectorRoom] | None = None
        for pr in raw.rooms:
            vr = room_by_id.get(pr.id)
            if vr is None:
                continue
            d = float(pr.shapely_poly.distance(pt))
            if d <= touch_tol_px:
                if best_any is None or d < best_any[0]:
                    best_any = (d, vr)
                if vr.room_type in WET_SERVICE_ROOM_TYPES:
                    if best_wet is None or d < best_wet[0]:
                        best_wet = (d, vr)
        if best_wet is not None:
            return best_wet[1]
        return best_any[1] if best_any is not None else None

    # Sort descending by area so largest/cleanest flues win during >=400mm corner deduplication
    sorted_mep = sorted(raw.mep_items, key=lambda item: item.area_px, reverse=True)
    accepted_flue_centers_mm: list[tuple[float, float]] = []

    for pm in sorted_mep:
        assigned_room = _assign_mep_room(pm.center_px)
        if assigned_room is None:
            continue
        # Strict residential BIM spatial rule: discard yellow blobs inside dry living spaces
        if assigned_room.room_type in DRY_LIVING_ROOM_TYPES:
            continue
        # When wet/service rooms are labeled in the plan, ONLY allow flues/risers in wet/service rooms
        if has_wet_rooms and assigned_room.room_type not in WET_SERVICE_ROOM_TYPES:
            continue

        equiv_side_mm = float(np.sqrt(pm.area_px) * mm_per_px)
        box_w_mm = (pm.bbox_w_px * mm_per_px) if pm.bbox_w_px > 0 else equiv_side_mm
        box_h_mm = (pm.bbox_h_px * mm_per_px) if pm.bbox_h_px > 0 else equiv_side_mm
        max_side_mm = max(box_w_mm, box_h_mm)
        min_side_mm = min(box_w_mm, box_h_mm)
        aspect = max_side_mm / max(1.0, min_side_mm)
        area_mm2 = pm.area_px * mm_per_px * mm_per_px
        fill_ratio = (
            pm.area_px / max(1.0, pm.bbox_w_px * pm.bbox_h_px)
            if pm.bbox_w_px > 0 and pm.bbox_h_px > 0
            else 1.0
        )

        # Require minimum rectangularity & area for flue; reject irregular large hallucinations
        is_flue = (
            max_side_mm >= 250.0
            and min_side_mm >= 200.0
            and aspect <= 2.2
            and area_mm2 >= 50_000.0
            and fill_ratio >= 0.75
            and pm.circularity >= 0.58
        )
        if not is_flue and max_side_mm >= 220.0 and (fill_ratio < 0.72 or pm.circularity < 0.55):
            continue

        mep_type = "flue" if is_flue else "sewage_stack"
        center_mm = to_mm(pm.center_px)

        # Avoid spawning multiple duplicate flues in the same room corner (< 400mm apart)
        if mep_type == "flue":
            if any(
                float(np.hypot(center_mm[0] - fc[0], center_mm[1] - fc[1])) < 400.0
                for fc in accepted_flue_centers_mm
            ):
                continue
            accepted_flue_centers_mm.append(center_mm)
            rooms_with_flue.add(assigned_room.id)
        else:
            rooms_with_riser.add(assigned_room.id)

        poly_mm = [to_mm(p) for p in pm.polygon_px]
        radius_mm = max(90.0, round((max(equiv_side_mm, min_side_mm) * 0.5) / 10.0) * 10.0)
        mep_nodes.append(
            VectorMepNode(
                id=pm.id,
                type=mep_type,  # type: ignore[arg-type]
                center_mm=center_mm,
                radius_mm=float(radius_mm),
                polygon_mm=poly_mm,
                room_id=assigned_room.id,
                is_suggested_ghost=False,
            )
        )

    # Precompute opening segments in mm for smart ghost MEP placement (away from windows & doors)
    win_segs_mm: list[tuple[tuple[float, float], tuple[float, float]]] = []
    door_segs_mm: list[tuple[tuple[float, float], tuple[float, float]]] = []
    for op in openings:
        hw = wall_by_id.get(op.wall_id)
        if hw is None:
            continue
        op_p0 = (
            hw.start_mm[0] + (hw.end_mm[0] - hw.start_mm[0]) * op.t_start,
            hw.start_mm[1] + (hw.end_mm[1] - hw.start_mm[1]) * op.t_start,
        )
        op_p1 = (
            hw.start_mm[0] + (hw.end_mm[0] - hw.start_mm[0]) * op.t_end,
            hw.start_mm[1] + (hw.end_mm[1] - hw.start_mm[1]) * op.t_end,
        )
        if op.category == "window":
            win_segs_mm.append((op_p0, op_p1))
        else:
            door_segs_mm.append((op_p0, op_p1))

    def _pt_to_seg_mm(
        pt: tuple[float, float], a: tuple[float, float], b: tuple[float, float]
    ) -> float:
        vx, vy = b[0] - a[0], b[1] - a[1]
        l2 = vx * vx + vy * vy
        if l2 < 1e-6:
            return float(np.hypot(pt[0] - a[0], pt[1] - a[1]))
        t = max(0.0, min(1.0, ((pt[0] - a[0]) * vx + (pt[1] - a[1]) * vy) / l2))
        return float(np.hypot(pt[0] - (a[0] + t * vx), pt[1] - (a[1] + t * vy)))

    plan_min_mm = to_mm((raw.plan_bounds_px[0], raw.plan_bounds_px[1]))
    plan_max_mm = to_mm((raw.plan_bounds_px[2], raw.plan_bounds_px[3]))
    wet_room_polys = [
        (vr.id, pr.shapely_poly)
        for pr, vr in zip(raw.rooms, rooms, strict=False)
        if vr.room_type in WET_SERVICE_ROOM_TYPES
    ]

    ghost_idx = len(mep_nodes) + 1
    for pr, vr in zip(raw.rooms, rooms, strict=False):
        if vr.room_type == "kitchen":
            if vr.id in rooms_with_flue:
                continue
        elif vr.room_type == "bathroom":
            if vr.id in rooms_with_riser:
                continue
        else:
            continue

        # Generate candidate interior corner points inset by ~280mm inside the room polygon
        bx0, by0, bx1, by1 = pr.shapely_poly.bounds
        inset_px = max(14.0, 280.0 / max(1.0, mm_per_px))
        rep = pr.shapely_poly.representative_point()
        rep_px = (float(rep.x), float(rep.y))

        raw_candidates: list[tuple[float, float]] = [
            (bx0 + inset_px, by0 + inset_px),
            (bx1 - inset_px, by0 + inset_px),
            (bx0 + inset_px, by1 - inset_px),
            (bx1 - inset_px, by1 - inset_px),
        ]
        # Also include polygon vertices nudged inward toward representative_point
        for vx, vy in pr.polygon_px:
            dx, dy = rep_px[0] - vx, rep_px[1] - vy
            d = float(np.hypot(dx, dy))
            if d > inset_px * 1.1:
                raw_candidates.append((vx + (dx / d) * inset_px, vy + (dy / d) * inset_px))

        valid_candidates = [c for c in raw_candidates if pr.shapely_poly.contains(Point(c[0], c[1]))]
        if not valid_candidates:
            valid_candidates = [rep_px]

        room_flues_mm = [m.center_mm for m in mep_nodes if m.type == "flue" and m.room_id == vr.id]
        wet_wall_tol_px = max(35.0, 550.0 / max(1.0, mm_per_px))

        best_cand = valid_candidates[0]
        best_score = -1e9
        for cand in valid_candidates:
            c_mm = to_mm(cand)
            min_win_d = (
                min(_pt_to_seg_mm(c_mm, s[0], s[1]) for s in win_segs_mm) if win_segs_mm else 2500.0
            )
            min_door_d = (
                min(_pt_to_seg_mm(c_mm, s[0], s[1]) for s in door_segs_mm) if door_segs_mm else 1500.0
            )
            score = min(min_win_d, 2500.0) * 1.8 + min(min_door_d, 1500.0) * 0.9
            if min_door_d < 650.0:
                score -= 1200.0
            if min_win_d < 650.0:
                score -= 1200.0

            # Prefer interior wet-wall corners shared with adjacent wet/service rooms
            c_pt = Point(cand[0], cand[1])
            near_other_wet = any(
                oid != vr.id and float(opoly.distance(c_pt)) <= wet_wall_tol_px
                for oid, opoly in wet_room_polys
            )
            if near_other_wet:
                score += 550.0

            # Prefer corners near an existing flue in this room (without overlapping the flue itself)
            if room_flues_mm:
                min_flue_d = min(float(np.hypot(c_mm[0] - fc[0], c_mm[1] - fc[1])) for fc in room_flues_mm)
                if min_flue_d < 280.0:
                    score -= 900.0
                elif min_flue_d <= 1300.0:
                    score += 400.0

            # Penalize corners sitting against the exterior perimeter of the building
            edge_dist = min(
                abs(c_mm[0] - plan_min_mm[0]),
                abs(plan_max_mm[0] - c_mm[0]),
                abs(c_mm[1] - plan_min_mm[1]),
                abs(plan_max_mm[1] - c_mm[1]),
            )
            if edge_dist < 380.0:
                score -= 300.0

            if score > best_score:
                best_score = score
                best_cand = cand

        center_mm = to_mm(best_cand)
        is_kitchen = vr.room_type == "kitchen"
        half = 180.0 if is_kitchen else 90.0
        cx, cy = center_mm
        poly_mm = [
            (cx - half, cy - half),
            (cx + half, cy - half),
            (cx + half, cy + half),
            (cx - half, cy + half),
        ]
        mep_nodes.append(
            VectorMepNode(
                id=f"MEP_GHOST_{ghost_idx}",
                type="flue" if is_kitchen else "sewage_stack",
                center_mm=center_mm,
                radius_mm=half,
                polygon_mm=poly_mm,
                room_id=vr.id,
                is_suggested_ghost=True,
            )
        )
        ghost_idx += 1

    return calibration, (offset_x_mm, offset_y_mm), walls, openings, mep_nodes, rooms
