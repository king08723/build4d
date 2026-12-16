import type { BimDocument, DesignProposal, SpatialClash3D } from '../shared/bimSchema';
import { type BimIssue, getCachedUnifiedAudit } from './rules';

export interface SpatialClashDetectOptions {
  mode: 'base' | 'proposal';
  wardrobeHeightMm?: number;
  applyFinishOffset?: boolean;
}

export interface SpatialIssues3DReport {
  clashes: SpatialClash3D[];
  issues: BimIssue[];
  redCount: number;
  yellowCount: number;
  yellowWaivedCount: number;
  blueCount: number;
  invalidatedWaiverIds: string[];
}

/**
 * Thin compatibility facade delegating 3D spatial clash detection to UnifiedAuditEngine.
 * Guarantees 2D, Elevation, 3D, and Export Gates share identical finish-offset-aware results.
 */
export function detectSpatialClashes3D(
  doc: BimDocument,
  proposal: DesignProposal | null,
  options: SpatialClashDetectOptions
): SpatialClash3D[] {
  return getCachedUnifiedAudit(doc, proposal, {
    mode: options.mode,
    wardrobeHeightMm: options.wardrobeHeightMm,
    applyFinishOffset: options.applyFinishOffset,
    includeBlueChecklist: false,
  }).clashes3d;
}

/**
 * Unified 3D spatial audit returning both Three.js-ready `SpatialClash3D[]` (active red + yellow only)
 * and the full tri-color `BimIssue[]` summary (including blue site checklist count & waiver state).
 */
export function detectSpatialIssues3D(
  doc: BimDocument,
  proposal: DesignProposal | null,
  options: SpatialClashDetectOptions
): SpatialIssues3DReport {
  const unified = getCachedUnifiedAudit(doc, proposal, {
    mode: options.mode,
    wardrobeHeightMm: options.wardrobeHeightMm,
    applyFinishOffset: options.applyFinishOffset,
    includeBlueChecklist: options.mode !== 'base',
  });
  return {
    clashes: unified.clashes3d,
    issues: options.mode === 'base' || !proposal ? [] : unified.issues,
    redCount: unified.redCount,
    yellowCount: unified.yellowCount,
    yellowWaivedCount: unified.yellowWaivedCount,
    blueCount: unified.blueCount,
    invalidatedWaiverIds: unified.invalidatedWaiverIds,
  };
}
