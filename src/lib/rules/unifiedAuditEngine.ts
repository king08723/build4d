import {
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BimDocument,
  type CrossDisciplineClash,
  type DesignProposal,
  type ExportSheetId,
  type SiteChecklistItem,
  type SpatialClash3D,
  type SpatialClash3DKind,
} from '../../shared/bimSchema';
import { crossDisciplineRuleDefinition } from './crossDisciplineRules';
import { BimRuleRegistry, createDefaultRuleRegistry } from './registry';
import { spatial3dRuleDefinition } from './spatial3dRules';
import {
  type BimIssue,
  type RuleEvaluationOptions,
  applyWaiverToIssue,
} from './types';

export interface UnifiedAuditOptions extends RuleEvaluationOptions {
  mode?: 'base' | 'proposal';
}

export interface UnifiedAuditResult {
  issues: BimIssue[];
  /** Active red hard-clashes */
  redCount: number;
  /** Active (non-waived) yellow warnings */
  yellowCount: number;
  /** Validly waived yellow warnings */
  yellowWaivedCount: number;
  /** Total blue site-checklist items */
  blueCount: number;
  /** Unchecked blue site-checklist items */
  blueUncheckedCount: number;
  /** Issue IDs whose prior waivers auto-invalidated due to red escalation or numeric worsening */
  invalidatedWaiverIds: string[];
  siteChecklist: SiteChecklistItem[];
  /** Three.js-ready 3D clash bounding boxes (strictly active Red & Yellow, never Blue or waived) */
  clashes3d: SpatialClash3D[];
  /** Cross-discipline sheet clashes derived from CROSS-01 issues */
  crossClashes: CrossDisciplineClash[];
  /** Per-sheet active issue badge counts */
  clashCountBySheet: Partial<Record<ExportSheetId, number>>;
}

export function createUnifiedAuditRegistry(): BimRuleRegistry {
  return createDefaultRuleRegistry()
    .register(spatial3dRuleDefinition)
    .register(crossDisciplineRuleDefinition);
}

export const unifiedAuditRegistry = createUnifiedAuditRegistry();

function mapIssueToClashKind(issue: BimIssue): SpatialClash3DKind {
  if (issue.id.startsWith('SPATIAL3D:cab_win:')) return 'cabinet_window';
  if (issue.id.startsWith('SPATIAL3D:vanity_')) return 'vanity_mirror_clash';
  if (issue.id.startsWith('SPATIAL3D:op_ceil:')) return 'opening_ceiling_clash';
  switch (issue.category) {
    case 'beam':
      return 'beam_headroom';
    case 'hvac':
      return 'hvac_clash';
    case 'door':
      return 'door_clearance';
    case 'mep':
      return 'mep_clash';
    case 'step':
      return 'step_elevation';
    default:
      return 'opening_ceiling_clash';
  }
}

export function bimIssueToSpatialClash3D(issue: BimIssue): SpatialClash3D | null {
  if (issue.severity === 'blue' || issue.waived || !issue.bounds3dMm) return null;
  const { min, max } = issue.bounds3dMm;
  const focus: [number, number, number] = [
    issue.focusPoint?.[0] ?? Math.round((min[0] + max[0]) / 2),
    issue.focusPoint?.[1] ?? Math.round((min[1] + max[1]) / 2),
    Math.round((min[2] + max[2]) / 2),
  ];
  const isSpatial3d = issue.ruleCode === 'SPATIAL-3D';
  return {
    id: isSpatial3d ? issue.id : `rule_${issue.id}`,
    kind: mapIssueToClashKind(issue),
    severity: issue.severity === 'red' ? 'fail' : 'warn',
    title: isSpatial3d ? issue.title : `[${issue.ruleCode}] ${issue.title}`,
    detail: issue.detail,
    suggestion:
      issue.suggestion ||
      issue.quickFix?.label ||
      issue.verifyAction?.label ||
      '请结合 2D/3D 视图核实尺寸或调整布局。',
    measuredMm:
      issue.metricSnapshot?.actual_mm ??
      issue.dimensionLine?.actualMm ??
      Math.round(max[2] - min[2]),
    requiredMm:
      issue.metricSnapshot?.required_mm ?? issue.dimensionLine?.requiredMm ?? 0,
    focusPointMm: focus,
    boundsMm: [min[0], min[1], min[2], max[0], max[1], max[2]],
    entity: issue.entity,
    ruleCode: issue.ruleCode,
    triColorSeverity: issue.severity,
    provenanceDriver: issue.provenanceDriver,
  };
}

function mapIssueToCrossClash(issue: BimIssue): CrossDisciplineClash | null {
  if (issue.ruleCode !== 'CROSS-01' || issue.waived) return null;
  const primarySheet = issue.affectedSheets?.[0];
  const sheet: CrossDisciplineClash['sheet'] =
    primarySheet === 'mep' ||
    primarySheet === 'ceiling' ||
    primarySheet === 'lighting' ||
    primarySheet === 'paving'
      ? primarySheet
      : 'mep';
  return {
    id: issue.legacyId || issue.id,
    severity: issue.severity === 'red' ? 'fail' : 'warn',
    sheet,
    title: issue.title,
    detail: issue.detail,
    focusPoint: issue.focusPoint ?? [0, 0],
    entity: issue.entity,
  };
}

function makeEmptyBaseProposal(): DesignProposal {
  return {
    proposal_id: '__base_only__',
    proposal_name: '原始结构底图',
    design_rationale: '',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [],
  };
}

function computeSheetBadges(crossClashes: CrossDisciplineClash[]): Partial<Record<ExportSheetId, number>> {
  const counts: Partial<Record<ExportSheetId, number>> = {};
  for (const c of crossClashes) {
    counts[c.sheet] = (counts[c.sheet] || 0) + 1;
  }
  return counts;
}

/**
 * Single Source of Truth Audit Engine (UnifiedAuditEngine).
 * Runs all registered 2D, 3D spatial, cross-discipline, and site-checklist rules once
 * against a single finish-offset-aware RuleContext, applies hardened waiver validation,
 * and derives consistent projections for 2D canvas, TriColorAuditPanel, 3D viewer, and export gates.
 */
export function runUnifiedAudit(
  doc: BimDocument,
  proposal: DesignProposal | null,
  options: UnifiedAuditOptions = {}
): UnifiedAuditResult {
  const mode = options.mode ?? (proposal ? 'proposal' : 'base');

  if (mode === 'base' || !proposal) {
    const synthetic = makeEmptyBaseProposal();
    const baseEval = unifiedAuditRegistry.evaluate(doc, synthetic, {
      wardrobeHeightMm: options.wardrobeHeightMm,
      includeBlueChecklist: false,
      applyFinishOffset: options.applyFinishOffset,
      ruleIds: ['BEAM-02', 'SPATIAL-3D'],
    });
    const clashes3d: SpatialClash3D[] = [];
    for (const issue of baseEval.issues) {
      const mapped = bimIssueToSpatialClash3D(issue);
      if (mapped) clashes3d.push(mapped);
    }
    clashes3d.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'fail' ? -1 : 1));
    return {
      issues: baseEval.issues,
      redCount: clashes3d.filter((c) => c.severity === 'fail').length,
      yellowCount: clashes3d.filter((c) => c.severity === 'warn').length,
      yellowWaivedCount: 0,
      blueCount: 0,
      blueUncheckedCount: 0,
      invalidatedWaiverIds: [],
      siteChecklist: [],
      clashes3d,
      crossClashes: [],
      clashCountBySheet: {},
    };
  }

  const evalRes = unifiedAuditRegistry.evaluate(doc, proposal, {
    wardrobeHeightMm: options.wardrobeHeightMm,
    includeBlueChecklist: options.includeBlueChecklist !== false,
    ruleIds: options.ruleIds,
    applyFinishOffset: options.applyFinishOffset,
  });

  // Deduplicate 3D clash bounding boxes when SPATIAL3D:op_ceil already covers an opening
  const spatialOpCeilIds = new Set<string>();
  for (const issue of evalRes.issues) {
    if (issue.id.startsWith('SPATIAL3D:op_ceil:') && !issue.waived) {
      const opId = issue.id.slice('SPATIAL3D:op_ceil:'.length);
      if (opId) spatialOpCeilIds.add(opId);
    }
  }

  const clashes3d: SpatialClash3D[] = [];
  const crossClashes: CrossDisciplineClash[] = [];

  for (const issue of evalRes.issues) {
    if (issue.ruleCode === 'CROSS-01') {
      const cross = mapIssueToCrossClash(issue);
      if (cross) crossClashes.push(cross);
    }

    if (issue.severity === 'blue' || issue.waived || !issue.bounds3dMm) continue;

    // Avoid duplicating opening-vs-ceiling boxes emitted by DOOR-02 / AC-01 when SPATIAL3D:op_ceil exists
    if (
      (issue.id.startsWith('door02_top_ceil_') || issue.id.startsWith('ac01_hvac_win_')) &&
      issue.entity?.kind === 'opening' &&
      spatialOpCeilIds.has(issue.entity.id)
    ) {
      continue;
    }

    const mapped = bimIssueToSpatialClash3D(issue);
    if (mapped) clashes3d.push(mapped);
  }

  clashes3d.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'fail' ? -1 : 1));

  // Count unchecked blue items against persisted proposal.site_checklist
  const savedCheckedById = new Map<string, boolean>();
  for (const item of proposal.site_checklist || []) {
    savedCheckedById.set(item.id, Boolean(item.checked));
  }
  const blueUncheckedCount = evalRes.siteChecklist.filter(
    (item) => !(savedCheckedById.get(item.id) ?? item.checked)
  ).length;

  return {
    issues: evalRes.issues,
    redCount: evalRes.redCount,
    yellowCount: evalRes.yellowCount,
    yellowWaivedCount: evalRes.yellowWaivedCount,
    blueCount: evalRes.blueCount,
    blueUncheckedCount,
    invalidatedWaiverIds: evalRes.invalidatedWaiverIds,
    siteChecklist: evalRes.siteChecklist,
    clashes3d,
    crossClashes,
    clashCountBySheet: computeSheetBadges(crossClashes),
  };
}

// Reference-identity WeakMap cache so multiple views sharing the same (doc, proposal, options)
// within a render cycle compute UnifiedAuditResult strictly ONCE.
interface CacheEntry {
  key: string;
  proposalRef: DesignProposal | null;
  result: UnifiedAuditResult;
}

const docAuditCache = new WeakMap<BimDocument, CacheEntry[]>();
const MAX_ENTRIES_PER_DOC = 6;

export function getCachedUnifiedAudit(
  doc: BimDocument,
  proposal: DesignProposal | null,
  options: UnifiedAuditOptions = {}
): UnifiedAuditResult {
  const mode = options.mode ?? (proposal ? 'proposal' : 'base');
  const wardrobe = options.wardrobeHeightMm ?? 2400;
  const includeBlue = options.includeBlueChecklist !== false;
  const applyFinish = options.applyFinishOffset !== false;
  const ruleKey = options.ruleIds ? options.ruleIds.join(',') : '*';
  const key = `${mode}|${wardrobe}|${includeBlue ? 1 : 0}|${applyFinish ? 1 : 0}|${ruleKey}`;

  let bucket = docAuditCache.get(doc);
  if (bucket) {
    const hit = bucket.find((e) => e.key === key && e.proposalRef === proposal);
    if (hit) return hit.result;
  } else {
    bucket = [];
    docAuditCache.set(doc, bucket);
  }

  const result = runUnifiedAudit(doc, proposal, options);
  bucket.unshift({ key, proposalRef: proposal, result });
  if (bucket.length > MAX_ENTRIES_PER_DOC) {
    bucket.length = MAX_ENTRIES_PER_DOC;
  }
  return result;
}

export { applyWaiverToIssue, DEFAULT_FLOOR_BUILDUP_MM, DEFAULT_SLAB_HEIGHT_MM };
