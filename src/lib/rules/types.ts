import type {
  BaseStructure,
  BimMeta,
  ConstructionPhase,
  DataProvenance,
  DesignProposal,
  ExportSheetId,
  Point2D,
  PostRenovationRoom,
  RoomFinishOffset,
  SelectedEntity,
  SiteChecklistItem,
  WaivedIssueMetricSnapshot,
  WaivedIssueRecord,
  Wall,
} from '../../shared/bimSchema';
import type {
  ActiveWallSegment,
  DemolishedWallSpan,
  ResolvedActiveOpening,
} from '../wallGeometry';

export type IssueSeverity = 'red' | 'yellow' | 'blue';

export type BimIssueCategory =
  | 'structural'
  | 'door'
  | 'ergonomics'
  | 'clearance'
  | 'module'
  | 'hvac'
  | 'mep'
  | 'beam'
  | 'step'
  | 'spatial3d'
  | 'cross_discipline'
  | 'site_checklist';

export interface BimDimensionLine {
  p1: Point2D;
  p2: Point2D;
  actualMm: number;
  requiredMm: number;
  label?: string;
}

export interface BimBounds3D {
  min: [number, number, number];
  max: [number, number, number];
}

export interface BimVerifyAction {
  label: string;
  targetType: 'meta' | 'opening' | 'room' | 'beam' | 'mep_node';
  targetId: string;
  field: string;
  suggestedValue?: number | string;
}

export interface BimQuickFix {
  label: string;
  actionType: string;
  payload: Record<string, unknown>;
}

export interface BimIssue {
  id: string;
  ruleCode: string;
  category: BimIssueCategory;
  severity: IssueSeverity;
  title: string;
  detail: string;
  /** Lowest-trust provenance among inputs driving this issue; if 'estimated', red automatically downgrades to yellow */
  provenanceDriver?: DataProvenance;
  focusPoint?: Point2D;
  dimensionLine?: BimDimensionLine;
  bounds3dMm?: BimBounds3D;
  verifyAction?: BimVerifyAction;
  quickFix?: BimQuickFix;
  entity?: SelectedEntity;
  checklistItem?: SiteChecklistItem;
  /** Affected construction drawing sheets (for per-sheet badge counts & export summary) */
  affectedSheets?: ExportSheetId[];
  /** Associated 4D construction phase */
  phase?: ConstructionPhase;
  /** Deterministic numeric metric snapshot for waiver worsening detection */
  metricSnapshot?: WaivedIssueMetricSnapshot;
  /** True when a valid waiver record suppresses this yellow warning */
  waived?: boolean;
  /** User-provided reason when waived */
  waiveReason?: string;
  /** Set when a previous waiver record existed but auto-invalidated due to escalation or worsening */
  waiverInvalidatedReason?: 'escalated_to_red' | 'metric_worsened';
  /** Optional legacy alias ID for backward-compatible consumers (e.g., clash_mep_op_*) */
  legacyId?: string;
  /** Optional suggestion copy for 3D clash cards */
  suggestion?: string;
}

export interface RuleContext {
  meta: BimMeta;
  base: BaseStructure;
  proposal: DesignProposal;
  slabHeightMm: number;
  slabHeightSource: DataProvenance;
  floorBuildupMm: number;
  floorBuildupSource: DataProvenance;
  netHeightMm: number;
  wardrobeHeightMm: number;
  /** Whether room-level finish_offset deductions are active (default true) */
  applyFinishOffset: boolean;
  activeWalls: ActiveWallSegment[];
  demolishedSpans: DemolishedWallSpan[];
  activeOpenings: ResolvedActiveOpening[];
  rooms: PostRenovationRoom[];
  baseWallMap: Map<string, Wall>;
  /** Resolve the post-renovation room enclosing a world point (if any) */
  getRoomAtPoint: (pt: Point2D) => PostRenovationRoom | null;
  /** Resolve room-level finish build-up offsets (wall_mm / floor_mm / ceiling_mm) */
  getRoomFinishOffset: (roomIdOrPoint?: string | Point2D) => RoomFinishOffset;
  /** Resolve room-specific finished net ceiling height (slab - room floor_mm) */
  getRoomNetHeightMm: (roomIdOrPoint?: string | Point2D) => number;
}

export type BimRuleFn = (ctx: RuleContext) => BimIssue[];

export interface BimRuleDefinition {
  id: string;
  ruleCode: string;
  name: string;
  run: BimRuleFn;
}

export interface RuleEvaluationOptions {
  wardrobeHeightMm?: number;
  includeBlueChecklist?: boolean;
  ruleIds?: string[];
  /** Toggle room-level finish_offset deduction in clearance/height rules (default true) */
  applyFinishOffset?: boolean;
}

export interface RuleEvaluationResult {
  issues: BimIssue[];
  redCount: number;
  /** Count of active (non-waived) yellow warnings */
  yellowCount: number;
  /** Count of validly waived yellow warnings */
  yellowWaivedCount: number;
  blueCount: number;
  invalidatedWaiverIds: string[];
  siteChecklist: SiteChecklistItem[];
}

/**
 * Extracts a deterministic numeric snapshot from a BimIssue so waivers can detect
 * if subsequent edits worsen the issue (smaller clearance, larger deficit, etc.).
 */
export function extractIssueMetricSnapshot(issue: BimIssue): WaivedIssueMetricSnapshot | undefined {
  if (issue.metricSnapshot) {
    return { ...issue.metricSnapshot };
  }
  if (issue.dimensionLine) {
    const actual = Math.round(issue.dimensionLine.actualMm);
    const required = Math.round(issue.dimensionLine.requiredMm);
    const higherIsWorse =
      issue.ruleCode === 'MEP-01' ||
      issue.ruleCode === 'MEP-02' ||
      issue.ruleCode === 'STEP-01' ||
      issue.title.includes('位移') ||
      issue.title.includes('高差') ||
      issue.title.includes('跨度') ||
      issue.title.includes('侵入');
    const deficit = higherIsWorse ? Math.max(0, actual - required) : Math.max(0, required - actual);
    return {
      actual_mm: actual,
      required_mm: required,
      deficit_mm: deficit,
      worsen_direction: higherIsWorse ? 'higher_is_worse' : 'lower_is_worse',
    };
  }
  return undefined;
}

/**
 * Hardened waiver evaluator:
 * 1. Red issues can NEVER be waived; if a previously waived yellow issue escalates to red,
 *    the waiver automatically invalidates (`escalated_to_red`).
 * 2. If the issue's numeric metric worsened beyond 1mm tolerance compared to the snapshot taken
 *    at waiver time, the waiver automatically invalidates (`metric_worsened`).
 */
export function applyWaiverToIssue(
  issue: BimIssue,
  waiverMap?: Record<string, WaivedIssueRecord>
): BimIssue {
  const snapshot = extractIssueMetricSnapshot(issue);
  const enriched: BimIssue = snapshot ? { ...issue, metricSnapshot: snapshot } : issue;
  if (!waiverMap) return enriched;

  const record = waiverMap[issue.id] ?? (issue.legacyId ? waiverMap[issue.legacyId] : undefined);
  if (!record) return enriched;

  // Rule 1: Red escalation always invalidates waiver
  if (enriched.severity === 'red') {
    return {
      ...enriched,
      waived: false,
      waiverInvalidatedReason: 'escalated_to_red',
    };
  }

  // Only yellow warnings can be waived
  if (enriched.severity !== 'yellow') {
    return enriched;
  }

  // Rule 2: Numeric worsening auto-invalidates waiver
  const prevSnap = record.metric_snapshot;
  if (prevSnap && snapshot) {
    if (
      typeof prevSnap.deficit_mm === 'number' &&
      typeof snapshot.deficit_mm === 'number' &&
      snapshot.deficit_mm > prevSnap.deficit_mm + 1
    ) {
      return {
        ...enriched,
        waived: false,
        waiverInvalidatedReason: 'metric_worsened',
      };
    }

    const dir = prevSnap.worsen_direction ?? snapshot.worsen_direction;
    if (
      typeof prevSnap.actual_mm === 'number' &&
      typeof snapshot.actual_mm === 'number'
    ) {
      if (dir === 'higher_is_worse' && snapshot.actual_mm > prevSnap.actual_mm + 1) {
        return {
          ...enriched,
          waived: false,
          waiverInvalidatedReason: 'metric_worsened',
        };
      }
      if (dir !== 'higher_is_worse' && snapshot.actual_mm < prevSnap.actual_mm - 1) {
        return {
          ...enriched,
          waived: false,
          waiverInvalidatedReason: 'metric_worsened',
        };
      }
    }

    if (
      typeof prevSnap.metric_value === 'number' &&
      typeof snapshot.metric_value === 'number'
    ) {
      if (dir === 'lower_is_worse' && snapshot.metric_value < prevSnap.metric_value - 1) {
        return {
          ...enriched,
          waived: false,
          waiverInvalidatedReason: 'metric_worsened',
        };
      }
      if (dir !== 'lower_is_worse' && snapshot.metric_value > prevSnap.metric_value + 1) {
        return {
          ...enriched,
          waived: false,
          waiverInvalidatedReason: 'metric_worsened',
        };
      }
    }
  }

  return {
    ...enriched,
    waived: true,
    waiveReason: record.reason,
  };
}

/**
 * Helper to create a hardened WaivedIssueRecord from a live yellow BimIssue.
 */
export function buildWaiverRecordForIssue(
  issue: BimIssue,
  reason: string,
  now = Date.now()
): WaivedIssueRecord {
  const snap = extractIssueMetricSnapshot(issue);
  return {
    reason: reason.trim() || '设计师已确认现场条件并豁免',
    waived_at: now,
    severity: 'yellow',
    ...(snap ? { metric_snapshot: snap } : {}),
  };
}

/**
 * Tri-color provenance severity resolver:
 * - If any driving parameter is `'estimated'`, a deterministic `'red'` clash automatically
 *   downgrades to `'yellow'` (default-value warning with inline verifyAction).
 * - Once upgraded to `'verified'` (or originally `'extracted'`), the same violation escalates
 *   to `'red'` (confirmed hard clash).
 */
export function resolveSeverityByProvenance(
  baseSeverity: 'red' | 'yellow',
  sources: (DataProvenance | undefined)[]
): { severity: 'red' | 'yellow'; provenanceDriver: DataProvenance } {
  const hasEstimated = sources.some((s) => s === 'estimated');
  const hasVerified = sources.some((s) => s === 'verified');
  const provenanceDriver: DataProvenance = hasEstimated
    ? 'estimated'
    : hasVerified
      ? 'verified'
      : 'extracted';

  if (baseSeverity === 'yellow') {
    return { severity: 'yellow', provenanceDriver };
  }
  return {
    severity: hasEstimated ? 'yellow' : 'red',
    provenanceDriver,
  };
}
