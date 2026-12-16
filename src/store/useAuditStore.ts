import { useMemo } from 'react';
import type { BimDocument, DesignProposal } from '../shared/bimSchema';
import {
  type UnifiedAuditOptions,
  type UnifiedAuditResult,
  getCachedUnifiedAudit,
} from '../lib/rules';
import { useBimStore } from './useBimStore';

export const EMPTY_UNIFIED_AUDIT: UnifiedAuditResult = {
  issues: [],
  redCount: 0,
  yellowCount: 0,
  yellowWaivedCount: 0,
  blueCount: 0,
  blueUncheckedCount: 0,
  invalidatedWaiverIds: [],
  siteChecklist: [],
  clashes3d: [],
  crossClashes: [],
  clashCountBySheet: {},
};

/**
 * Zustand-derived single-evaluation selector hook backed by WeakMap reference caching.
 * All 2D, Elevation, 3D, and Export consumers reading the same (doc, proposal, wardrobeHeightMm)
 * share the exact same UnifiedAuditResult instance without re-running rules.
 */
export function useUnifiedAudit(
  proposalOverride?: DesignProposal | null,
  options: UnifiedAuditOptions = {}
): UnifiedAuditResult {
  const doc = useBimStore((s) => s.doc);
  const activeProposalId = useBimStore((s) => s.activeProposalId);

  const proposal = useMemo(() => {
    if (proposalOverride !== undefined) return proposalOverride;
    if (!activeProposalId) return doc.design_proposals[0] ?? null;
    return (
      doc.design_proposals.find((p) => p.proposal_id === activeProposalId) ??
      doc.design_proposals[0] ??
      null
    );
  }, [proposalOverride, activeProposalId, doc.design_proposals]);

  const mode = options.mode;
  const wardrobeHeightMm = options.wardrobeHeightMm;
  const includeBlueChecklist = options.includeBlueChecklist;
  const applyFinishOffset = options.applyFinishOffset;

  return useMemo(() => {
    if (doc.base_structure.walls.length === 0 && !proposal) {
      return EMPTY_UNIFIED_AUDIT;
    }
    return getCachedUnifiedAudit(doc, proposal, {
      mode,
      wardrobeHeightMm,
      includeBlueChecklist,
      applyFinishOffset,
    });
  }, [doc, proposal, mode, wardrobeHeightMm, includeBlueChecklist, applyFinishOffset]);
}

/**
 * Imperative non-hook helper for pure components receiving `document` / `proposal` as props.
 */
export function selectUnifiedAudit(
  doc: BimDocument,
  proposal: DesignProposal | null,
  options: UnifiedAuditOptions = {}
): UnifiedAuditResult {
  if (doc.base_structure.walls.length === 0 && !proposal) {
    return EMPTY_UNIFIED_AUDIT;
  }
  return getCachedUnifiedAudit(doc, proposal, options);
}
