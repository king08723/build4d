from __future__ import annotations

import base64
import io

import cv2
import numpy as np
from PIL import Image, ImageOps

from .profiles import get_floorplan_profile
from .schemas import ClassificationSignals, PreprocessResponse, SourceType

MAX_LONG_EDGE_PX = 2048


def decode_base64_to_bgr(image_base64: str, apply_exif: bool = False) -> np.ndarray:
    """Decode base64 image string to OpenCV BGR uint8 array, compositing transparency over white."""
    clean = image_base64.split(",", 1)[-1].strip()
    raw = base64.b64decode(clean)
    pil_img = Image.open(io.BytesIO(raw))
    if apply_exif:
        pil_img = ImageOps.exif_transpose(pil_img)

    if pil_img.mode in ("RGBA", "LA") or (pil_img.mode == "P" and "transparency" in pil_img.info):
        rgba = pil_img.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        pil_img = Image.alpha_composite(bg, rgba).convert("RGB")
    else:
        pil_img = pil_img.convert("RGB")

    rgb = np.array(pil_img, dtype=np.uint8)
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)


def encode_bgr_to_png_base64(bgr: np.ndarray) -> str:
    """Encode BGR image as lossless PNG base64."""
    ok, buf = cv2.imencode(".png", bgr, [cv2.IMWRITE_PNG_COMPRESSION, 3])
    if not ok:
        raise ValueError("Failed to encode image as PNG")
    return base64.b64encode(buf.tobytes()).decode("ascii")


def encode_bgr_to_preview_base64(bgr: np.ndarray, max_edge: int = 1280) -> str:
    """Encode a lightweight preview PNG/JPEG base64 capped at max_edge."""
    h, w = bgr.shape[:2]
    long_edge = max(h, w)
    target = bgr
    if long_edge > max_edge:
        scale = max_edge / float(long_edge)
        target = cv2.resize(
            bgr,
            (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
            interpolation=cv2.INTER_NEAREST,
        )
    ok, buf = cv2.imencode(".png", target, [cv2.IMWRITE_PNG_COMPRESSION, 6])
    if not ok:
        raise ValueError("Failed to encode preview image")
    return base64.b64encode(buf.tobytes()).decode("ascii")


def classify_source_type_with_signals(
    bgr: np.ndarray,
) -> tuple[SourceType, str, ClassificationSignals]:
    """
    Explainably classify floorplan input as cad, marketing_color, photo, or sketch,
    returning diagnostic signals and a human-readable reason.
    """
    h, w = bgr.shape[:2]
    sample_w = min(w, 512)
    sample_h = max(1, int(round(h * (sample_w / max(1, w)))))
    small = cv2.resize(bgr, (sample_w, sample_h), interpolation=cv2.INTER_AREA)

    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)

    total = float(gray.size)
    high_sat_ratio = float(np.count_nonzero((hsv[:, :, 1] > 45) & (hsv[:, :, 2] > 40))) / total
    white_bg_ratio = float(np.count_nonzero(gray >= 232)) / total
    dark_bg_ratio = float(np.count_nonzero(gray <= 55)) / total
    mid_tone_ratio = float(np.count_nonzero((gray >= 95) & (gray <= 215))) / total

    # Flat mid-tone regions (rendered floor fills or photographed paper background)
    edges = cv2.Canny(gray, 50, 150)
    edge_dil = cv2.dilate(edges, np.ones((3, 3), np.uint8), iterations=1) > 0
    flat_mid_ratio = float(np.count_nonzero((gray >= 120) & (gray <= 230) & (~edge_dil))) / total

    # Estimate background illumination non-uniformity across quadrants excluding dark ink
    half_h, half_w = max(1, sample_h // 2), max(1, sample_w // 2)
    quads = [
        gray[:half_h, :half_w],
        gray[:half_h, half_w:],
        gray[half_h:, :half_w],
        gray[half_h:, half_w:],
    ]
    quad_means = []
    for q in quads:
        bg_px = q[q >= 100]
        quad_means.append(float(np.mean(bg_px)) if bg_px.size > 0 else float(np.mean(q)))
    lighting_range = max(quad_means) - min(quad_means)

    border_px = np.concatenate([gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]])
    border_white_ratio = float(np.mean(border_px >= 232)) if border_px.size > 0 else 0.0

    is_dark_bg = dark_bg_ratio >= 0.55 and flat_mid_ratio < 0.15
    signals = ClassificationSignals(
        high_sat_ratio=round(high_sat_ratio, 4),
        white_bg_ratio=round(white_bg_ratio, 4),
        dark_bg_ratio=round(dark_bg_ratio, 4),
        mid_tone_ratio=round(mid_tone_ratio, 4),
        flat_mid_ratio=round(flat_mid_ratio, 4),
        lighting_range=round(lighting_range, 2),
        border_white_ratio=round(border_white_ratio, 4),
        is_dark_background=is_dark_bg,
    )

    if is_dark_bg:
        return (
            "cad",
            f"dark_cad_canvas(dark_bg={dark_bg_ratio:.2f}, flat_mid={flat_mid_ratio:.2f})",
            signals,
        )

    if (
        white_bg_ratio >= 0.72
        and flat_mid_ratio < 0.08
        and high_sat_ratio < 0.06
        and lighting_range < 20.0
    ):
        return (
            "cad",
            f"clean_white_linework(white_bg={white_bg_ratio:.2f}, flat_mid={flat_mid_ratio:.2f})",
            signals,
        )

    if (
        flat_mid_ratio >= 0.68
        and white_bg_ratio < 0.15
        and high_sat_ratio < 0.025
        and dark_bg_ratio < 0.10
    ):
        return (
            "sketch",
            f"paper_sketch(flat_mid={flat_mid_ratio:.2f}, white_bg={white_bg_ratio:.2f}, sat={high_sat_ratio:.3f})",
            signals,
        )

    if (high_sat_ratio >= 0.08 and dark_bg_ratio < 0.15) or (
        flat_mid_ratio >= 0.14
        and lighting_range < 15.0
        and dark_bg_ratio < 0.10
        and (white_bg_ratio >= 0.45 or high_sat_ratio >= 0.025)
        and (border_white_ratio >= 0.75 or high_sat_ratio >= 0.025)
    ):
        return (
            "marketing_color",
            f"rendered_color_or_shaded_plan(sat={high_sat_ratio:.3f}, flat_mid={flat_mid_ratio:.2f}, lr={lighting_range:.1f})",
            signals,
        )

    if (
        lighting_range >= 24.0
        or dark_bg_ratio >= 0.15
        or (white_bg_ratio < 0.65 and flat_mid_ratio >= 0.18 and border_white_ratio < 0.75)
    ):
        return (
            "photo",
            f"camera_photo(lr={lighting_range:.1f}, dark_bg={dark_bg_ratio:.2f}, border_white={border_white_ratio:.2f})",
            signals,
        )

    if mid_tone_ratio >= 0.18:
        return (
            "sketch",
            f"fallback_midtone_sketch(mid_tone={mid_tone_ratio:.2f})",
            signals,
        )

    return (
        "cad",
        f"fallback_cad(white_bg={white_bg_ratio:.2f})",
        signals,
    )


def classify_source_type(bgr: np.ndarray) -> SourceType:
    """Backward-compatible wrapper returning only the classified SourceType."""
    source_type, _reason, _signals = classify_source_type_with_signals(bgr)
    return source_type


def normalize_dark_cad_background(bgr: np.ndarray) -> np.ndarray:
    """
    Convert high-confidence dark-background AutoCAD screenshots into a clean white-background
    grayscale line drawing. Avoiding RGB bitwise inversion prevents arbitrary CAD layer colors
    (e.g. yellow dimension chains) from turning into semantic #0000FF/#FF0000/#00FF00 hues.
    """
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    # Use Value channel so saturated dark-mode CAD lines (yellow, cyan, green, red) retain full brightness
    val = hsv[:, :, 2]
    inv = 255 - val
    # Snap near-white inverted background (dark slate canvas) to pure white
    inv = np.where(inv >= 200, 255, inv).astype(np.uint8)
    # Gently stretch remaining dark ink contrast so thin CAD lines stay crisp
    dark_mask = inv < 200
    if np.any(dark_mask):
        scaled = np.clip((inv.astype(np.float32) * 0.85), 0, 255).astype(np.uint8)
        inv = np.where(dark_mask, scaled, inv)
    return cv2.cvtColor(inv, cv2.COLOR_GRAY2BGR)


def trim_dark_borders(bgr: np.ndarray) -> np.ndarray:
    """Trim uniform dark outer camera/scan borders without cropping interior floorplan ink."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape[:2]
    if h < 120 or w < 120:
        return bgr

    # Dark border rows/cols have very low median brightness and low variance
    row_dark = np.mean(gray < 35, axis=1) > 0.90
    col_dark = np.mean(gray < 35, axis=0) > 0.90

    top = 0
    while top < h // 5 and row_dark[top]:
        top += 1
    bottom = h
    while bottom > h - h // 5 and row_dark[bottom - 1]:
        bottom -= 1
    left = 0
    while left < w // 5 and col_dark[left]:
        left += 1
    right = w
    while right > w - w // 5 and col_dark[right - 1]:
        right -= 1

    if right - left < int(w * 0.6) or bottom - top < int(h * 0.6):
        return bgr
    if top == 0 and left == 0 and bottom == h and right == w:
        return bgr
    return bgr[top:bottom, left:right]


def estimate_and_deskew(
    bgr: np.ndarray,
    max_skew_deg: float = 12.0,
) -> tuple[np.ndarray, float]:
    """Detect dominant line skew in [-max_skew_deg, +max_skew_deg] degrees and deskew with white background fill."""
    h, w = bgr.shape[:2]
    scale = min(1.0, 1024.0 / float(max(h, w)))
    small = (
        cv2.resize(bgr, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
        if scale < 1.0
        else bgr
    )
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(gray, 60, 160, apertureSize=3)
    min_len = max(30, int(min(small.shape[:2]) * 0.08))
    lines = cv2.HoughLinesP(edges, 1, np.pi / 720.0, threshold=60, minLineLength=min_len, maxLineGap=10)
    if lines is None or len(lines) < 4:
        return bgr, 0.0

    # Fold angles modulo 90 deg into [-45, 45) weighted by segment length
    bins = np.zeros(180, dtype=np.float64)  # 0.5 deg per bin over [-45, 45)
    for line in np.asarray(lines).reshape(-1, 4):
        x1, y1, x2, y2 = float(line[0]), float(line[1]), float(line[2]), float(line[3])
        length = float(np.hypot(x2 - x1, y2 - y1))
        if length < min_len:
            continue
        ang = float(np.degrees(np.arctan2(y2 - y1, x2 - x1)))
        # Reduce modulo 90 to [-45, 45)
        mod90 = ((ang + 45.0) % 90.0) - 45.0
        if abs(mod90) <= max_skew_deg:
            idx = int(np.clip(round((mod90 + 45.0) * 2.0), 0, 179))
            bins[idx] += length

    total_weight = float(np.sum(bins))
    if total_weight <= 0:
        return bgr, 0.0

    # Smooth across +-1.0 deg (5 half-degree bins) so hand-drawn / photographed line wobble
    # consolidates cleanly into a single dominant orientation peak.
    kernel = np.array([0.5, 0.85, 1.0, 0.85, 0.5], dtype=np.float64)
    smoothed = np.convolve(bins, kernel, mode="same")
    peak_idx = int(np.argmax(smoothed))
    lo = max(0, peak_idx - 2)
    hi = min(len(bins), peak_idx + 3)
    peak_band_weight = float(np.sum(bins[lo:hi]))
    if peak_band_weight / total_weight < 0.25:
        return bgr, 0.0

    # Weighted centroid within the +-1.0 deg peak band for sub-degree accuracy
    band_indices = np.arange(lo, hi, dtype=np.float64)
    band_weights = bins[lo:hi]
    centroid_idx = float(np.sum(band_indices * band_weights) / max(1e-6, float(np.sum(band_weights))))
    skew_deg = (centroid_idx / 2.0) - 45.0
    if abs(skew_deg) < 0.4 or abs(skew_deg) > max_skew_deg:
        return bgr, 0.0

    center = (w / 2.0, h / 2.0)
    rot_mat = cv2.getRotationMatrix2D(center, skew_deg, 1.0)
    cos_v = abs(rot_mat[0, 0])
    sin_v = abs(rot_mat[0, 1])
    new_w = int(np.ceil(h * sin_v + w * cos_v))
    new_h = int(np.ceil(h * cos_v + w * sin_v))
    rot_mat[0, 2] += (new_w / 2.0) - center[0]
    rot_mat[1, 2] += (new_h / 2.0) - center[1]

    deskewed = cv2.warpAffine(
        bgr,
        rot_mat,
        (new_w, new_h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )
    return deskewed, round(skew_deg, 2)


def preprocess_floorplan(
    image_base64: str,
    mime_type: str = "image/png",
    source_type_override: SourceType | None = None,
) -> PreprocessResponse:
    """Normalize input floorplan: EXIF fix, explainable classify, dark-CAD normalize, border trim, deskew, cap 2048px."""
    bgr = decode_base64_to_bgr(image_base64, apply_exif=True)
    detected_source_type, reason, signals = classify_source_type_with_signals(bgr)
    effective_source_type: SourceType = source_type_override or detected_source_type
    if source_type_override:
        reason = f"manual_override({source_type_override}; detected={detected_source_type}: {reason})"

    profile = get_floorplan_profile(effective_source_type)
    dark_bg_inverted = False
    working = bgr
    if profile.allow_dark_bg_invert and signals.is_dark_background:
        working = normalize_dark_cad_background(working)
        dark_bg_inverted = True

    trimmed = trim_dark_borders(working)
    deskewed, skew_deg = estimate_and_deskew(trimmed, max_skew_deg=profile.max_deskew_deg)

    h, w = deskewed.shape[:2]
    long_edge = max(h, w)
    scale_ratio = 1.0
    if long_edge > MAX_LONG_EDGE_PX:
        scale_ratio = MAX_LONG_EDGE_PX / float(long_edge)
        new_w = max(1, int(round(w * scale_ratio)))
        new_h = max(1, int(round(h * scale_ratio)))
        normalized = cv2.resize(deskewed, (new_w, new_h), interpolation=cv2.INTER_AREA)
    else:
        normalized = deskewed

    out_h, out_w = normalized.shape[:2]
    return PreprocessResponse(
        normalized_image_base64=encode_bgr_to_png_base64(normalized),
        mime_type="image/png",
        width_px=out_w,
        height_px=out_h,
        scale_ratio=round(scale_ratio, 6),
        skew_angle_deg=skew_deg,
        source_type=effective_source_type,
        detected_source_type=detected_source_type,
        classification_reason=reason,
        classification_signals=signals,
        dark_bg_inverted=dark_bg_inverted,
    )
