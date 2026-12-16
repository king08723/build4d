import React from 'react';
import {
  HVAC_VENT_META,
  LUMINAIRE_META,
  MEP_POINT_META,
  type BaseStructure,
  type CadLayerId,
  type DesignProposal,
  type ExportSheetId,
  type HvacVentKind,
  type LuminaireKind,
  type Point2D,
  type ProposalMepPointKind,
} from '../../shared/bimSchema';
import { getBlockDefinition } from '../../shared/cadBlocks';
import { snapPointToNearestWall } from '../../lib/mepAutoGenerator';
import type { ProofingTool } from '../../store/useViewportStore';
import type { SnapResult } from '../../lib/snapEngine';
import { ScaleCalibrationOverlay } from './ScaleCalibrationTool';

export interface SnapGuideLine {
  axis: 'x' | 'y';
  pos: number;
}

export interface DragGhostLayerProps {
  interactive: boolean;
  mode: ExportSheetId;
  activeTool: ProofingTool;
  base: BaseStructure;
  activeProposal: DesignProposal | null;
  bounds: { maxX: number; maxY: number };
  marginX: number;
  marginY: number;
  cursorInCanvas: boolean;
  cursorWorld: Point2D;
  snapGuides: SnapGuideLine[];
  snapFurnitureCenter: (
    rawCenter: Point2D,
    width: number,
    depth: number,
    rotDeg: number,
    excludeIndex?: number
  ) => { center: Point2D; guides: SnapGuideLine[] };
  pendingFurnitureBlock: string;
  pendingFurnitureRotation: number;
  pendingMepKind: ProposalMepPointKind;
  pendingHvacKind: HvacVentKind;
  pendingLuminaireKind: LuminaireKind;
  layerColorMap: Record<CadLayerId, string>;
  draftWallStart: Point2D | null;
  draftWallEnd?: Point2D | null;
  draftNumericBuffer?: string;
  geoSnapResult?: SnapResult | null;
  weldedCornerPoints?: Point2D[];
  liveDragHud?: { x: number; y: number; text: string } | null;
  marqueeBox?: { start: Point2D; end: Point2D } | null;
  mmPerPx?: number;
  scaleCalibA: Point2D | null;
  scaleCalibB: Point2D | null;
  focusPoint: Point2D | null;
}

export const DragGhostLayer: React.FC<DragGhostLayerProps> = React.memo(
  ({
    interactive,
    mode,
    activeTool,
    base,
    activeProposal,
    bounds,
    marginX,
    marginY,
    cursorInCanvas,
    cursorWorld,
    snapGuides,
    snapFurnitureCenter,
    pendingFurnitureBlock,
    pendingFurnitureRotation,
    pendingMepKind,
    pendingHvacKind,
    pendingLuminaireKind,
    layerColorMap,
    draftWallStart,
    draftWallEnd = null,
    draftNumericBuffer = '',
    geoSnapResult = null,
    weldedCornerPoints = [],
    liveDragHud = null,
    marqueeBox = null,
    mmPerPx = 12,
    scaleCalibA,
    scaleCalibB,
    focusPoint,
  }) => {
    if (!interactive) return null;
    const uiScale = Math.max(4, Math.min(30, mmPerPx));

    return (
      <g pointerEvents="none">
        {/* Magnetic Alignment Guide Lines */}
        {mode === 'layout' && snapGuides.length > 0 && (
          <g>
            {snapGuides.map((g, idx) =>
              g.axis === 'x' ? (
                <line
                  key={`sg_x_${idx}`}
                  x1={g.pos}
                  y1={-marginY}
                  x2={g.pos}
                  y2={bounds.maxY + marginY}
                  stroke="#38BDF8"
                  strokeWidth={14}
                  strokeDasharray="90 60"
                  opacity={0.85}
                />
              ) : (
                <line
                  key={`sg_y_${idx}`}
                  x1={-marginX}
                  y1={g.pos}
                  x2={bounds.maxX + marginX}
                  y2={g.pos}
                  stroke="#38BDF8"
                  strokeWidth={14}
                  strokeDasharray="90 60"
                  opacity={0.85}
                />
              )
            )}
          </g>
        )}

        {/* Ghost Furniture Placement Preview */}
        {mode === 'layout' &&
          activeTool === 'place_furniture' &&
          activeProposal &&
          cursorInCanvas &&
          (() => {
            const def = getBlockDefinition(pendingFurnitureBlock);
            const { center } = snapFurnitureCenter(
              cursorWorld,
              def.defaultWidth,
              def.defaultDepth,
              pendingFurnitureRotation
            );
            const minDim = Math.min(def.defaultWidth, def.defaultDepth);
            return (
              <g
                transform={`translate(${center[0]}, ${center[1]}) rotate(${pendingFurnitureRotation})`}
                opacity={0.72}
              >
                <rect
                  x={-def.defaultWidth / 2}
                  y={-def.defaultDepth / 2}
                  width={def.defaultWidth}
                  height={def.defaultDepth}
                  fill="rgba(59, 130, 246, 0.16)"
                  stroke="#38BDF8"
                  strokeWidth={22}
                  strokeDasharray="70 45"
                />
                {def.primitives.map((prim, pIdx) => {
                  if (prim.kind === 'rect') {
                    return (
                      <rect
                        key={pIdx}
                        x={prim.x * def.defaultWidth}
                        y={prim.y * def.defaultDepth}
                        width={prim.w * def.defaultWidth}
                        height={prim.h * def.defaultDepth}
                        fill="none"
                        stroke="#38BDF8"
                        strokeWidth={16}
                      />
                    );
                  }
                  if (prim.kind === 'line') {
                    return (
                      <line
                        key={pIdx}
                        x1={prim.x1 * def.defaultWidth}
                        y1={prim.y1 * def.defaultDepth}
                        x2={prim.x2 * def.defaultWidth}
                        y2={prim.y2 * def.defaultDepth}
                        stroke="#38BDF8"
                        strokeWidth={14}
                      />
                    );
                  }
                  if (prim.kind === 'circle') {
                    return (
                      <circle
                        key={pIdx}
                        cx={prim.cx * def.defaultWidth}
                        cy={prim.cy * def.defaultDepth}
                        r={prim.r * minDim}
                        fill="none"
                        stroke="#38BDF8"
                        strokeWidth={14}
                      />
                    );
                  }
                  return null;
                })}
                <text
                  x={0}
                  y={-def.defaultDepth / 2 - 80}
                  textAnchor="middle"
                  fill="#38BDF8"
                  fontSize={130}
                  fontWeight={600}
                >
                  {`${def.label} ${def.defaultWidth}×${def.defaultDepth}`}
                </text>
              </g>
            );
          })()}

        {/* Ghost MEP Point Placement Preview */}
        {mode === 'layout' &&
          activeTool === 'place_mep_point' &&
          activeProposal &&
          cursorInCanvas &&
          (() => {
            const meta = MEP_POINT_META[pendingMepKind];
            const snapRadius = pendingMepKind === 'drain_outlet' ? 120 : 280;
            const { point, snapped } = snapPointToNearestWall(
              cursorWorld,
              base,
              activeProposal,
              snapRadius
            );
            const col =
              meta.system === 'electrical'
                ? layerColorMap['10_MEP_ELEC']
                : layerColorMap['11_MEP_PLUMB'];
            return (
              <g transform={`translate(${point[0]}, ${point[1]})`} opacity={0.85}>
                <circle
                  r={105}
                  fill="none"
                  stroke={col}
                  strokeWidth={20}
                  strokeDasharray={snapped ? undefined : '45 30'}
                />
                <circle r={32} fill={col} />
                <text
                  x={125}
                  y={38}
                  fill={col}
                  fontSize={118}
                  fontWeight={600}
                  fontFamily="JetBrains Mono, Noto Sans SC, monospace"
                >
                  {`${meta.label} H+${meta.defaultElevationMm}${snapped ? ' · 贴墙' : ''}`}
                </text>
              </g>
            );
          })()}

        {/* Ghost HVAC Vent Preview when placing in A-06 */}
        {mode === 'ceiling' &&
          activeTool === 'place_hvac_vent' &&
          cursorInCanvas &&
          (() => {
            const meta = HVAC_VENT_META[pendingHvacKind];
            const gx = Math.round(cursorWorld[0] / 50) * 50;
            const gy = Math.round(cursorWorld[1] / 50) * 50;
            return (
              <g transform={`translate(${gx}, ${gy})`} opacity={0.8}>
                <rect
                  x={-meta.defaultWidthMm / 2}
                  y={-meta.defaultDepthMm / 2}
                  width={meta.defaultWidthMm}
                  height={meta.defaultDepthMm}
                  fill="rgba(251, 191, 36, 0.18)"
                  stroke="#FBBF24"
                  strokeWidth={24}
                  strokeDasharray="60 30"
                />
                <text
                  x={0}
                  y={-meta.defaultDepthMm / 2 - 55}
                  textAnchor="middle"
                  fill="#FBBF24"
                  fontSize={105}
                  fontWeight={600}
                >
                  {meta.label}
                </text>
              </g>
            );
          })()}

        {/* Ghost Luminaire Preview when placing in A-07 */}
        {mode === 'lighting' &&
          activeTool === 'place_luminaire' &&
          cursorInCanvas &&
          (() => {
            const meta = LUMINAIRE_META[pendingLuminaireKind];
            const gx = Math.round(cursorWorld[0] / 50) * 50;
            const gy = Math.round(cursorWorld[1] / 50) * 50;
            return (
              <g transform={`translate(${gx}, ${gy})`} opacity={0.85}>
                {pendingLuminaireKind === 'linear_strip' ? (
                  <line
                    x1={-600}
                    y1={0}
                    x2={600}
                    y2={0}
                    stroke="#FDE047"
                    strokeWidth={34}
                    strokeLinecap="round"
                  />
                ) : (
                  <circle
                    r={110}
                    fill="rgba(253, 224, 71, 0.22)"
                    stroke="#FDE047"
                    strokeWidth={24}
                    strokeDasharray="55 30"
                  />
                )}
                <text x={135} y={40} fill="#FDE047" fontSize={108} fontWeight={600}>
                  {`${meta.label} (${meta.defaultWattSpec})`}
                </text>
              </g>
            );
          })()}

        {/* Active Draft Wall / Beam Preview with Live Dimension & Direct Numeric Input HUD (P1-1 & P1-2) */}
        {draftWallStart && (() => {
          const endPt: Point2D = draftWallEnd ?? [
            Math.abs(cursorWorld[0] - draftWallStart[0]) >=
            Math.abs(cursorWorld[1] - draftWallStart[1])
              ? Math.round(cursorWorld[0] / 100) * 100
              : draftWallStart[0],
            Math.abs(cursorWorld[0] - draftWallStart[0]) >=
            Math.abs(cursorWorld[1] - draftWallStart[1])
              ? draftWallStart[1]
              : Math.round(cursorWorld[1] / 100) * 100,
          ];
          const dx = endPt[0] - draftWallStart[0];
          const dy = endPt[1] - draftWallStart[1];
          const segLen = Math.round(Math.hypot(dx, dy));
          const angleDeg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
          const mx = (draftWallStart[0] + endPt[0]) / 2;
          const my = (draftWallStart[1] + endPt[1]) / 2;
          const hudLabel = draftNumericBuffer
            ? `输入长度: ${draftNumericBuffer} mm ↵`
            : `L ${segLen} mm · ${angleDeg}°`;
          const pillW = Math.max(120, hudLabel.length * 7.8 + 18) * uiScale;
          const pillH = 22 * uiScale;
          return (
            <g>
              <line
                x1={draftWallStart[0]}
                y1={draftWallStart[1]}
                x2={endPt[0]}
                y2={endPt[1]}
                stroke={
                  activeTool === 'draw_beam'
                    ? '#A21CAF'
                    : activeTool === 'draw_new_wall'
                      ? '#EF4444'
                      : '#3B82F6'
                }
                strokeWidth={activeTool === 'draw_beam' ? 240 : 120}
                strokeDasharray={activeTool === 'draw_beam' ? '120 70' : undefined}
                opacity={0.48}
              />
              <circle
                cx={draftWallStart[0]}
                cy={draftWallStart[1]}
                r={5 * uiScale}
                fill="#2563EB"
                stroke="#FFFFFF"
                strokeWidth={1.8 * uiScale}
              />
              <g transform={`translate(${mx}, ${my - 22 * uiScale})`}>
                <rect
                  x={-pillW / 2}
                  y={-pillH / 2}
                  width={pillW}
                  height={pillH}
                  rx={5 * uiScale}
                  fill={draftNumericBuffer ? '#1D4ED8' : '#0F172A'}
                  opacity={0.94}
                />
                <text
                  x={0}
                  y={4 * uiScale}
                  textAnchor="middle"
                  fill="#F8FAFC"
                  fontSize={11 * uiScale}
                  fontWeight={600}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {hudLabel}
                </text>
              </g>
            </g>
          );
        })()}

        {/* P1-1: Unified Geometric Snap Guides & Markers (Endpoint square / Midpoint triangle) */}
        {geoSnapResult && (
          <g>
            {geoSnapResult.guides.map((g, idx) => (
              <line
                key={`geog_${idx}`}
                x1={g.x1}
                y1={g.y1}
                x2={g.x2}
                y2={g.y2}
                stroke="#0EA5E9"
                strokeWidth={1.4 * uiScale}
                strokeDasharray={`${6 * uiScale} ${4 * uiScale}`}
                opacity={0.9}
              />
            ))}
            {geoSnapResult.markerPoint && geoSnapResult.kind === 'endpoint' && (
              <rect
                x={geoSnapResult.markerPoint[0] - 6 * uiScale}
                y={geoSnapResult.markerPoint[1] - 6 * uiScale}
                width={12 * uiScale}
                height={12 * uiScale}
                fill="none"
                stroke="#10B981"
                strokeWidth={2.2 * uiScale}
              />
            )}
            {geoSnapResult.markerPoint && geoSnapResult.kind === 'midpoint' && (
              <polygon
                points={`${geoSnapResult.markerPoint[0]},${geoSnapResult.markerPoint[1] - 7 * uiScale} ${geoSnapResult.markerPoint[0] - 6.5 * uiScale},${geoSnapResult.markerPoint[1] + 5.5 * uiScale} ${geoSnapResult.markerPoint[0] + 6.5 * uiScale},${geoSnapResult.markerPoint[1] + 5.5 * uiScale}`}
                fill="none"
                stroke="#F59E0B"
                strokeWidth={2.2 * uiScale}
              />
            )}
          </g>
        )}

        {/* Spec 1: Welded Corner Junction Rings during Auto-Weld Wall Drag */}
        {weldedCornerPoints.length > 0 && (
          <g>
            {weldedCornerPoints.map((pt, idx) => (
              <g key={`weld_${idx}`} transform={`translate(${pt[0]}, ${pt[1]})`}>
                <circle
                  r={7.5 * uiScale}
                  fill="rgba(37, 99, 235, 0.22)"
                  stroke="#2563EB"
                  strokeWidth={2 * uiScale}
                />
                <circle r={3 * uiScale} fill="#2563EB" />
              </g>
            ))}
          </g>
        )}

        {/* P1-2: Live Dynamic Readout HUD during Drag (Wall/Furniture/Alt-Duplicate) */}
        {liveDragHud && (() => {
          const pillW = Math.max(100, liveDragHud.text.length * 7.6 + 18) * uiScale;
          const pillH = 22 * uiScale;
          return (
            <g transform={`translate(${liveDragHud.x}, ${liveDragHud.y - 24 * uiScale})`}>
              <rect
                x={-pillW / 2}
                y={-pillH / 2}
                width={pillW}
                height={pillH}
                rx={5 * uiScale}
                fill="#0F172A"
                opacity={0.92}
              />
              <text
                x={0}
                y={4 * uiScale}
                textAnchor="middle"
                fill="#F8FAFC"
                fontSize={11 * uiScale}
                fontWeight={600}
                fontFamily="JetBrains Mono, monospace"
              >
                {liveDragHud.text}
              </text>
            </g>
          );
        })()}

        {/* P1-3: Marquee Selection Box (L->R Window Blue Solid / R->L Crossing Green Dashed) */}
        {marqueeBox && (() => {
          const isCrossing = marqueeBox.end[0] < marqueeBox.start[0];
          const x = Math.min(marqueeBox.start[0], marqueeBox.end[0]);
          const y = Math.min(marqueeBox.start[1], marqueeBox.end[1]);
          const w = Math.abs(marqueeBox.end[0] - marqueeBox.start[0]);
          const h = Math.abs(marqueeBox.end[1] - marqueeBox.start[1]);
          return (
            <rect
              x={x}
              y={y}
              width={w}
              height={h}
              fill={isCrossing ? 'rgba(16, 185, 129, 0.12)' : 'rgba(59, 130, 246, 0.12)'}
              stroke={isCrossing ? '#10B981' : '#3B82F6'}
              strokeWidth={1.6 * uiScale}
              strokeDasharray={isCrossing ? `${6 * uiScale} ${4 * uiScale}` : undefined}
            />
          );
        })()}

        {/* 2-Point Scale Calibration Ruler Overlay */}
        {activeTool === 'calibrate_scale' && (
          <ScaleCalibrationOverlay
            pointA={scaleCalibA}
            pointB={scaleCalibB}
            cursorWorld={cursorWorld}
          />
        )}

        {/* Compliance Focus Locator Ring */}
        {focusPoint && (
          <g transform={`translate(${focusPoint[0]}, ${focusPoint[1]})`}>
            <circle
              r={420}
              fill="rgba(245, 158, 11, 0.14)"
              stroke="#F59E0B"
              strokeWidth={28}
              strokeDasharray="80 50"
            />
            <circle r={85} fill="#F59E0B" />
          </g>
        )}
      </g>
    );
  }
);

DragGhostLayer.displayName = 'DragGhostLayer';
