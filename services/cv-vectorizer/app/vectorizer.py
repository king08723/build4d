from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field

import cv2
import numpy as np
from shapely.geometry import LineString, Polygon
from skimage.morphology import skeletonize

from .registration import SemanticColorMasks, segment_5color_masks


@dataclass
class PixelWall:
    id: str
    start_px: tuple[float, float]
    end_px: tuple[float, float]
    thickness_px: float
    is_load_bearing: bool
    structural_role: str  # 'load_bearing_wall' | 'partition_wall' | 'column' | 'balcony_railing'
    confidence: float


@dataclass
class PixelOpening:
    id: str
    wall_id: str
    t_start: float
    t_end: float
    width_px: float
    thickness_px: float
    category: str  # 'door' | 'window'
    is_bay_window: bool
    center_px: tuple[float, float]


@dataclass
class PixelMep:
    id: str
    center_px: tuple[float, float]
    polygon_px: list[tuple[float, float]]
    area_px: float
    circularity: float
    bbox_w_px: float = 0.0
    bbox_h_px: float = 0.0


@dataclass
class PixelRoom:
    id: str
    polygon_px: list[tuple[float, float]]
    shapely_poly: Polygon
    area_px: float
    wall_ids: list[str]


@dataclass
class VirtualDoorBridge:
    start_px: tuple[float, float]
    end_px: tuple[float, float]
    source_wall_id: str
    target_wall_id: str | None
    gap_px: float


@dataclass
class VectorizeRawResult:
    masks: SemanticColorMasks
    walls: list[PixelWall]
    openings: list[PixelOpening]
    mep_items: list[PixelMep]
    rooms: list[PixelRoom]
    plan_bounds_px: tuple[float, float, float, float]
    virtual_bridges: list[VirtualDoorBridge] = field(default_factory=list)


def _remove_small_components(mask: np.ndarray, min_area: int = 16) -> np.ndarray:
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    out = np.zeros_like(mask)
    for i in range(1, num_labels):
        if int(stats[i, cv2.CC_STAT_AREA]) >= min_area:
            out[labels == i] = 255
    return out


def _clean_masks(masks: SemanticColorMasks) -> SemanticColorMasks:
    k3 = np.ones((3, 3), np.uint8)
    black = _remove_small_components(cv2.morphologyEx(masks.black, cv2.MORPH_CLOSE, k3), 20)
    blue = _remove_small_components(cv2.morphologyEx(masks.blue, cv2.MORPH_CLOSE, k3), 20)
    red = _remove_small_components(cv2.morphologyEx(masks.red, cv2.MORPH_CLOSE, k3), 16)
    green = _remove_small_components(cv2.morphologyEx(masks.green, cv2.MORPH_CLOSE, k3), 16)
    yellow = _remove_small_components(cv2.morphologyEx(masks.yellow, cv2.MORPH_CLOSE, k3), 16)
    structure = black | blue | red | green | yellow
    return SemanticColorMasks(
        white=masks.white,
        black=black,
        blue=blue,
        red=red,
        green=green,
        yellow=yellow,
        structure=structure,
        noise_strict=masks.noise_strict,
    )


def _extract_isolated_columns(
    black_mask: np.ndarray,
    other_wall_mask: np.ndarray,
) -> tuple[np.ndarray, list[PixelWall]]:
    """
    Separate compact isolated black blobs (aspect ratio <= 1.6 and not connected to blue/red/green walls)
    as structural columns, leaving linear shear walls in black_wall_mask.
    """
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(black_mask, connectivity=8)
    wall_black = np.zeros_like(black_mask)
    columns: list[PixelWall] = []

    other_dilated = cv2.dilate(other_wall_mask, np.ones((5, 5), np.uint8), iterations=1)
    col_idx = 1

    for i in range(1, num_labels):
        x, y, bw, bh, area = [int(v) for v in stats[i]]
        comp_mask = labels == i
        touches_other = bool(np.any(other_dilated[comp_mask] > 0))
        long_side = max(bw, bh)
        short_side = max(1, min(bw, bh))
        aspect = long_side / float(short_side)
        fill_ratio = area / float(max(1, bw * bh))

        if not touches_other and aspect <= 1.65 and fill_ratio >= 0.55 and 40 <= area <= 4500:
            # Represent column as a short thick segment centered horizontally across its bbox
            cy = y + bh / 2.0
            columns.append(
                PixelWall(
                    id=f"COL_{col_idx}",
                    start_px=(float(x), cy),
                    end_px=(float(x + bw), cy),
                    thickness_px=float(max(4, bh)),
                    is_load_bearing=True,
                    structural_role="column",
                    confidence=0.92,
                )
            )
            col_idx += 1
        else:
            wall_black[comp_mask] = 255

    return wall_black, columns


def _skeleton_to_polylines(skel: np.ndarray) -> list[list[tuple[int, int]]]:
    """Trace 1px boolean skeleton image into pixel polylines split at junctions/endpoints."""
    h, w = skel.shape
    ys, xs = np.where(skel)
    if len(xs) == 0:
        return []

    fg_set = {(int(x), int(y)) for x, y in zip(xs, ys, strict=False)}
    nbrs_offsets = [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)]

    neighbors: dict[tuple[int, int], list[tuple[int, int]]] = {}
    nodes: set[tuple[int, int]] = set()
    for x, y in fg_set:
        nlist = []
        for dx, dy in nbrs_offsets:
            nb = (x + dx, y + dy)
            if nb in fg_set:
                nlist.append(nb)
        neighbors[(x, y)] = nlist
        if len(nlist) != 2:
            nodes.add((x, y))

    visited_edges: set[tuple[tuple[int, int], tuple[int, int]]] = set()
    polylines: list[list[tuple[int, int]]] = []

    def mark_edge(a: tuple[int, int], b: tuple[int, int]) -> None:
        visited_edges.add((a, b))
        visited_edges.add((b, a))

    # Trace starting from every junction/endpoint
    for start in sorted(nodes):
        for nxt in neighbors[start]:
            if (start, nxt) in visited_edges:
                continue
            path = [start, nxt]
            mark_edge(start, nxt)
            prev, cur = start, nxt
            while cur not in nodes:
                cand = [p for p in neighbors[cur] if p != prev]
                if not cand:
                    break
                step = cand[0]
                if (cur, step) in visited_edges:
                    break
                mark_edge(cur, step)
                path.append(step)
                prev, cur = cur, step
            if len(path) >= 2:
                polylines.append(path)

    # Trace any pure closed loops without junctions (all degree == 2)
    for pt in sorted(fg_set):
        for nxt in neighbors[pt]:
            if (pt, nxt) in visited_edges:
                continue
            path = [pt, nxt]
            mark_edge(pt, nxt)
            prev, cur = pt, nxt
            while True:
                cand = [p for p in neighbors[cur] if p != prev and (cur, p) not in visited_edges]
                if not cand:
                    break
                step = cand[0]
                mark_edge(cur, step)
                path.append(step)
                prev, cur = cur, step
                if cur == pt:
                    break
            if len(path) >= 4:
                polylines.append(path)

    return polylines


def _snap_angle_segment(
    p1: tuple[float, float], p2: tuple[float, float], angle_tol_deg: float = 6.0
) -> tuple[tuple[float, float], tuple[float, float]]:
    """Snap segment angle to nearest 0/45/90/135 deg axis if within tolerance, pivoting at midpoint."""
    dx = p2[0] - p1[0]
    dy = p2[1] - p1[1]
    length = float(np.hypot(dx, dy))
    if length < 1e-3:
        return p1, p2

    ang_deg = float(np.degrees(np.arctan2(dy, dx)))
    best_target = None
    best_diff = 999.0
    for axis in (-180.0, -135.0, -90.0, -45.0, 0.0, 45.0, 90.0, 135.0, 180.0):
        diff = abs(ang_deg - axis)
        if diff < best_diff:
            best_diff = diff
            best_target = axis

    if best_target is None or best_diff > angle_tol_deg:
        return p1, p2

    rad = float(np.radians(best_target))
    mx = (p1[0] + p2[0]) / 2.0
    my = (p1[1] + p2[1]) / 2.0
    hx = (length / 2.0) * float(np.cos(rad))
    hy = (length / 2.0) * float(np.sin(rad))
    # Force exact orthogonal equality when 0/90/-90/180
    if abs(best_target) in (0.0, 180.0):
        return (mx - length / 2.0, my), (mx + length / 2.0, my)
    if abs(best_target) == 90.0:
        return (mx, my - length / 2.0), (mx, my + length / 2.0)
    return (mx - hx, my - hy), (mx + hx, my + hy)


def _is_horizontal(w: PixelWall, tol: float = 1e-2) -> bool:
    return abs(w.end_px[1] - w.start_px[1]) <= tol and abs(w.end_px[0] - w.start_px[0]) > tol


def _is_vertical(w: PixelWall, tol: float = 1e-2) -> bool:
    return abs(w.end_px[0] - w.start_px[0]) <= tol and abs(w.end_px[1] - w.start_px[1]) > tol


def _extract_ortho_bars(
    axis_mask: np.ndarray,
    horizontal: bool,
    median_wall_thick: float,
    min_run_len_override: int | None = None,
    max_thick_override: float | None = None,
) -> list[tuple[float, float, float, float]]:
    """
    Decompose a morphologically opened horizontal (or vertical) mask into clean axis-aligned
    centerline bars (x0, y0, x1, y1) using column (or row) run-length tracking.
    Completely eliminates skeletonization corner explosion at 90-degree L/T-junctions.
    """
    mat = axis_mask if horizontal else axis_mask.T
    h, w = mat.shape
    max_thick = (
        max_thick_override
        if max_thick_override is not None
        else max(48.0, median_wall_thick * 3.8)
    )
    yc_tol = max(4.0, median_wall_thick * 0.55)
    min_run_len = (
        min_run_len_override
        if min_run_len_override is not None
        else max(10, int(round(median_wall_thick * 1.5)))
    )

    # Track active bars: dict[id -> list of (col_x, y_center, thickness)]
    active: list[dict[str, object]] = []
    finished: list[list[tuple[int, float, float]]] = []

    for x in range(w):
        col = mat[:, x]
        nz = np.flatnonzero(col)
        runs: list[tuple[float, float]] = []
        if nz.size > 0:
            splits = np.where(np.diff(nz) > 1)[0]
            starts = np.r_[nz[0], nz[splits + 1]]
            ends = np.r_[nz[splits], nz[-1]]
            for s, e in zip(starts, ends, strict=False):
                thick = float(e - s + 1)
                if 2.0 <= thick <= max_thick:
                    runs.append(((s + e) / 2.0, thick))

        matched_active: set[int] = set()
        used_runs: set[int] = set()

        # Greedily match runs to closest active bar by y-center
        pairs: list[tuple[float, int, int]] = []
        for ai, bar in enumerate(active):
            last_yc = float(bar["last_yc"])  # type: ignore[arg-type]
            for ri, (yc, _tk) in enumerate(runs):
                diff = abs(yc - last_yc)
                if diff <= yc_tol:
                    pairs.append((diff, ai, ri))
        pairs.sort(key=lambda t: t[0])

        for _diff, ai, ri in pairs:
            if ai in matched_active or ri in used_runs:
                continue
            matched_active.add(ai)
            used_runs.add(ri)
            yc, tk = runs[ri]
            pts = active[ai]["pts"]  # type: ignore[assignment]
            pts.append((x, yc, tk))  # type: ignore[union-attr]
            active[ai]["last_yc"] = yc
            active[ai]["missed"] = 0

        # Retire unmatched active bars after a 2px gap
        next_active: list[dict[str, object]] = []
        for ai, bar in enumerate(active):
            if ai in matched_active:
                next_active.append(bar)
            else:
                missed = int(bar["missed"]) + 1  # type: ignore[arg-type]
                if missed <= 2:
                    bar["missed"] = missed
                    next_active.append(bar)
                else:
                    pts = bar["pts"]  # type: ignore[assignment]
                    if len(pts) >= min_run_len:  # type: ignore[arg-type]
                        finished.append(pts)  # type: ignore[arg-type]

        # Start new bars for unmatched runs
        for ri, (yc, tk) in enumerate(runs):
            if ri not in used_runs:
                next_active.append({"last_yc": yc, "missed": 0, "pts": [(x, yc, tk)]})
        active = next_active

    for bar in active:
        pts = bar["pts"]  # type: ignore[assignment]
        if len(pts) >= min_run_len:  # type: ignore[arg-type]
            finished.append(pts)  # type: ignore[arg-type]

    bars: list[tuple[float, float, float, float]] = []
    for pts in finished:
        x0 = float(pts[0][0])
        x1 = float(pts[-1][0])
        if x1 - x0 < min_run_len:
            continue
        yc = float(np.median([p[1] for p in pts]))
        if horizontal:
            bars.append((x0, yc, x1, yc))
        else:
            bars.append((yc, x0, yc, x1))
    return bars


def _sample_wall_semantics_and_split(
    p1: tuple[float, float],
    p2: tuple[float, float],
    black_wall_mask: np.ndarray,
    blue_mask: np.ndarray,
    pure_wall_mask: np.ndarray,
    dist_map: np.ndarray,
    median_wall_thick: float,
    start_idx: int,
) -> list[PixelWall]:
    """
    Sample black vs blue wall pixels along segment (p1 -> p2).
    If a straight wall has a clean load-bearing <-> partition transition (each run >= 2.2 * thick),
    split it into collinear segments at the transition point so both structural roles are preserved.
    """
    h, w = black_wall_mask.shape
    dx = p2[0] - p1[0]
    dy = p2[1] - p1[1]
    seg_len = float(np.hypot(dx, dy))
    if seg_len < 4.0:
        return []

    n_samples = max(6, int(round(seg_len / 3.0)))
    ts = np.linspace(0.02, 0.98, n_samples)
    half_band = max(3, int(round(median_wall_thick * 0.45)))

    sample_classes: list[int] = []  # 1 = black, -1 = blue, 0 = opening/none
    sample_thicks: list[float] = []

    for t in ts:
        sx = int(round(p1[0] + dx * t))
        sy = int(round(p1[1] + dy * t))
        x0, x1 = max(0, sx - half_band), min(w, sx + half_band + 1)
        y0, y1 = max(0, sy - half_band), min(h, sy + half_band + 1)
        if x0 >= x1 or y0 >= y1:
            sample_classes.append(0)
            sample_thicks.append(median_wall_thick)
            continue
        b_cnt = int(np.count_nonzero(black_wall_mask[y0:y1, x0:x1]))
        u_cnt = int(np.count_nonzero(blue_mask[y0:y1, x0:x1]))
        if b_cnt == 0 and u_cnt == 0:
            sample_classes.append(0)
        elif b_cnt >= u_cnt:
            sample_classes.append(1)
        else:
            sample_classes.append(-1)

        if 0 <= sy < h and 0 <= sx < w and pure_wall_mask[sy, sx] > 0:
            sample_thicks.append(float(dist_map[sy, sx] * 2.0))
        else:
            sample_thicks.append(0.0)

    # Check if we have substantial runs of BOTH black and blue -> split cleanly
    min_run_samples = max(4, int(round((median_wall_thick * 2.2) / max(1.0, seg_len / n_samples))))

    # Propagate nearest non-zero class across openings for run detection
    filled = list(sample_classes)
    last_cls = 0
    for i in range(len(filled)):
        if filled[i] != 0:
            last_cls = filled[i]
        elif last_cls != 0:
            filled[i] = last_cls
    last_cls = 0
    for i in range(len(filled) - 1, -1, -1):
        if filled[i] != 0:
            last_cls = filled[i]
        elif last_cls != 0:
            filled[i] = last_cls

    # Build contiguous runs of filled classes
    runs: list[tuple[int, int, int]] = []  # (cls, start_i, end_i)
    if filled and any(c != 0 for c in filled):
        cur_c = filled[0]
        cur_s = 0
        for i in range(1, len(filled)):
            if filled[i] != cur_c:
                runs.append((cur_c, cur_s, i - 1))
                cur_c = filled[i]
                cur_s = i
        runs.append((cur_c, cur_s, len(filled) - 1))

    # Merge short noisy runs (< min_run_samples) into neighbors
    merged_runs: list[tuple[int, int, int]] = []
    for r in runs:
        if (r[2] - r[1] + 1) < min_run_samples and merged_runs:
            prev = merged_runs[-1]
            merged_runs[-1] = (prev[0], prev[1], r[2])
        else:
            if merged_runs and merged_runs[-1][0] == r[0]:
                prev = merged_runs[-1]
                merged_runs[-1] = (prev[0], prev[1], r[2])
            else:
                merged_runs.append(r)

    if len(merged_runs) <= 1:
        b_total = sum(1 for c in sample_classes if c == 1)
        u_total = sum(1 for c in sample_classes if c == -1)
        if b_total + u_total == 0:
            is_lb = False
            conf = 0.65
        else:
            lb_ratio = b_total / float(b_total + u_total)
            is_lb = lb_ratio >= 0.45
            conf = round(max(lb_ratio, 1.0 - lb_ratio), 3)
        valid_t = [tk for tk in sample_thicks if tk > 0.0]
        # On window/door-dominated walls (few pure_wall_mask samples), use median_wall_thick
        # so thin opening edge pixels don't falsely shrink wall thickness or trigger bay-window misdetection.
        if len(valid_t) >= max(3, int(len(sample_thicks) * 0.25)):
            seg_thick = float(np.median(valid_t))
        else:
            seg_thick = median_wall_thick
        seg_thick = float(np.clip(seg_thick, 4.0, 56.0))
        return [
            PixelWall(
                id=f"W{start_idx}",
                start_px=p1,
                end_px=p2,
                thickness_px=round(seg_thick, 2),
                is_load_bearing=is_lb,
                structural_role="load_bearing_wall" if is_lb else "partition_wall",
                confidence=conf,
            )
        ]

    # Build split walls along exact collinear line
    out: list[PixelWall] = []
    idx = start_idx
    for ri, (cls, i0, i1) in enumerate(merged_runs):
        t0 = 0.0 if ri == 0 else float(ts[i0])
        t1 = 1.0 if ri == len(merged_runs) - 1 else float(ts[min(len(ts) - 1, i1 + 1)])
        sp1 = (p1[0] + dx * t0, p1[1] + dy * t0)
        sp2 = (p1[0] + dx * t1, p1[1] + dy * t1)
        if float(np.hypot(sp2[0] - sp1[0], sp2[1] - sp1[1])) < max(8.0, median_wall_thick * 0.8):
            continue
        sub_cls = sample_classes[i0 : i1 + 1]
        b_c = sum(1 for c in sub_cls if c == 1)
        u_c = sum(1 for c in sub_cls if c == -1)
        is_lb = cls == 1 if (b_c + u_c) == 0 else (b_c >= u_c)
        conf = round(max(b_c, u_c) / float(max(1, b_c + u_c)), 3) if (b_c + u_c) > 0 else 0.7
        valid_t = [tk for tk in sample_thicks[i0 : i1 + 1] if tk > 0.0]
        if len(valid_t) >= max(3, int((i1 - i0 + 1) * 0.25)):
            seg_thick = float(np.median(valid_t))
        else:
            seg_thick = median_wall_thick
        seg_thick = float(np.clip(seg_thick, 4.0, 56.0))
        out.append(
            PixelWall(
                id=f"W{idx}",
                start_px=sp1,
                end_px=sp2,
                thickness_px=round(seg_thick, 2),
                is_load_bearing=is_lb,
                structural_role="load_bearing_wall" if is_lb else "partition_wall",
                confidence=conf,
            )
        )
        idx += 1
    return out


def _snap_orthogonal_junctions_and_merge(
    segments: list[PixelWall],
    snap_tol_px: float,
    median_wall_thick: float,
    opening_mask: np.ndarray | None = None,
    green_mask: np.ndarray | None = None,
) -> list[PixelWall]:
    """
    Snap orthogonal H/V wall junctions strictly along their axes (preserving exact 0/90 deg),
    merge collinear overlapping/touching segments, protect window/door-adjacent and bridging
    short return walls from stub pruning, and snap any oblique chamfer endpoints.
    """
    if not segments:
        return []

    h_walls = [w for w in segments if _is_horizontal(w)]
    v_walls = [w for w in segments if _is_vertical(w)]
    oblique_walls = [w for w in segments if not _is_horizontal(w) and not _is_vertical(w)]

    # Normalize direction: H left->right, V top->bottom
    for w in h_walls:
        if w.start_px[0] > w.end_px[0]:
            w.start_px, w.end_px = w.end_px, w.start_px
        y_mid = (w.start_px[1] + w.end_px[1]) / 2.0
        w.start_px = (w.start_px[0], y_mid)
        w.end_px = (w.end_px[0], y_mid)

    for w in v_walls:
        if w.start_px[1] > w.end_px[1]:
            w.start_px, w.end_px = w.end_px, w.start_px
        x_mid = (w.start_px[0] + w.end_px[0]) / 2.0
        w.start_px = (x_mid, w.start_px[1])
        w.end_px = (x_mid, w.end_px[1])

    # Step 1: Align nearly-collinear H-H and V-V axes when they overlap or are close
    axis_tol = max(5.0, median_wall_thick * 0.75)

    def _align_parallel_axes(walls: list[PixelWall], is_h: bool) -> None:
        n = len(walls)
        used = [False] * n
        for i in range(n):
            if used[i]:
                continue
            group = [i]
            used[i] = True
            queue = deque([i])
            while queue:
                cur = queue.popleft()
                c_axis = walls[cur].start_px[1] if is_h else walls[cur].start_px[0]
                c_min = walls[cur].start_px[0] if is_h else walls[cur].start_px[1]
                c_max = walls[cur].end_px[0] if is_h else walls[cur].end_px[1]
                for j in range(n):
                    if used[j]:
                        continue
                    o_axis = walls[j].start_px[1] if is_h else walls[j].start_px[0]
                    if abs(o_axis - c_axis) > axis_tol:
                        continue
                    o_min = walls[j].start_px[0] if is_h else walls[j].start_px[1]
                    o_max = walls[j].end_px[0] if is_h else walls[j].end_px[1]
                    gap = max(c_min - o_max, o_min - c_max, 0.0)
                    if gap <= snap_tol_px * 1.8:
                        used[j] = True
                        group.append(j)
                        queue.append(j)
            if len(group) > 1:
                total_len = 0.0
                weighted_axis = 0.0
                for idx in group:
                    w = walls[idx]
                    l = abs(w.end_px[0] - w.start_px[0]) if is_h else abs(w.end_px[1] - w.start_px[1])
                    ax = w.start_px[1] if is_h else w.start_px[0]
                    weighted_axis += ax * max(1.0, l)
                    total_len += max(1.0, l)
                mean_ax = weighted_axis / total_len
                for idx in group:
                    w = walls[idx]
                    if is_h:
                        w.start_px = (w.start_px[0], mean_ax)
                        w.end_px = (w.end_px[0], mean_ax)
                    else:
                        w.start_px = (mean_ax, w.start_px[1])
                        w.end_px = (mean_ax, w.end_px[1])

    _align_parallel_axes(h_walls, is_h=True)
    _align_parallel_axes(v_walls, is_h=False)

    def _snap_hv_endpoints(hs: list[PixelWall], vs: list[PixelWall]) -> None:
        # Use axis_tol for perpendicular range check so a wall doesn't falsely snap to a non-crossing offset wall.
        # Keep the interior-crossing tie-breaker small (<=4px) so raw morphological overshoots (~15-22px)
        # at exterior L/T corners still snap cleanly back to the perpendicular wall centerline.
        cross_tol = max(6.0, axis_tol)
        cross_tie_pen = min(4.0, snap_tol_px * 0.12)
        for hw in hs:
            yh = hw.start_px[1]
            x0, x1 = hw.start_px[0], hw.end_px[0]
            best_x0, best_d0 = x0, snap_tol_px
            best_x1, best_d1 = x1, snap_tol_px
            for vw in vs:
                xv = vw.start_px[0]
                vy0, vy1 = vw.start_px[1], vw.end_px[1]
                if vy0 - cross_tol <= yh <= vy1 + cross_tol:
                    d0 = abs(x0 - xv) + (cross_tie_pen if x0 < xv < x1 else 0.0)
                    if d0 <= best_d0:
                        best_d0, best_x0 = d0, xv
                    d1 = abs(x1 - xv) + (cross_tie_pen if x0 < xv < x1 else 0.0)
                    if d1 <= best_d1:
                        best_d1, best_x1 = d1, xv
            if best_x1 >= best_x0:
                hw.start_px = (best_x0, yh)
                hw.end_px = (best_x1, yh)

        for vw in vs:
            xv = vw.start_px[0]
            y0, y1 = vw.start_px[1], vw.end_px[1]
            best_y0, best_d0 = y0, snap_tol_px
            best_y1, best_d1 = y1, snap_tol_px
            for hw in hs:
                yh = hw.start_px[1]
                hx0, hx1 = hw.start_px[0], hw.end_px[0]
                if hx0 - cross_tol <= xv <= hx1 + cross_tol:
                    d0 = abs(y0 - yh) + (cross_tie_pen if y0 < yh < y1 else 0.0)
                    if d0 <= best_d0:
                        best_d0, best_y0 = d0, yh
                    d1 = abs(y1 - yh) + (cross_tie_pen if y0 < yh < y1 else 0.0)
                    if d1 <= best_d1:
                        best_d1, best_y1 = d1, yh
            if best_y1 >= best_y0:
                vw.start_px = (xv, best_y0)
                vw.end_px = (xv, best_y1)

    # Step 2: Snap H endpoints strictly in X to intersecting/nearby V wall centerlines,
    # and snap V endpoints strictly in Y to intersecting/nearby H wall centerlines.
    _snap_hv_endpoints(h_walls, v_walls)

    # Helper: check if a point touches/adjoins the opening (window or door) mask
    def _pt_touches_opening(pt: tuple[float, float]) -> bool:
        if opening_mask is None:
            return False
        mh, mw = opening_mask.shape[:2]
        rad = max(6, int(round(median_wall_thick * 0.95)))
        ix, iy = int(round(pt[0])), int(round(pt[1]))
        x0, x1 = max(0, ix - rad), min(mw, ix + rad + 1)
        y0, y1 = max(0, iy - rad), min(mh, iy + rad + 1)
        if x0 >= x1 or y0 >= y1:
            return False
        return bool(np.any(opening_mask[y0:y1, x0:x1] > 0))

    # Helper: protect short return walls that touch a window/door mask OR bridge two perpendicular walls/openings
    def _should_keep_wall(w: PixelWall, is_h: bool, perp_walls: list[PixelWall]) -> bool:
        seg_len = abs(w.end_px[0] - w.start_px[0]) if is_h else abs(w.end_px[1] - w.start_px[1])
        min_normal_len = max(10.0, median_wall_thick * 1.5)
        if seg_len >= min_normal_len:
            return True
        if seg_len < max(6.0, median_wall_thick * 0.45):
            return False
        # Never prune if either endpoint touches/adjoins a window or door mask
        if _pt_touches_opening(w.start_px) or _pt_touches_opening(w.end_px):
            return True
        # Never prune if it bridges two perpendicular walls/openings (degree >= 2 in wall+opening graph)
        conn_tol = max(8.0, median_wall_thick * 0.9)
        deg = 0
        for pt in (w.start_px, w.end_px):
            pt_connected = False
            for pw in perp_walls:
                if _point_to_segment_dist(pt, pw.start_px, pw.end_px) <= conn_tol:
                    pt_connected = True
                    break
            if pt_connected:
                deg += 1
        return deg >= 2

    # Step 3: Merge collinear overlapping/touching H-H and V-V walls with same structural role
    # while protecting window/door-adjacent and bridging short return walls from stub pruning.
    def _merge_collinear_axis(
        walls: list[PixelWall], is_h: bool, perp_walls: list[PixelWall]
    ) -> list[PixelWall]:
        cur_list = [w for w in walls if _should_keep_wall(w, is_h=is_h, perp_walls=perp_walls)]
        changed = True
        while changed:
            changed = False
            out: list[PixelWall] = []
            used = [False] * len(cur_list)
            for i in range(len(cur_list)):
                if used[i]:
                    continue
                a = cur_list[i]
                used[i] = True
                for j in range(i + 1, len(cur_list)):
                    if used[j]:
                        continue
                    b = cur_list[j]
                    if a.is_load_bearing != b.is_load_bearing or a.structural_role != b.structural_role:
                        continue
                    ax_a = a.start_px[1] if is_h else a.start_px[0]
                    ax_b = b.start_px[1] if is_h else b.start_px[0]
                    if abs(ax_a - ax_b) > axis_tol:
                        continue
                    a0 = a.start_px[0] if is_h else a.start_px[1]
                    a1 = a.end_px[0] if is_h else a.end_px[1]
                    b0 = b.start_px[0] if is_h else b.start_px[1]
                    b1 = b.end_px[0] if is_h else b.end_px[1]
                    gap = max(a0 - b1, b0 - a1, 0.0)
                    if gap <= snap_tol_px:
                        la = max(1.0, a1 - a0)
                        lb = max(1.0, b1 - b0)
                        mean_ax = (ax_a * la + ax_b * lb) / (la + lb)
                        n0, n1 = min(a0, b0), max(a1, b1)
                        a = PixelWall(
                            id=a.id,
                            start_px=(n0, mean_ax) if is_h else (mean_ax, n0),
                            end_px=(n1, mean_ax) if is_h else (mean_ax, n1),
                            thickness_px=round((a.thickness_px * la + b.thickness_px * lb) / (la + lb), 2),
                            is_load_bearing=a.is_load_bearing,
                            structural_role=a.structural_role,
                            confidence=round((a.confidence + b.confidence) / 2.0, 3),
                        )
                        used[j] = True
                        changed = True
                out.append(a)
            cur_list = out
        return cur_list

    h_merged = _merge_collinear_axis(h_walls, is_h=True, perp_walls=v_walls)
    v_merged = _merge_collinear_axis(v_walls, is_h=False, perp_walls=h_merged)
    # Second snap pass after merging so recovered return walls meet perpendicular centerlines tightly
    _snap_hv_endpoints(h_merged, v_merged)
    # Drop any degenerate segments collapsed to < min_keep_len by the second snap pass
    min_keep_len = max(6.0, median_wall_thick * 0.45)
    h_merged = [hw for hw in h_merged if abs(hw.end_px[0] - hw.start_px[0]) >= min_keep_len]
    v_merged = [vw for vw in v_merged if abs(vw.end_px[1] - vw.start_px[1]) >= min_keep_len]

    # Step 3b: Trim free overshooting wall ends that cross past a perpendicular bay-window/exterior wall
    # centerline (e.g. half-thickness bay window ears sticking out past the window centerline).
    if green_mask is not None:
        max_bay_overshoot = max(55.0, median_wall_thick * 2.2)
        mh, mw = green_mask.shape[:2]

        def _segment_overlaps_green(p1: tuple[float, float], p2: tuple[float, float]) -> bool:
            mx = int(round((p1[0] + p2[0]) * 0.5))
            my = int(round((p1[1] + p2[1]) * 0.5))
            rad = max(8, int(round(median_wall_thick * 1.1)))
            x0, x1 = max(0, mx - rad), min(mw, mx + rad + 1)
            y0, y1 = max(0, my - rad), min(mh, my + rad + 1)
            if x0 >= x1 or y0 >= y1:
                return False
            return bool(np.any(green_mask[y0:y1, x0:x1] > 0))

        # Trim vertical free overshoots past perpendicular horizontal window walls
        for vw in v_merged:
            xv = vw.start_px[0]
            y0, y1 = vw.start_px[1], vw.end_px[1]
            # Check start (top) overshoot
            if not any(
                abs(hw.start_px[1] - y0) <= 4.0 and hw.start_px[0] - 4.0 <= xv <= hw.end_px[0] + 4.0
                for hw in h_merged
            ):
                best_y = None
                for hw in h_merged:
                    yh = hw.start_px[1]
                    if (
                        y0 < yh < y1 - 8.0
                        and (yh - y0) <= max_bay_overshoot
                        and hw.start_px[0] - 4.0 <= xv <= hw.end_px[0] + 4.0
                        and _segment_overlaps_green((xv, y0), (xv, yh))
                    ):
                        if best_y is None or yh < best_y:
                            best_y = yh
                if best_y is not None:
                    y0 = best_y
            # Check end (bottom) overshoot
            if not any(
                abs(hw.start_px[1] - y1) <= 4.0 and hw.start_px[0] - 4.0 <= xv <= hw.end_px[0] + 4.0
                for hw in h_merged
            ):
                best_y = None
                for hw in h_merged:
                    yh = hw.start_px[1]
                    if (
                        y0 + 8.0 < yh < y1
                        and (y1 - yh) <= max_bay_overshoot
                        and hw.start_px[0] - 4.0 <= xv <= hw.end_px[0] + 4.0
                        and _segment_overlaps_green((xv, yh), (xv, y1))
                    ):
                        if best_y is None or yh > best_y:
                            best_y = yh
                if best_y is not None:
                    y1 = best_y
            vw.start_px = (xv, y0)
            vw.end_px = (xv, y1)

        # Trim horizontal free overshoots past perpendicular vertical window walls
        for hw in h_merged:
            yh = hw.start_px[1]
            x0, x1 = hw.start_px[0], hw.end_px[0]
            if not any(
                abs(vw.start_px[0] - x0) <= 4.0 and vw.start_px[1] - 4.0 <= yh <= vw.end_px[1] + 4.0
                for vw in v_merged
            ):
                best_x = None
                for vw in v_merged:
                    xv = vw.start_px[0]
                    if (
                        x0 < xv < x1 - 8.0
                        and (xv - x0) <= max_bay_overshoot
                        and vw.start_px[1] - 4.0 <= yh <= vw.end_px[1] + 4.0
                        and _segment_overlaps_green((x0, yh), (xv, yh))
                    ):
                        if best_x is None or xv < best_x:
                            best_x = xv
                if best_x is not None:
                    x0 = best_x
            if not any(
                abs(vw.start_px[0] - x1) <= 4.0 and vw.start_px[1] - 4.0 <= yh <= vw.end_px[1] + 4.0
                for vw in v_merged
            ):
                best_x = None
                for vw in v_merged:
                    xv = vw.start_px[0]
                    if (
                        x0 + 8.0 < xv < x1
                        and (x1 - xv) <= max_bay_overshoot
                        and vw.start_px[1] - 4.0 <= yh <= vw.end_px[1] + 4.0
                        and _segment_overlaps_green((xv, yh), (x1, yh))
                    ):
                        if best_x is None or xv > best_x:
                            best_x = xv
                if best_x is not None:
                    x1 = best_x
            hw.start_px = (x0, yh)
            hw.end_px = (x1, yh)

        # Drop pure single-ended bay-window outer ears (<= max_bay_overshoot) that stick out
        # into the green bay-window band with one completely free end and one end on a perp wall.
        def _is_bay_ear(w: PixelWall, is_h: bool, perps: list[PixelWall]) -> bool:
            seg_len = abs(w.end_px[0] - w.start_px[0]) if is_h else abs(w.end_px[1] - w.start_px[1])
            if seg_len > max_bay_overshoot:
                return False
            c_start = any(_point_to_segment_dist(w.start_px, p.start_px, p.end_px) <= 4.0 for p in perps)
            c_end = any(_point_to_segment_dist(w.end_px, p.start_px, p.end_px) <= 4.0 for p in perps)
            if c_start == c_end:  # Both connected (bridging wall) or both free -> keep
                return False
            return _segment_overlaps_green(w.start_px, w.end_px)

        v_merged = [
            vw
            for vw in v_merged
            if abs(vw.end_px[1] - vw.start_px[1]) >= min_keep_len
            and not _is_bay_ear(vw, is_h=False, perps=h_merged)
        ]
        h_merged = [
            hw
            for hw in h_merged
            if abs(hw.end_px[0] - hw.start_px[0]) >= min_keep_len
            and not _is_bay_ear(hw, is_h=True, perps=v_merged)
        ]

    # Step 4: Snap oblique (e.g. 45-deg chamfer) endpoints to nearest orthogonal endpoints
    ortho_endpoints = [pt for w in (h_merged + v_merged) for pt in (w.start_px, w.end_px)]
    oblique_snapped: list[PixelWall] = []
    for ow in oblique_walls:
        p1, p2 = ow.start_px, ow.end_px
        for idx_pt, pt in enumerate((p1, p2)):
            best_pt = pt
            best_d = snap_tol_px * 2.2
            for op in ortho_endpoints:
                d = float(np.hypot(op[0] - pt[0], op[1] - pt[1]))
                if d < best_d:
                    best_d = d
                    best_pt = op
            if idx_pt == 0:
                p1 = best_pt
            else:
                p2 = best_pt
        if float(np.hypot(p2[0] - p1[0], p2[1] - p1[1])) >= max(20.0, median_wall_thick * 1.8):
            oblique_snapped.append(
                PixelWall(
                    id=ow.id,
                    start_px=p1,
                    end_px=p2,
                    thickness_px=ow.thickness_px,
                    is_load_bearing=ow.is_load_bearing,
                    structural_role=ow.structural_role,
                    confidence=ow.confidence,
                )
            )

    merged = h_merged + v_merged + oblique_snapped
    for idx, w in enumerate(merged, start=1):
        w.id = f"W{idx}"
    return merged


def _extract_walls_from_masks(
    black_wall_mask: np.ndarray,
    blue_mask: np.ndarray,
    red_mask: np.ndarray,
    green_mask: np.ndarray,
) -> list[PixelWall]:
    """
    Extract orthogonal (0/90 deg) walls via morphological H/V opening + column/row run decomposition
    to completely avoid skeletonization corner explosion, plus oblique residual extraction for true
    45-degree chamfer walls.
    """
    union_mask = cv2.bitwise_or(
        cv2.bitwise_or(black_wall_mask, blue_mask),
        cv2.bitwise_or(red_mask, green_mask),
    )
    if int(np.count_nonzero(union_mask)) == 0:
        return []
    # Seal 1-2px anti-aliased seams between adjacent colored regions (e.g. blue wall touching green window)
    union_mask = cv2.morphologyEx(union_mask, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))

    pure_wall_mask = cv2.bitwise_or(black_wall_mask, blue_mask)
    dist_map = cv2.distanceTransform(union_mask, cv2.DIST_L2, 5)
    # Measure true wall thickness along the centerline/skeleton (NOT all wall pixels,
    # whose median distance transform is T/4 instead of T/2).
    pure_skel = skeletonize(pure_wall_mask > 0)
    skel_dist = dist_map[pure_skel]
    if skel_dist.size > 0:
        median_wall_thick = float(np.median(skel_dist) * 2.0)
        thick_wall_p92 = float(np.percentile(skel_dist, 92) * 2.0)
    else:
        pure_wall_dist = dist_map[pure_wall_mask > 0]
        median_wall_thick = float(np.median(pure_wall_dist) * 4.0) if pure_wall_dist.size > 0 else 10.0
        thick_wall_p92 = float(np.percentile(pure_wall_dist, 92) * 2.0) if pure_wall_dist.size > 0 else median_wall_thick
    median_wall_thick = float(np.clip(median_wall_thick, 4.0, 48.0))
    thick_wall_p92 = float(np.clip(thick_wall_p92, median_wall_thick, 56.0))

    # Morphological opening with directional H & V kernels cleanly separates straight walls.
    # Use a wider kernel (>= 1.9 * p92_wall_thick) when subtracting ortho coverage for oblique
    # detection so 45-degree thick chamfer walls (cross-section sqrt(2)*thick) are preserved intact.
    min_ortho_len = max(14, int(round(median_wall_thick * 1.5)))
    h_mask = cv2.morphologyEx(union_mask, cv2.MORPH_OPEN, np.ones((1, min_ortho_len), np.uint8))
    v_mask = cv2.morphologyEx(union_mask, cv2.MORPH_OPEN, np.ones((min_ortho_len, 1), np.uint8))

    oblique_k = max(24, int(round(thick_wall_p92 * 1.9)))
    h_strict = cv2.morphologyEx(union_mask, cv2.MORPH_OPEN, np.ones((1, oblique_k), np.uint8))
    v_strict = cv2.morphologyEx(union_mask, cv2.MORPH_OPEN, np.ones((oblique_k, 1), np.uint8))
    ortho_strict_covered = cv2.dilate(
        cv2.bitwise_or(h_strict, v_strict),
        np.ones((7, 7), np.uint8),
        iterations=1,
    )
    oblique_res = cv2.bitwise_and(union_mask, cv2.bitwise_not(ortho_strict_covered))
    min_oblique_area = max(120, int(round(median_wall_thick * median_wall_thick * 2.2)))
    oblique_res = _remove_small_components(oblique_res, min_area=min_oblique_area)

    # Subtract genuine oblique regions from h_mask / v_mask so 45-deg chamfers don't bleed into H/V bars
    if int(np.count_nonzero(oblique_res)) > 0:
        ob_dil = cv2.dilate(oblique_res, np.ones((5, 5), np.uint8), iterations=1)
        h_mask = cv2.bitwise_and(h_mask, cv2.bitwise_not(ob_dil))
        v_mask = cv2.bitwise_and(v_mask, cv2.bitwise_not(ob_dil))

    h_bars = _extract_ortho_bars(h_mask, horizontal=True, median_wall_thick=median_wall_thick)
    v_bars = _extract_ortho_bars(v_mask, horizontal=False, median_wall_thick=median_wall_thick)

    # Also extract bars from pure_wall_mask (black + blue only) to recover short flanking return
    # walls around thick green bay windows that get merged into >max_thick blobs in union_mask.
    pure_min_len = max(10, int(round(median_wall_thick * 1.1)))
    pure_h_mask = cv2.morphologyEx(pure_wall_mask, cv2.MORPH_OPEN, np.ones((1, pure_min_len), np.uint8))
    pure_v_mask = cv2.morphologyEx(pure_wall_mask, cv2.MORPH_OPEN, np.ones((pure_min_len, 1), np.uint8))
    if int(np.count_nonzero(oblique_res)) > 0:
        ob_dil = cv2.dilate(oblique_res, np.ones((5, 5), np.uint8), iterations=1)
        pure_h_mask = cv2.bitwise_and(pure_h_mask, cv2.bitwise_not(ob_dil))
        pure_v_mask = cv2.bitwise_and(pure_v_mask, cv2.bitwise_not(ob_dil))
    pure_min_run = max(8, int(round(median_wall_thick * 0.9)))
    pure_max_thick = max(36.0, median_wall_thick * 2.2)
    pure_h_bars = _extract_ortho_bars(
        pure_h_mask,
        horizontal=True,
        median_wall_thick=median_wall_thick,
        min_run_len_override=pure_min_run,
        max_thick_override=pure_max_thick,
    )
    pure_v_bars = _extract_ortho_bars(
        pure_v_mask,
        horizontal=False,
        median_wall_thick=median_wall_thick,
        min_run_len_override=pure_min_run,
        max_thick_override=pure_max_thick,
    )

    def _append_uncovered_bars(
        base_bars: list[tuple[float, float, float, float]],
        extra_bars: list[tuple[float, float, float, float]],
        is_h: bool,
    ) -> list[tuple[float, float, float, float]]:
        out = list(base_bars)
        ax_tol = max(6.0, median_wall_thick * 0.85)
        for eb in extra_bars:
            e_ax = eb[1] if is_h else eb[0]
            e0 = min(eb[0], eb[2]) if is_h else min(eb[1], eb[3])
            e1 = max(eb[0], eb[2]) if is_h else max(eb[1], eb[3])
            elen = max(1.0, e1 - e0)
            covered = 0.0
            for bb in base_bars:
                b_ax = bb[1] if is_h else bb[0]
                if abs(b_ax - e_ax) > ax_tol:
                    continue
                b0 = min(bb[0], bb[2]) if is_h else min(bb[1], bb[3])
                b1 = max(bb[0], bb[2]) if is_h else max(bb[1], bb[3])
                ov = max(0.0, min(e1, b1) - max(e0, b0))
                covered += ov
            if (covered / elen < 0.72) or ((elen - covered) >= median_wall_thick * 0.7):
                out.append(eb)
        return out

    h_bars = _append_uncovered_bars(h_bars, pure_h_bars, is_h=True)
    v_bars = _append_uncovered_bars(v_bars, pure_v_bars, is_h=False)

    raw_segments: list[PixelWall] = []
    seg_idx = 1

    for x0, y0, x1, y1 in h_bars + v_bars:
        segs = _sample_wall_semantics_and_split(
            (x0, y0),
            (x1, y1),
            black_wall_mask,
            blue_mask,
            pure_wall_mask,
            dist_map,
            median_wall_thick,
            seg_idx,
        )
        raw_segments.extend(segs)
        seg_idx += len(segs)

    if int(np.count_nonzero(oblique_res)) > 0:
        skel = skeletonize(oblique_res > 0)
        polylines = _skeleton_to_polylines(skel)
        dp_eps = max(3.0, median_wall_thick * 0.45)
        min_oblique_len = max(25.0, median_wall_thick * 2.2)

        for poly in polylines:
            arr = np.array(poly, dtype=np.float32).reshape((-1, 1, 2))
            approx = cv2.approxPolyDP(arr, epsilon=dp_eps, closed=False).reshape((-1, 2))
            if len(approx) < 2:
                continue
            for k in range(len(approx) - 1):
                p1 = (float(approx[k][0]), float(approx[k][1]))
                p2 = (float(approx[k + 1][0]), float(approx[k + 1][1]))
                if float(np.hypot(p2[0] - p1[0], p2[1] - p1[1])) < min_oblique_len:
                    continue
                p1_s, p2_s = _snap_angle_segment(p1, p2, angle_tol_deg=12.0)
                segs = _sample_wall_semantics_and_split(
                    p1_s,
                    p2_s,
                    black_wall_mask,
                    blue_mask,
                    pure_wall_mask,
                    dist_map,
                    median_wall_thick,
                    seg_idx,
                )
                raw_segments.extend(segs)
                seg_idx += len(segs)

    snap_tol = max(8.0, median_wall_thick * 1.2)
    opening_mask = cv2.bitwise_or(red_mask, green_mask)
    return _snap_orthogonal_junctions_and_merge(
        raw_segments,
        snap_tol_px=snap_tol,
        median_wall_thick=median_wall_thick,
        opening_mask=opening_mask,
        green_mask=green_mask,
    )


def _project_openings_onto_walls(
    red_mask: np.ndarray,
    green_mask: np.ndarray,
    walls: list[PixelWall],
) -> list[PixelOpening]:
    """
    Extract red doors and green windows via minAreaRect and project onto closest parallel wall.
    When an opening bridges a gap past a collinear stub wall's endpoint (or between two
    perpendicular walls with no host wall), extend/create the host wall across the full
    opening span instead of clamping the opening onto a short partial stub.
    """
    wall_candidates = [w for w in walls if w.structural_role != "column"]
    if not wall_candidates:
        return []

    med_w_thick = float(np.median([w.thickness_px for w in wall_candidates]))
    next_wall_num = len(walls) + 1

    def _snap_end_to_adjacent_wall(
        pt: tuple[float, float],
        out_dir: tuple[float, float],
        exclude_id: str | None,
        reach_px: float,
        cross_tol_px: float,
    ) -> tuple[tuple[float, float], bool]:
        """Snap an opening/wall endpoint along out_dir onto a nearby perpendicular or collinear wall."""
        ux, uy = out_dir
        best_pt = pt
        best_dist = reach_px + 1.0
        snapped = False
        for pw in wall_candidates:
            if exclude_id is not None and pw.id == exclude_id:
                continue
            pwx = pw.end_px[0] - pw.start_px[0]
            pwy = pw.end_px[1] - pw.start_px[1]
            pw_len = float(np.hypot(pwx, pwy))
            if pw_len < 4.0:
                continue
            ux_pw, uy_pw = pwx / pw_len, pwy / pw_len
            dot = abs(ux * ux_pw + uy * uy_pw)
            if dot <= 0.25:
                # Perpendicular wall intersection
                denom = ux * uy_pw - uy * ux_pw
                if abs(denom) < 1e-4:
                    continue
                rx = pw.start_px[0] - pt[0]
                ry = pw.start_px[1] - pt[1]
                s_ray = (rx * uy_pw - ry * ux_pw) / denom
                s_pw = (rx * uy - ry * ux) / denom
                if -cross_tol_px <= s_ray <= reach_px and -cross_tol_px <= s_pw <= pw_len + cross_tol_px:
                    d = abs(s_ray)
                    if d < best_dist:
                        best_dist = d
                        best_pt = (pt[0] + ux * s_ray, pt[1] + uy * s_ray)
                        snapped = True
            elif dot >= 0.95:
                # Collinear wall endpoint
                for end_pt in (pw.start_px, pw.end_px):
                    vx = end_pt[0] - pt[0]
                    vy = end_pt[1] - pt[1]
                    along = vx * ux + vy * uy
                    perp_d = abs(vx * (-uy) + vy * ux)
                    if -cross_tol_px <= along <= reach_px and perp_d <= cross_tol_px:
                        d = abs(along)
                        if d < best_dist:
                            best_dist = d
                            best_pt = (pt[0] + ux * along, pt[1] + uy * along)
                            snapped = True
        return best_pt, snapped

    openings: list[PixelOpening] = []
    door_idx = 1
    win_idx = 1

    for category, mask in (("door", red_mask), ("window", green_mask)):
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
        for i in range(1, num_labels):
            area = int(stats[i, cv2.CC_STAT_AREA])
            if area < 18:
                continue
            comp = (labels == i).astype(np.uint8) * 255
            contours, _ = cv2.findContours(comp, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            if not contours:
                continue
            pts = np.vstack(contours).reshape((-1, 2)).astype(np.float32)
            rect = cv2.minAreaRect(pts)
            (cx, cy), (rw, rh), angle_deg = rect
            if rw < 2 or rh < 2:
                continue

            if rw >= rh:
                length_px, thick_px = float(rw), float(rh)
                rad = float(np.radians(angle_deg))
            else:
                length_px, thick_px = float(rh), float(rw)
                rad = float(np.radians(angle_deg + 90.0))

            if length_px < 6.0:
                continue

            ux_o, uy_o = float(np.cos(rad)), float(np.sin(rad))
            p_a = (cx - ux_o * length_px * 0.5, cy - uy_o * length_px * 0.5)
            p_b = (cx + ux_o * length_px * 0.5, cy + uy_o * length_px * 0.5)

            best_wall: PixelWall | None = None
            best_score = float("inf")
            best_t0, best_t1 = 0.0, 0.0
            best_raw_a, best_raw_b = 0.0, 0.0

            bridge_reach = max(med_w_thick * 1.8, 24.0)
            for w in wall_candidates:
                wx = w.end_px[0] - w.start_px[0]
                wy = w.end_px[1] - w.start_px[1]
                wlen = float(np.hypot(wx, wy))
                if wlen < 1e-3:
                    continue
                ux_w, uy_w = wx / wlen, wy / wlen
                cos_ang = abs(ux_w * ux_o + uy_w * uy_o)
                if cos_ang < 0.90:  # > ~25 deg mismatch
                    continue

                # Perpendicular distance from opening center to wall line
                perp = abs(uy_w * (cx - w.start_px[0]) - ux_w * (cy - w.start_px[1]))
                if perp > max(w.thickness_px * 2.5, thick_px * 1.8, 28.0):
                    continue

                proj_a = ((p_a[0] - w.start_px[0]) * ux_w + (p_a[1] - w.start_px[1]) * uy_w) / wlen
                proj_b = ((p_b[0] - w.start_px[0]) * ux_w + (p_b[1] - w.start_px[1]) * uy_w) / wlen
                raw_a, raw_b = min(proj_a, proj_b), max(proj_a, proj_b)
                t0 = float(np.clip(raw_a, 0.0, 1.0))
                t1 = float(np.clip(raw_b, 0.0, 1.0))
                overlap_px = (t1 - t0) * wlen
                gap_to_wall_px = max(0.0, -raw_b, raw_a - 1.0) * wlen
                if overlap_px < 4.0 and gap_to_wall_px > bridge_reach:
                    continue

                # Penalize overhang in pixels (not normalized by short stub length) so a
                # gap-bridging opening still associates with its collinear stub wall.
                overhang_px = (max(0.0, -raw_a) + max(0.0, raw_b - 1.0)) * wlen
                score = perp + overhang_px * 0.65
                if score < best_score:
                    best_score = score
                    best_wall = w
                    best_t0, best_t1 = t0, t1
                    best_raw_a, best_raw_b = raw_a, raw_b

            # Gap-bridging host wall extension: if the opening extends beyond best_wall's
            # start or end (e.g. window bridging between a perpendicular drop wall and a short
            # collinear stub), extend best_wall across the full opening span and snap to adjacent
            # perpendicular/collinear walls rather than clamping onto the stub.
            if best_wall is not None:
                bwx = best_wall.end_px[0] - best_wall.start_px[0]
                bwy = best_wall.end_px[1] - best_wall.start_px[1]
                bw_len = float(np.hypot(bwx, bwy))
                if bw_len >= 1e-3:
                    ux_bw, uy_bw = bwx / bw_len, bwy / bw_len
                    over_start_px = max(0.0, -best_raw_a) * bw_len
                    over_end_px = max(0.0, best_raw_b - 1.0) * bw_len
                    max_allowed_over = length_px + bridge_reach * 1.5
                    need_ext_start = over_start_px > 3.0 and over_start_px <= max_allowed_over
                    need_ext_end = over_end_px > 3.0 and over_end_px <= max_allowed_over
                    if need_ext_start or need_ext_end:
                        old_start = best_wall.start_px
                        old_end = best_wall.end_px
                        new_start = old_start
                        new_end = old_end
                        cross_tol = max(med_w_thick * 1.2, 16.0)
                        if need_ext_start:
                            ext_pt = (
                                old_start[0] + ux_bw * (best_raw_a * bw_len),
                                old_start[1] + uy_bw * (best_raw_a * bw_len),
                            )
                            new_start, _ = _snap_end_to_adjacent_wall(
                                ext_pt, (-ux_bw, -uy_bw), best_wall.id, bridge_reach, cross_tol
                            )
                        if need_ext_end:
                            ext_pt = (
                                old_start[0] + ux_bw * (best_raw_b * bw_len),
                                old_start[1] + uy_bw * (best_raw_b * bw_len),
                            )
                            new_end, _ = _snap_end_to_adjacent_wall(
                                ext_pt, (ux_bw, uy_bw), best_wall.id, bridge_reach, cross_tol
                            )
                        new_len = float(np.hypot(new_end[0] - new_start[0], new_end[1] - new_start[1]))
                        if new_len > bw_len + 2.0:
                            best_wall.start_px = new_start
                            best_wall.end_px = new_end
                            nux = (new_end[0] - new_start[0]) / new_len
                            nuy = (new_end[1] - new_start[1]) / new_len
                            # Remap any existing openings already attached to best_wall
                            for prev_op in openings:
                                if prev_op.wall_id != best_wall.id:
                                    continue
                                pp0 = (
                                    old_start[0] + bwx * prev_op.t_start,
                                    old_start[1] + bwy * prev_op.t_start,
                                )
                                pp1 = (
                                    old_start[0] + bwx * prev_op.t_end,
                                    old_start[1] + bwy * prev_op.t_end,
                                )
                                nt0 = ((pp0[0] - new_start[0]) * nux + (pp0[1] - new_start[1]) * nuy) / new_len
                                nt1 = ((pp1[0] - new_start[0]) * nux + (pp1[1] - new_start[1]) * nuy) / new_len
                                prev_op.t_start = round(float(np.clip(min(nt0, nt1), 0.0, 1.0)), 4)
                                prev_op.t_end = round(float(np.clip(max(nt0, nt1), 0.0, 1.0)), 4)
                            # Recompute best_t0, best_t1 for the current opening on the extended wall
                            pa_new = ((p_a[0] - new_start[0]) * nux + (p_a[1] - new_start[1]) * nuy) / new_len
                            pb_new = ((p_b[0] - new_start[0]) * nux + (p_b[1] - new_start[1]) * nuy) / new_len
                            best_t0 = float(np.clip(min(pa_new, pb_new), 0.0, 1.0))
                            best_t1 = float(np.clip(max(pa_new, pb_new), 0.0, 1.0))
            else:
                # Case 2: No collinear stub wall existed at all, but opening bridges two walls
                if abs(ux_o) >= 0.96:
                    au_x, au_y = (1.0, 0.0) if ux_o >= 0 else (-1.0, 0.0)
                elif abs(uy_o) >= 0.96:
                    au_x, au_y = (0.0, 1.0) if uy_o >= 0 else (0.0, -1.0)
                else:
                    au_x, au_y = ux_o, uy_o
                # Normalize direction left->right or top->bottom
                if au_x < 0 or (au_x == 0 and au_y < 0):
                    au_x, au_y = -au_x, -au_y
                pa_o = (cx - au_x * length_px * 0.5, cy - au_y * length_px * 0.5)
                pb_o = (cx + au_x * length_px * 0.5, cy + au_y * length_px * 0.5)
                cross_tol = max(med_w_thick * 1.2, 16.0)
                s_start, ok_s = _snap_end_to_adjacent_wall(pa_o, (-au_x, -au_y), None, bridge_reach, cross_tol)
                s_end, ok_e = _snap_end_to_adjacent_wall(pb_o, (au_x, au_y), None, bridge_reach, cross_tol)
                if ok_s and ok_e:
                    new_len = float(np.hypot(s_end[0] - s_start[0], s_end[1] - s_start[1]))
                    if new_len >= max(10.0, length_px * 0.85):
                        new_wall = PixelWall(
                            id=f"W{next_wall_num}",
                            start_px=s_start,
                            end_px=s_end,
                            thickness_px=round(med_w_thick, 2),
                            is_load_bearing=False,
                            structural_role="partition_wall",
                            confidence=0.85,
                        )
                        next_wall_num += 1
                        walls.append(new_wall)
                        wall_candidates.append(new_wall)
                        best_wall = new_wall
                        nux = (s_end[0] - s_start[0]) / new_len
                        nuy = (s_end[1] - s_start[1]) / new_len
                        pa_n = ((pa_o[0] - s_start[0]) * nux + (pa_o[1] - s_start[1]) * nuy) / new_len
                        pb_n = ((pb_o[0] - s_start[0]) * nux + (pb_o[1] - s_start[1]) * nuy) / new_len
                        best_t0 = float(np.clip(min(pa_n, pb_n), 0.0, 1.0))
                        best_t1 = float(np.clip(max(pa_n, pb_n), 0.0, 1.0))

            if best_wall is None:
                continue

            # Snap every window's start and end endpoints cleanly onto the nearest perpendicular
            # wall within 1.5 * wall_thickness (flush to the perpendicular wall's inner face so
            # windows connect with zero open gaps while preserving clear opening width).
            ref_thick = max(best_wall.thickness_px, med_w_thick)
            if category == "window":
                bwx = best_wall.end_px[0] - best_wall.start_px[0]
                bwy = best_wall.end_px[1] - best_wall.start_px[1]
                bw_len = float(np.hypot(bwx, bwy))
                if bw_len >= max(8.0, ref_thick * 1.2):
                    ux_bw, uy_bw = bwx / bw_len, bwy / bw_len
                    snap_dist_px = ref_thick * 1.5
                    best_d0 = snap_dist_px
                    best_d1 = snap_dist_px
                    snapped_t0 = best_t0
                    snapped_t1 = best_t1
                    for pw in wall_candidates:
                        if pw.id == best_wall.id:
                            continue
                        pwx = pw.end_px[0] - pw.start_px[0]
                        pwy = pw.end_px[1] - pw.start_px[1]
                        pw_len = float(np.hypot(pwx, pwy))
                        if pw_len < 4.0:
                            continue
                        ux_pw, uy_pw = pwx / pw_len, pwy / pw_len
                        # Perpendicular check
                        if abs(ux_bw * ux_pw + uy_bw * uy_pw) > 0.25:
                            continue
                        # Intersect infinite line of best_wall with infinite line of pw
                        denom = ux_bw * uy_pw - uy_bw * ux_pw
                        if abs(denom) < 1e-4:
                            continue
                        rx = pw.start_px[0] - best_wall.start_px[0]
                        ry = pw.start_px[1] - best_wall.start_px[1]
                        s_bw = (rx * uy_pw - ry * ux_pw) / denom
                        s_pw = (rx * uy_bw - ry * ux_bw) / denom
                        if s_pw < -snap_dist_px or s_pw > pw_len + snap_dist_px:
                            continue
                        t_int = s_bw / bw_len
                        # Check proximity to window start (best_t0) and snap flush to inner face
                        d0_px = abs((t_int - best_t0) * bw_len)
                        if d0_px <= best_d0 and t_int <= best_t0 + (ref_thick * 0.6) / bw_len:
                            best_d0 = d0_px
                            inner_t0 = t_int + (pw.thickness_px * 0.5) / bw_len
                            snapped_t0 = float(np.clip(inner_t0, 0.0, max(0.0, best_t1 - 0.05)))
                        # Check proximity to window end (best_t1) and snap flush to inner face
                        d1_px = abs((t_int - best_t1) * bw_len)
                        if d1_px <= best_d1 and t_int >= best_t1 - (ref_thick * 0.6) / bw_len:
                            best_d1 = d1_px
                            inner_t1 = t_int - (pw.thickness_px * 0.5) / bw_len
                            snapped_t1 = float(np.clip(inner_t1, min(1.0, snapped_t0 + 0.05), 1.0))
                    if snapped_t1 > snapped_t0 + 0.03:
                        best_t0, best_t1 = snapped_t0, snapped_t1

            is_bay = category == "window" and thick_px > ref_thick * 1.6
            if category == "door":
                oid = f"D{door_idx}"
                door_idx += 1
            else:
                oid = f"WIN{win_idx}"
                win_idx += 1

            openings.append(
                PixelOpening(
                    id=oid,
                    wall_id=best_wall.id,
                    t_start=round(best_t0, 4),
                    t_end=round(best_t1, 4),
                    width_px=round(length_px, 2),
                    thickness_px=round(thick_px, 2),
                    category=category,
                    is_bay_window=is_bay,
                    center_px=(round(float(cx), 2), round(float(cy), 2)),
                )
            )

    return openings


def _extract_mep_items(yellow_mask: np.ndarray) -> list[PixelMep]:
    """
    Seal hollow yellow X-boxes (e.g. ventilation flues) via morphological closing +
    external contour filling before measuring connected components, so hollow flues
    have true solid rectangular area & bounding-box dimensions.
    """
    if int(np.count_nonzero(yellow_mask)) == 0:
        return []

    k3 = np.ones((3, 3), np.uint8)
    closed = cv2.morphologyEx(yellow_mask, cv2.MORPH_CLOSE, k3)
    ext_contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(yellow_mask)
    if ext_contours:
        cv2.drawContours(filled, ext_contours, -1, 255, thickness=-1)

    num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(filled, connectivity=8)
    items: list[PixelMep] = []
    idx = 1
    for i in range(1, num_labels):
        area = float(stats[i, cv2.CC_STAT_AREA])
        bw = float(stats[i, cv2.CC_STAT_WIDTH])
        bh = float(stats[i, cv2.CC_STAT_HEIGHT])
        if area < 16.0:
            continue
        comp = (labels == i).astype(np.uint8) * 255
        contours, _ = cv2.findContours(comp, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if not contours:
            continue
        cnt = max(contours, key=cv2.contourArea)
        perim = float(cv2.arcLength(cnt, True))
        circularity = (4.0 * np.pi * area / (perim * perim)) if perim > 1e-3 else 0.0
        eps = max(1.5, 0.04 * perim)
        approx = cv2.approxPolyDP(cnt, eps, True).reshape((-1, 2))
        poly = [(float(p[0]), float(p[1])) for p in approx]
        cx, cy = float(centroids[i][0]), float(centroids[i][1])
        items.append(
            PixelMep(
                id=f"MEP{idx}",
                center_px=(cx, cy),
                polygon_px=poly,
                area_px=area,
                circularity=round(circularity, 3),
                bbox_w_px=bw,
                bbox_h_px=bh,
            )
        )
        idx += 1
    return items


def _point_to_segment_dist(
    pt: tuple[float, float], a: tuple[float, float], b: tuple[float, float]
) -> float:
    vx, vy = b[0] - a[0], b[1] - a[1]
    l2 = vx * vx + vy * vy
    if l2 < 1e-6:
        return float(np.hypot(pt[0] - a[0], pt[1] - a[1]))
    t = max(0.0, min(1.0, ((pt[0] - a[0]) * vx + (pt[1] - a[1]) * vy) / l2))
    proj_x = a[0] + t * vx
    proj_y = a[1] + t * vy
    return float(np.hypot(pt[0] - proj_x, pt[1] - proj_y))


def _bridge_interior_doorway_gaps(
    enclosure_sealed: np.ndarray,
    walls: list[PixelWall],
) -> tuple[np.ndarray, list[VirtualDoorBridge]]:
    """
    Bridge unclosed interior bare-shell doorway gaps (approx 500mm ~ 1450mm) between
    free wall ends before Flood Fill so bedrooms, bathrooms, storage, kitchen, and entry
    always form distinct closed room polygons even if the semantic map omitted red blocks.
    Returns both the sealed mask and the recorded VirtualDoorBridge segments.
    """
    h, w = enclosure_sealed.shape
    bridged = enclosure_sealed.copy()
    bridges: list[VirtualDoorBridge] = []
    linear_walls = [wl for wl in walls if wl.structural_role != "column"]
    if not linear_walls:
        return bridged, bridges

    # Identify interior footprint mask (all non-border-touching white regions)
    inv0 = cv2.bitwise_not(enclosure_sealed)
    n0, lbl0, st0, _ = cv2.connectedComponentsWithStats(inv0, connectivity=4)
    interior_mask = np.zeros_like(enclosure_sealed)
    for i in range(1, n0):
        x, y, bw, bh, _area = [int(v) for v in st0[i]]
        if x <= 0 or y <= 0 or (x + bw) >= w or (y + bh) >= h:
            continue
        interior_mask[lbl0 == i] = 255

    if int(np.count_nonzero(interior_mask)) == 0:
        return bridged, bridges

    # Estimate mm_per_px from median wall thickness & plan span for physical doorway range
    thicks = [wl.thickness_px for wl in linear_walls if wl.thickness_px >= 4.0]
    med_thick = float(np.median(thicks)) if thicks else 12.0
    xs = [p[0] for wl in linear_walls for p in (wl.start_px, wl.end_px)]
    plan_w_px = max(80.0, max(xs) - min(xs))
    est_mm_per_px = 200.0 / max(4.0, med_thick)
    est_mm_per_px = float(np.clip(est_mm_per_px, 6000.0 / plan_w_px, 22000.0 / plan_w_px))

    min_gap_px = max(8.0, 450.0 / est_mm_per_px)
    max_gap_px = min(plan_w_px * 0.22, 1450.0 / est_mm_per_px)
    touch_tol = max(10.0, med_thick * 1.35)
    divider_thick = max(5, int(round(med_thick * 0.55)))

    # Collect free wall endpoints (or endpoints touching only a short door-jamb stub <= 2.8 * thick)
    # with outward unit direction vectors.
    short_jamb_max = max(28.0, med_thick * 2.8)
    free_ends: list[tuple[str, tuple[float, float], tuple[float, float]]] = []
    for idx, wl in enumerate(linear_walls):
        dx = wl.end_px[0] - wl.start_px[0]
        dy = wl.end_px[1] - wl.start_px[1]
        wlen = float(np.hypot(dx, dy))
        if wlen < max(10.0, med_thick * 0.8):
            continue
        ux, uy = dx / wlen, dy / wlen
        for pt, out_dir in ((wl.start_px, (-ux, -uy)), (wl.end_px, (ux, uy))):
            touches_long_wall = False
            for j, other in enumerate(linear_walls):
                if j == idx:
                    continue
                if _point_to_segment_dist(pt, other.start_px, other.end_px) <= touch_tol:
                    olen = float(
                        np.hypot(
                            other.end_px[0] - other.start_px[0],
                            other.end_px[1] - other.start_px[1],
                        )
                    )
                    if olen > short_jamb_max:
                        touches_long_wall = True
                        break
            if not touches_long_wall:
                free_ends.append((wl.id, pt, out_dir))

    def _is_interior_mid(p1: tuple[float, float], p2: tuple[float, float]) -> bool:
        mx = int(round((p1[0] + p2[0]) / 2.0))
        my = int(round((p1[1] + p2[1]) / 2.0))
        if 0 <= mx < w and 0 <= my < h and interior_mask[my, mx] > 0:
            return True
        # Check a small 5x5 neighborhood around midpoint
        x0, x1 = max(0, mx - 4), min(w, mx + 5)
        y0, y1 = max(0, my - 4), min(h, my + 5)
        return bool(np.any(interior_mask[y0:y1, x0:x1] > 0))

    # Case A: Collinear opposing free endpoints (e.g. door opening in the middle of a partition wall)
    bridged_indices: set[int] = set()
    perp_tol = max(10.0, med_thick * 1.6)
    for i in range(len(free_ends)):
        if i in bridged_indices:
            continue
        _wid_a, pa, da = free_ends[i]
        best_j = -1
        best_dist = max_gap_px
        for j in range(i + 1, len(free_ends)):
            if j in bridged_indices:
                continue
            _wid_b, pb, db = free_ends[j]
            # Must point roughly opposite to each other (facing each other)
            if da[0] * db[0] + da[1] * db[1] > -0.85:
                continue
            vx, vy = pb[0] - pa[0], pb[1] - pa[1]
            along = vx * da[0] + vy * da[1]
            if along < min_gap_px or along > best_dist:
                continue
            perp = abs(vx * (-da[1]) + vy * da[0])
            if perp > perp_tol:
                continue
            if _is_interior_mid(pa, pb):
                best_dist = along
                best_j = j
        if best_j >= 0:
            wid_b, pb, _db = free_ends[best_j]
            cv2.line(
                bridged,
                (int(round(pa[0])), int(round(pa[1]))),
                (int(round(pb[0])), int(round(pb[1]))),
                255,
                divider_thick,
            )
            bridges.append(
                VirtualDoorBridge(
                    start_px=pa,
                    end_px=pb,
                    source_wall_id=_wid_a,
                    target_wall_id=wid_b,
                    gap_px=float(np.hypot(pb[0] - pa[0], pb[1] - pa[1])),
                )
            )
            bridged_indices.add(i)
            bridged_indices.add(best_j)

    # Case B: Free endpoint ray-casting forward into a perpendicular wall (T-doorway)
    for i, (_wid, pt, dvec) in enumerate(free_ends):
        if i in bridged_indices:
            continue
        ux, uy = dvec
        hit_pt: tuple[float, float] | None = None
        start_step = max(6, int(round(med_thick * 0.7)))
        max_step = int(round(max_gap_px))
        seen_white = False
        for step in range(start_step, max_step + 1):
            rx = int(round(pt[0] + ux * step))
            ry = int(round(pt[1] + uy * step))
            if rx < 0 or rx >= w or ry < 0 or ry >= h:
                break
            if bridged[ry, rx] == 0:
                seen_white = True
            elif seen_white and step >= min_gap_px:
                hit_pt = (float(rx), float(ry))
                break
            elif seen_white and step < min_gap_px:
                # Very narrow slit (< min_gap_px), still seal if interior
                hit_pt = (float(rx), float(ry))
                break
        if hit_pt is not None and _is_interior_mid(pt, hit_pt):
            # Snap hit_pt onto the centerline of the perpendicular wall it strikes (if any)
            snapped_hit = hit_pt
            hit_wall_id: str | None = None
            best_hit_d = touch_tol * 1.4
            for wl in linear_walls:
                if wl.id == _wid:
                    continue
                d_wl = _point_to_segment_dist(hit_pt, wl.start_px, wl.end_px)
                if d_wl <= best_hit_d:
                    # Intersect ray (pt + s*dvec) with wl line
                    wvx = wl.end_px[0] - wl.start_px[0]
                    wvy = wl.end_px[1] - wl.start_px[1]
                    wlen = float(np.hypot(wvx, wvy))
                    if wlen < 4.0:
                        continue
                    denom = ux * (wvy / wlen) - uy * (wvx / wlen)
                    if abs(denom) > 0.35:
                        rx0 = wl.start_px[0] - pt[0]
                        ry0 = wl.start_px[1] - pt[1]
                        s_ray = (rx0 * (wvy / wlen) - ry0 * (wvx / wlen)) / denom
                        if min_gap_px * 0.8 <= s_ray <= max_gap_px * 1.15:
                            best_hit_d = d_wl
                            snapped_hit = (pt[0] + ux * s_ray, pt[1] + uy * s_ray)
                            hit_wall_id = wl.id
            cv2.line(
                bridged,
                (int(round(pt[0])), int(round(pt[1]))),
                (int(round(snapped_hit[0])), int(round(snapped_hit[1]))),
                255,
                divider_thick,
            )
            gap_len = float(np.hypot(snapped_hit[0] - pt[0], snapped_hit[1] - pt[1]))
            if gap_len >= min_gap_px:
                bridges.append(
                    VirtualDoorBridge(
                        start_px=pt,
                        end_px=snapped_hit,
                        source_wall_id=_wid,
                        target_wall_id=hit_wall_id,
                        gap_px=gap_len,
                    )
                )
            bridged_indices.add(i)

    return bridged, bridges


def _extract_closed_rooms(
    masks: SemanticColorMasks,
    walls: list[PixelWall],
) -> tuple[list[PixelRoom], list[VirtualDoorBridge]]:
    """Generate 100% closed valid Shapely room polygons via Flood Fill over walls + openings + doorway bridges."""
    h, w = masks.black.shape
    total_px = float(max(1, h * w))
    enclosure = cv2.bitwise_or(
        cv2.bitwise_or(masks.black, masks.blue),
        cv2.bitwise_or(masks.red, masks.green),
    )
    enclosure_sealed = cv2.dilate(enclosure, np.ones((5, 5), np.uint8), iterations=1)
    enclosure_for_rooms, virtual_bridges = _bridge_interior_doorway_gaps(enclosure_sealed, walls)
    inv = cv2.bitwise_not(enclosure_for_rooms)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(inv, connectivity=4)

    rooms: list[PixelRoom] = []
    min_area = total_px * 0.0025
    room_idx = 1

    wall_lines = [
        (wall, LineString([wall.start_px, wall.end_px]))
        for wall in walls
        if wall.structural_role != "column"
    ]

    for i in range(1, num_labels):
        x, y, bw, bh, area = [int(v) for v in stats[i]]
        if x <= 0 or y <= 0 or (x + bw) >= w or (y + bh) >= h:
            continue
        if area < min_area:
            continue

        comp = (labels == i).astype(np.uint8) * 255
        contours, _ = cv2.findContours(comp, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if not contours:
            continue
        cnt = max(contours, key=cv2.contourArea)
        if len(cnt) < 3:
            continue
        raw_pts = [(float(p[0][0]), float(p[0][1])) for p in cnt]
        poly = Polygon(raw_pts)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty:
            continue
        if poly.geom_type == "MultiPolygon":
            poly = max(poly.geoms, key=lambda g: g.area)
        poly = poly.simplify(2.5, preserve_topology=True)
        if poly.is_empty or poly.area < min_area:
            continue

        coords = [(float(px), float(py)) for px, py in poly.exterior.coords[:-1]]
        if len(coords) < 3:
            continue

        wall_ids: list[str] = []
        boundary = poly.boundary
        for wall, line in wall_lines:
            tol = max(14.0, wall.thickness_px * 1.8)
            if boundary.distance(line) <= tol:
                wall_ids.append(wall.id)

        rooms.append(
            PixelRoom(
                id=f"R{room_idx}",
                polygon_px=coords,
                shapely_poly=poly,
                area_px=float(poly.area),
                wall_ids=wall_ids,
            )
        )
        room_idx += 1

    return rooms, virtual_bridges


def vectorize_aligned_semantic_map(aligned_sem_bgr: np.ndarray) -> VectorizeRawResult:
    """Run the 5-step deterministic CV vectorization pipeline on an aligned 5-color map."""
    raw_masks = segment_5color_masks(aligned_sem_bgr)
    masks = _clean_masks(raw_masks)

    other_walls = cv2.bitwise_or(masks.blue, cv2.bitwise_or(masks.red, masks.green))
    black_wall_mask, columns = _extract_isolated_columns(masks.black, other_walls)
    linear_walls = _extract_walls_from_masks(black_wall_mask, masks.blue, masks.red, masks.green)

    # Re-number columns after walls cleanly
    all_walls = list(linear_walls)
    for idx, col in enumerate(columns, start=len(linear_walls) + 1):
        col.id = f"W{idx}"
        all_walls.append(col)

    openings = _project_openings_onto_walls(masks.red, masks.green, all_walls)
    mep_items = _extract_mep_items(masks.yellow)
    rooms, virtual_bridges = _extract_closed_rooms(masks, all_walls)

    # Compute plan bounds from extracted walls (fallback to structure mask bbox)
    if all_walls:
        xs = [p[0] for w in all_walls for p in (w.start_px, w.end_px)]
        ys = [p[1] for w in all_walls for p in (w.start_px, w.end_px)]
        bounds = (min(xs), min(ys), max(xs), max(ys))
    else:
        ys_nz, xs_nz = np.where(masks.structure > 0)
        if xs_nz.size > 0:
            bounds = (float(xs_nz.min()), float(ys_nz.min()), float(xs_nz.max()), float(ys_nz.max()))
        else:
            h, w = aligned_sem_bgr.shape[:2]
            bounds = (0.0, 0.0, float(w), float(h))

    return VectorizeRawResult(
        masks=masks,
        walls=all_walls,
        openings=openings,
        mep_items=mep_items,
        rooms=rooms,
        plan_bounds_px=bounds,
        virtual_bridges=virtual_bridges,
    )
