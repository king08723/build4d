import {
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BimDocument,
  type DataProvenance,
  type DesignProposal,
  type PostRenovationRoom,
  type SiteChecklistItem,
  type Wall,
  polygonAreaM2,
} from '../../shared/bimSchema';
import {
  classifyRoomFunction,
  isWetRoomFunction,
  reconstructPostRenovationRooms,
} from '../roomTopology';
import {
  getActiveOpenings,
  getActiveWallSegments,
  getDemolishedWallSegments,
} from '../wallGeometry';
import { acRuleDefinition } from './acRules';
import { beamRuleDefinition } from './beamRules';
import { doorSwingRuleDefinition, doorTrimRuleDefinition } from './doorRules';
import {
  clearanceZoneRuleDefinition,
  ergonomicRuleDefinition,
  moduleStandardRuleDefinition,
} from './ergonomicRules';
import {
  mepFlueRuleDefinition,
  mepPointSafetyRuleDefinition,
  mepToiletRuleDefinition,
} from './mepRules';
import { siteChecklistRuleDefinition } from './siteChecklistRules';
import { stepElevationRuleDefinition } from './stepRules';
import { structuralRuleDefinition } from './structuralRules';
import type {
  BimIssue,
  BimRuleDefinition,
  RuleContext,
  RuleEvaluationOptions,
  RuleEvaluationResult,
} from './types';

function resolveRoomsForRules(doc: BimDocument, proposal: DesignProposal): PostRenovationRoom[] {
  const baseRoomMap = new Map(doc.base_structure.rooms.map((r) => [r.id, r]));

  if (proposal.post_rooms && proposal.post_rooms.length > 0) {
    // Always sync live elevation_mm & elevation_source from base_structure.rooms so
    // editing/verifying room elevation never gets masked by stale cached post_rooms.
    return proposal.post_rooms.map((pr) => {
      const linkedBase =
        (pr.base_room_ids?.length === 1 ? baseRoomMap.get(pr.base_room_ids[0]) : undefined) ??
        baseRoomMap.get(pr.id);
      if (!linkedBase) return pr;
      const hasFiniteElev =
        typeof linkedBase.elevation_mm === 'number' && Number.isFinite(linkedBase.elevation_mm);
      return {
        ...pr,
        elevation_mm: hasFiniteElev ? linkedBase.elevation_mm : pr.elevation_mm,
        elevation_source: linkedBase.elevation_source ?? pr.elevation_source,
      };
    });
  }
  const reconstructed = reconstructPostRenovationRooms(doc.base_structure, proposal);
  if (reconstructed.length > 0) {
    return reconstructed;
  }
  // Fallback directly to base rooms preserving exact elevation_mm & elevation_source
  return doc.base_structure.rooms.map((r) => {
    const kind = classifyRoomFunction(r.original_label);
    return {
      id: r.id,
      label: r.original_label,
      function_kind: kind,
      polygon: r.polygon,
      area_m2: polygonAreaM2(r.polygon),
      elevation_mm: r.elevation_mm,
      elevation_source: r.elevation_source,
      base_room_ids: [r.id],
      is_wet_zone: isWetRoomFunction(kind),
      source: 'fallback_base',
    };
  });
}

/**
 * Builds the immutable SSOT RuleContext shared by all registered pure rule functions.
 */
export function buildRuleContext(
  doc: BimDocument,
  proposal: DesignProposal,
  options: RuleEvaluationOptions = {}
): RuleContext {
  const hasExplicitSlab =
    typeof doc.meta.slab_height_mm === 'number' && Number.isFinite(doc.meta.slab_height_mm);
  const slabHeightMm = hasExplicitSlab ? doc.meta.slab_height_mm! : DEFAULT_SLAB_HEIGHT_MM;
  const slabHeightSource: DataProvenance =
    doc.meta.slab_height_source ?? (hasExplicitSlab ? 'extracted' : 'estimated');

  const hasExplicitBuildup =
    typeof doc.meta.floor_buildup_mm === 'number' && Number.isFinite(doc.meta.floor_buildup_mm);
  const floorBuildupMm = hasExplicitBuildup ? doc.meta.floor_buildup_mm! : DEFAULT_FLOOR_BUILDUP_MM;
  const floorBuildupSource: DataProvenance =
    doc.meta.floor_buildup_source ?? (hasExplicitBuildup ? 'extracted' : 'estimated');

  const netHeightMm = Math.max(2200, slabHeightMm - floorBuildupMm);
  const wardrobeHeightMm = options.wardrobeHeightMm ?? 2400;

  const baseWallMap = new Map<string, Wall>();
  for (const w of doc.base_structure.walls) {
    baseWallMap.set(w.id, w);
  }

  return {
    meta: doc.meta,
    base: doc.base_structure,
    proposal,
    slabHeightMm,
    slabHeightSource,
    floorBuildupMm,
    floorBuildupSource,
    netHeightMm,
    wardrobeHeightMm,
    activeWalls: getActiveWallSegments(doc.base_structure, proposal, { includeNewWalls: true }),
    demolishedSpans: getDemolishedWallSegments(doc.base_structure, proposal),
    activeOpenings: getActiveOpenings(doc.base_structure, proposal, { includeNewOpenings: true }),
    rooms: resolveRoomsForRules(doc, proposal),
    baseWallMap,
  };
}

export class BimRuleRegistry {
  private readonly rules = new Map<string, BimRuleDefinition>();

  register(rule: BimRuleDefinition): this {
    this.rules.set(rule.id, rule);
    return this;
  }

  unregister(ruleId: string): boolean {
    return this.rules.delete(ruleId);
  }

  list(): BimRuleDefinition[] {
    return Array.from(this.rules.values());
  }

  evaluate(
    doc: BimDocument,
    proposal: DesignProposal,
    options: RuleEvaluationOptions = {}
  ): RuleEvaluationResult {
    const ctx = buildRuleContext(doc, proposal, options);
    const includeBlue = options.includeBlueChecklist !== false;
    const filterSet = options.ruleIds ? new Set(options.ruleIds) : null;

    const allIssues: BimIssue[] = [];
    for (const rule of this.rules.values()) {
      if (filterSet && !filterSet.has(rule.id) && !filterSet.has(rule.ruleCode)) continue;
      if (!includeBlue && rule.ruleCode === 'SITE-BLUE') continue;
      const produced = rule.run(ctx);
      if (produced.length > 0) {
        allIssues.push(...produced);
      }
    }

    const severityRank: Record<BimIssue['severity'], number> = { red: 0, yellow: 1, blue: 2 };
    allIssues.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

    const redCount = allIssues.filter((i) => i.severity === 'red').length;
    const yellowCount = allIssues.filter((i) => i.severity === 'yellow').length;
    const blueCount = allIssues.filter((i) => i.severity === 'blue').length;
    const siteChecklist: SiteChecklistItem[] = allIssues
      .map((i) => i.checklistItem)
      .filter((x): x is SiteChecklistItem => Boolean(x));

    return {
      issues: allIssues,
      redCount,
      yellowCount,
      blueCount,
      siteChecklist,
    };
  }
}

export function createDefaultRuleRegistry(): BimRuleRegistry {
  return new BimRuleRegistry()
    .register(structuralRuleDefinition)       // 1. STR-01
    .register(doorSwingRuleDefinition)        // 2. ARC-02
    .register(doorTrimRuleDefinition)         // 3. DOOR-02
    .register(ergonomicRuleDefinition)        // 4. ERG-04
    .register(clearanceZoneRuleDefinition)    // 5. CLR-05
    .register(moduleStandardRuleDefinition)   // 6. MOD-06
    .register(acRuleDefinition)               // 7. AC-01
    .register(mepToiletRuleDefinition)        // 8a. MEP-01
    .register(mepFlueRuleDefinition)          // 8b. MEP-03
    .register(mepPointSafetyRuleDefinition)   // 8c. MEP-04
    .register(beamRuleDefinition)             // 9. BEAM-02
    .register(stepElevationRuleDefinition)    // 10. STEP-01
    .register(siteChecklistRuleDefinition);   // 11. SITE-BLUE
}

export const defaultRuleRegistry = createDefaultRuleRegistry();

export function evaluateProposalRules(
  doc: BimDocument,
  proposal: DesignProposal,
  options: RuleEvaluationOptions = {}
): RuleEvaluationResult {
  return defaultRuleRegistry.evaluate(doc, proposal, options);
}
