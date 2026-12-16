from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from .profiles import FloorplanProfile, get_floorplan_profile
from .schemas import QualityGateResult


@dataclass
class SemanticColorMasks:
    white: np.ndarray
    black: np.ndarray
    blue: np.ndarray
    red: np.ndarray
    green: np.ndarray
    yellow: np.ndarray
    structure: np.ndarray
    noise_strict: np.ndarray


def segment_5color_masks(bgr: np.ndarray) -> SemanticColorMasks:
    """
    Slice the 5 orthogonal semantic colors safely in HSV space, discarding anti-aliased
    transition hues (magenta between red+blue, cyan between blue+green, dark olive between red+green, gray).
    """
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    h_ch = hsv[:, :, 0]
    s_ch = hsv[:, :, 1]
    v_ch = hsv[:, :, 2]

    white = (s_ch <= 35) & (v_ch >= 220)
    # Pure black structural walls/columns: low brightness and low-to-moderate saturation
    black = (v_ch <= 60) & (s_ch <= 150)

    high_sat = (s_ch >= 90) & (v_ch >= 90)
    red = high_sat & ((h_ch <= 15) | (h_ch >= 165))
    # Yellow strictly requires high Value (>= 200) to block dark olive transitions from red+green
    yellow = (h_ch >= 22) & (h_ch <= 38) & (s_ch >= 90) & (v_ch >= 200)
    green = high_sat & (h_ch >= 45) & (h_ch <= 80)
    blue = high_sat & (h_ch >= 100) & (h_ch <= 135)

    # Disjoint priority order
    blue = blue & ~black
    red = red & ~black & ~blue
    green = green & ~black & ~blue & ~red
    yellow = yellow & ~black & ~blue & ~red & ~green

    structure = black | blue | red | green | yellow

    # Ignore 1px anti-aliasing halo immediately bordering valid semantic regions when computing noise ratio
    struct_u8 = structure.astype(np.uint8) * 255
    halo = cv2.dilate(struct_u8, np.ones((3, 3), np.uint8), iterations=1) > 0
    noise_strict = (~white) & (~halo)

    return SemanticColorMasks(
        white=white.astype(np.uint8) * 255,
        black=black.astype(np.uint8) * 255,
        blue=blue.astype(np.uint8) * 255,
        red=red.astype(np.uint8) * 255,
        green=green.astype(np.uint8) * 255,
        yellow=yellow.astype(np.uint8) * 255,
        structure=struct_u8,
        noise_strict=noise_strict.astype(np.uint8) * 255,
    )


def evaluate_quality_gate(
    bgr: np.ndarray,
    profile: FloorplanProfile | None = None,
) -> QualityGateResult:
    """Run 4 millisecond-level quality checks on the 5-color semantic output."""
    prof = profile or get_floorplan_profile("cad")
    h, w = bgr.shape[:2]
    total_px = float(max(1, h * w))
    masks = segment_5color_masks(bgr)

    structure_px = int(np.count_nonzero(masks.structure))
    structure_ratio = structure_px / total_px

    noise_px = int(np.count_nonzero(masks.noise_strict))
    noise_color_ratio = noise_px / total_px

    wall_px = int(np.count_nonzero(masks.black)) + int(np.count_nonzero(masks.blue))
    opening_px = int(np.count_nonzero(masks.red)) + int(np.count_nonzero(masks.green))
    wall_vs_opening_ok = wall_px > opening_px and wall_px > 0

    # Check closed interior room ratio via Flood Fill on slightly dilated walls+openings
    enclosure = cv2.bitwise_or(
        cv2.bitwise_or(masks.black, masks.blue),
        cv2.bitwise_or(masks.red, masks.green),
    )
    enclosure_closed = cv2.dilate(enclosure, np.ones((5, 5), np.uint8), iterations=1)
    bg_inv = cv2.bitwise_not(enclosure_closed)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(bg_inv, connectivity=4)

    closed_room_count = 0
    min_room_area = total_px * prof.min_closed_room_area_ratio
    for label_id in range(1, num_labels):
        x, y, bw, bh, area = [int(v) for v in stats[label_id]]
        touches_border = x <= 0 or y <= 0 or (x + bw) >= w or (y + bh) >= h
        if touches_border:
            continue
        if area >= min_room_area:
            closed_room_count += 1

    reasons: list[str] = []
    if structure_ratio < prof.min_structure_ratio:
        reasons.append(
            f"有效结构像素过少（占比 {structure_ratio:.1%} < {prof.min_structure_ratio:.1%}），疑似输出空白或漏绘墙体"
        )
    elif structure_ratio > prof.max_structure_ratio:
        reasons.append(
            f"结构像素占比过高（{structure_ratio:.1%} > {prof.max_structure_ratio:.1%}），疑似未清除地板纹理或大面积色块"
        )

    if noise_color_ratio >= prof.max_noise_color_ratio:
        reasons.append(
            f"非 5 色规范杂色占比过高（{noise_color_ratio:.1%} >= {prof.max_noise_color_ratio:.1%}），疑似存在阴影、渐变或残余图案"
        )

    if not wall_vs_opening_ok:
        reasons.append("有效墙体（黑+蓝）像素少于门窗（红+绿）像素，结构比例异常")

    if closed_room_count < 1:
        reasons.append(
            f"未检测到面积 >= {prof.min_closed_room_area_ratio:.1%} 画布的闭合内部房间，疑似外墙缺口或结构严重失真"
        )

    return QualityGateResult(
        passed=len(reasons) == 0,
        structure_ratio=round(structure_ratio, 4),
        closed_room_count=closed_room_count,
        wall_vs_opening_ok=wall_vs_opening_ok,
        noise_color_ratio=round(noise_color_ratio, 4),
        reasons=reasons,
    )


def align_semantic_to_normalized(
    norm_bgr: np.ndarray,
    sem_bgr: np.ndarray,
) -> tuple[np.ndarray, list[float]]:
    """
    Compute affine registration between normalized original floorplan and generated semantic map,
    then warp semantic_bgr back into normalized_bgr coordinates using INTER_NEAREST to prevent
    secondary anti-aliasing color bleed.
    """
    target_h, target_w = norm_bgr.shape[:2]
    if sem_bgr.shape[:2] != (target_h, target_w):
        sem_resized = cv2.resize(sem_bgr, (target_w, target_h), interpolation=cv2.INTER_NEAREST)
    else:
        sem_resized = sem_bgr

    identity = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0]

    # Downsample to 512px long edge for fast and robust ECC alignment
    long_edge = max(target_h, target_w)
    ds_scale = min(1.0, 512.0 / float(max(1, long_edge)))
    sw = max(32, int(round(target_w * ds_scale)))
    sh = max(32, int(round(target_h * ds_scale)))

    norm_small = cv2.resize(norm_bgr, (sw, sh), interpolation=cv2.INTER_AREA)
    sem_small = cv2.resize(sem_resized, (sw, sh), interpolation=cv2.INTER_NEAREST)

    norm_gray = cv2.cvtColor(norm_small, cv2.COLOR_BGR2GRAY)
    norm_edges = cv2.Canny(norm_gray, 50, 150)
    norm_dark = (norm_gray < 110).astype(np.uint8) * 180
    template = cv2.GaussianBlur(cv2.max(norm_edges, norm_dark), (5, 5), 1.2).astype(np.float32)

    sem_masks = segment_5color_masks(sem_small)
    sem_struct = cv2.bitwise_or(sem_masks.black, sem_masks.blue)
    sem_struct = cv2.bitwise_or(sem_struct, cv2.bitwise_or(sem_masks.red, sem_masks.green))
    sem_edges = cv2.Canny(sem_struct, 50, 150)
    moving = cv2.GaussianBlur(cv2.max(sem_struct, sem_edges), (5, 5), 1.2).astype(np.float32)

    if float(np.max(template)) < 1.0 or float(np.max(moving)) < 1.0:
        return sem_resized, identity

    criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 150, 1e-4)
    warp_euclid = np.eye(2, 3, dtype=np.float32)
    try:
        _, warp_euclid = cv2.findTransformECC(
            template, moving, warp_euclid, cv2.MOTION_EUCLIDEAN, criteria, None, 3
        )
    except cv2.error:
        return sem_resized, identity

    warp_affine = warp_euclid.copy()
    try:
        _, warp_affine = cv2.findTransformECC(
            template, moving, warp_affine, cv2.MOTION_AFFINE, criteria, None, 3
        )
    except cv2.error:
        warp_affine = warp_euclid

    # Validate transform sanity before applying (avoid runaway scale/rotation/translation)
    a, b, tx_s = float(warp_affine[0, 0]), float(warp_affine[0, 1]), float(warp_affine[0, 2])
    c, d, ty_s = float(warp_affine[1, 0]), float(warp_affine[1, 1]), float(warp_affine[1, 2])
    sx = float(np.hypot(a, c))
    sy = float(np.hypot(b, d))
    rot_deg = abs(float(np.degrees(np.arctan2(c, a))))
    if not (0.90 <= sx <= 1.10 and 0.90 <= sy <= 1.10 and rot_deg <= 6.0):
        return sem_resized, identity

    tx = tx_s / ds_scale
    ty = ty_s / ds_scale
    if abs(tx) > target_w * 0.08 or abs(ty) > target_h * 0.08:
        return sem_resized, identity

    full_warp = np.array([[a, b, tx], [c, d, ty]], dtype=np.float32)
    aligned = cv2.warpAffine(
        sem_resized,
        full_warp,
        (target_w, target_h),
        flags=cv2.INTER_NEAREST | cv2.WARP_INVERSE_MAP,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )

    matrix_list = [round(float(v), 6) for v in [a, b, tx, c, d, ty]]
    return aligned, matrix_list
