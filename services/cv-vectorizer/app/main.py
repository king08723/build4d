from __future__ import annotations

import time

from fastapi import FastAPI

from .bim_rules import assemble_bim_topology
from .ocr_engine import run_ocr_async
from .preprocess import (
    decode_base64_to_bgr,
    encode_bgr_to_preview_base64,
    preprocess_floorplan,
)
from .profiles import get_floorplan_profile
from .registration import align_semantic_to_normalized, evaluate_quality_gate
from .schemas import (
    ImageSizePx,
    OcrRequest,
    OcrResponse,
    PreprocessRequest,
    PreprocessResponse,
    VectorizeRequest,
    VectorizeResponse,
)
from .vectorizer import vectorize_aligned_semantic_map

app = FastAPI(
    title="Build4D CV Vectorizer Sidecar",
    version="0.2.0",
    description="Deterministic 5-color floorplan registration, vectorization, RapidOCR, and BIM assembly.",
)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "cv-vectorizer", "version": "0.2.0"}


@app.post("/api/v1/preprocess", response_model=PreprocessResponse)
def api_preprocess(req: PreprocessRequest) -> PreprocessResponse:
    return preprocess_floorplan(
        req.image_base64,
        req.mime_type,
        source_type_override=req.source_type_override,
    )


@app.post("/api/v1/ocr", response_model=OcrResponse)
async def api_ocr(req: OcrRequest) -> OcrResponse:
    return await run_ocr_async(req.normalized_image_base64)


@app.post("/api/v1/vectorize", response_model=VectorizeResponse)
def api_vectorize(req: VectorizeRequest) -> VectorizeResponse:
    t0 = time.perf_counter()
    norm_bgr = decode_base64_to_bgr(req.normalized_image_base64, apply_exif=False)
    sem_bgr = decode_base64_to_bgr(req.semantic_image_base64, apply_exif=False)

    profile = get_floorplan_profile(req.source_type)
    aligned_sem_bgr, align_matrix = align_semantic_to_normalized(norm_bgr, sem_bgr)
    gate = evaluate_quality_gate(aligned_sem_bgr, profile=profile)
    preview_b64 = encode_bgr_to_preview_base64(aligned_sem_bgr, max_edge=1280)

    h, w = norm_bgr.shape[:2]
    if not gate.passed:
        elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
        return VectorizeResponse(
            quality_gate=gate,
            underlay_align_matrix=align_matrix,
            aligned_semantic_preview_base64=preview_b64,
            image_size_px=ImageSizePx(width=w, height=h),
            latency_ms=elapsed_ms,
        )

    raw_vec = vectorize_aligned_semantic_map(aligned_sem_bgr)
    calibration, offset_mm, walls, openings, mep_nodes, rooms = assemble_bim_topology(
        raw_vec,
        req.ocr_items,
        target_total_width_mm=req.target_total_width_mm,
    )

    elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
    return VectorizeResponse(
        quality_gate=gate,
        underlay_align_matrix=align_matrix,
        plan_origin_offset_mm=offset_mm,
        aligned_semantic_preview_base64=preview_b64,
        image_size_px=ImageSizePx(width=w, height=h),
        calibration=calibration,
        walls=walls,
        openings=openings,
        mep_nodes=mep_nodes,
        rooms=rooms,
        latency_ms=elapsed_ms,
    )
