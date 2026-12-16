from __future__ import annotations

import asyncio
import re
import time
from functools import lru_cache

import numpy as np

from .preprocess import decode_base64_to_bgr
from .schemas import OcrItem, OcrResponse

AREA_PATTERN = re.compile(r"(\d+(?:\.\d+)?)\s*(?:㎡|m²|m2|平方|平)", re.IGNORECASE)
ROOM_DIMS_PATTERN = re.compile(
    r"(\d+(?:\.\d+)?)\s*[xX×\*]\s*(\d+(?:\.\d+)?)\s*(m|米|mm)?", re.IGNORECASE
)
DIM_MM_PATTERN = re.compile(r"^\s*(\d{3,5})\s*(?:mm)?\s*$", re.IGNORECASE)
WINDOW_CALLOUT_PATTERN = re.compile(
    r"^\s*(?:CK|C)\s*[:：\-]?\s*(\d{3,4})(?:\s*mm)?(?:\s*[,/]?\s*LD\s*[:：\-]?\s*\d{2,4})?\s*$",
    re.IGNORECASE,
)

ROOM_KEYWORDS: list[tuple[str, str]] = [
    ("主卧", "bedroom"),
    ("次卧", "bedroom"),
    ("客卧", "bedroom"),
    ("儿童房", "bedroom"),
    ("老人房", "bedroom"),
    ("卧室", "bedroom"),
    ("客餐厅", "ldk"),
    ("客厅", "living"),
    ("起居室", "living"),
    ("餐厅", "dining"),
    ("厨房", "kitchen"),
    ("主卫", "bathroom"),
    ("客卫", "bathroom"),
    ("公卫", "bathroom"),
    ("卫生间", "bathroom"),
    ("洗手间", "bathroom"),
    ("浴室", "bathroom"),
    ("生活阳台", "balcony"),
    ("阳台", "balcony"),
    ("露台", "balcony"),
    ("玄关", "entry"),
    ("门厅", "entry"),
    ("入户", "entry"),
    ("过道", "corridor"),
    ("走廊", "corridor"),
    ("书房", "study"),
    ("衣帽间", "storage"),
    ("储藏间", "storage"),
    ("储物间", "storage"),
    ("设备间", "storage"),
    ("家政间", "storage"),
]


@lru_cache(maxsize=1)
def get_rapidocr_engine():
    """Lazily initialize singleton RapidOCR ONNX engine."""
    from rapidocr_onnxruntime import RapidOCR

    return RapidOCR()


def parse_ocr_text(raw_text: str) -> tuple[str, float | None, list[float] | None, str | None]:
    """Classify OCR text into room_name, area_sqm, room_dims, dimension_mm, or other."""
    text = raw_text.strip()
    if not text:
        return "other", None, None, None

    area_m = AREA_PATTERN.search(text)
    if area_m:
        val = float(area_m.group(1))
        if 1.0 <= val <= 300.0:
            return "area_sqm", val, None, None

    dims_m = ROOM_DIMS_PATTERN.search(text)
    if dims_m:
        d1 = float(dims_m.group(1))
        d2 = float(dims_m.group(2))
        unit = (dims_m.group(3) or "").lower()
        if unit == "mm" or (d1 >= 500 and d2 >= 500):
            d1_m, d2_m = d1 / 1000.0, d2 / 1000.0
        else:
            d1_m, d2_m = d1, d2
        if 0.6 <= d1_m <= 25.0 and 0.6 <= d2_m <= 25.0:
            return "room_dims", None, [round(d1_m, 3), round(d2_m, 3)], None

    for kw, rtype in ROOM_KEYWORDS:
        if kw in text:
            return "room_name", None, None, rtype

    win_m = WINDOW_CALLOUT_PATTERN.match(text)
    if win_m:
        val = float(win_m.group(1))
        if 400 <= val <= 8000:
            return "dimension_mm", val, None, None

    mm_m = DIM_MM_PATTERN.match(text)
    if mm_m:
        val = float(mm_m.group(1))
        if 600 <= val <= 20000:
            return "dimension_mm", val, None, None

    return "other", None, None, None


def _run_ocr_sync(bgr: np.ndarray) -> list[OcrItem]:
    engine = get_rapidocr_engine()
    result, _ = engine(bgr)
    items: list[OcrItem] = []
    if not result:
        return items

    for row in result:
        if len(row) < 3:
            continue
        box, text, conf = row[0], str(row[1]).strip(), float(row[2])
        if not text or conf < 0.35:
            continue
        xs = [float(p[0]) for p in box]
        ys = [float(p[1]) for p in box]
        center_px = (round(sum(xs) / len(xs), 2), round(sum(ys) / len(ys), 2))
        bbox_px = [[round(float(p[0]), 1), round(float(p[1]), 1)] for p in box]
        parsed_kind, numeric_val, dims_m, room_type = parse_ocr_text(text)
        items.append(
            OcrItem(
                text=text,
                confidence=round(conf, 4),
                center_px=center_px,
                bbox_px=bbox_px,
                parsed_kind=parsed_kind,
                numeric_value=numeric_val,
                dims_m=dims_m,
                room_type=room_type,
            )
        )
    return items


async def run_ocr_async(normalized_image_base64: str) -> OcrResponse:
    """Run RapidOCR ONNX on normalized image in a worker thread."""
    t0 = time.perf_counter()
    bgr = decode_base64_to_bgr(normalized_image_base64, apply_exif=False)
    items = await asyncio.to_thread(_run_ocr_sync, bgr)
    elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
    return OcrResponse(items=items, latency_ms=elapsed_ms)
