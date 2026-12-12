import type {
  BaseStructure,
  BimMeta,
  DataProvenance,
  DesignProposal,
  Point2D,
  PostRenovationRoom,
  SelectedEntity,
  SiteChecklistItem,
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
  activeWalls: ActiveWallSegment[];
  demolishedSpans: DemolishedWallSpan[];
  activeOpenings: ResolvedActiveOpening[];
  rooms: PostRenovationRoom[];
  baseWallMap: Map<string, Wall>;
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
}

export interface RuleEvaluationResult {
  issues: BimIssue[];
  redCount: number;
  yellowCount: number;
  blueCount: number;
  siteChecklist: SiteChecklistItem[];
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
