import type { BaseStructure, BimMeta, DesignProposal } from '../shared/bimSchema';
import { reconstructPostRenovationRooms } from './roomTopology';
import { generateMepPointsForProposal } from './mepAutoGenerator';
import { generateCeilingAndLightingPlan } from './ceilingSolver';
import { generatePavingPlan } from './pavingSolver';

export interface ConstructionEnrichSummary {
  proposal: DesignProposal;
  postRoomCount: number;
  mepAutoCount: number;
  preservedManualMep: number;
  openingAvoidedCount: number;
  shearWallWarningCount: number;
  luminaireCount: number;
  circuitCount: number;
  curtainBoxCount: number;
  pavingZoneCount: number;
  thresholdCount: number;
}

/**
 * Unified Deterministic Construction Drawing Pipeline (A-05 ~ A-08).
 * Runs in strict topological dependency order:
 * 1. Reconstruct Post-Renovation Room Polygons (active walls = retained + new - demolished)
 * 2. Opening-Aware Residential MEP Auto-Layout (Electrical + Plumbing + Distribution Boxes)
 * 3. Ceiling Elevation, HVAC Perimeter Soffits, Curtain Pelmets & Anti-Glare Lighting Circuits
 * 4. Floor Paving Finish Zoning, 2D Starting-Point Optimization & Doorway Threshold Stones
 */
export function enrichProposalWithConstructionPlans(
  meta: BimMeta,
  base: BaseStructure,
  proposal: DesignProposal,
  options: { preserveManualMep?: boolean } = { preserveManualMep: true }
): ConstructionEnrichSummary {
  const postRooms = reconstructPostRenovationRooms(base, proposal);

  const mepResult = generateMepPointsForProposal(base, proposal, {
    preserveManual: options.preserveManualMep !== false,
    postRooms,
  });

  const withMep: DesignProposal = {
    ...proposal,
    post_rooms: postRooms,
    mep_points: mepResult.points,
  };

  const ceilingPlan = generateCeilingAndLightingPlan(meta, base, withMep, postRooms);
  const pavingPlan = generatePavingPlan(base, withMep, postRooms);

  const enriched: DesignProposal = {
    ...withMep,
    ceiling_plan: ceilingPlan,
    paving_plan: pavingPlan,
  };

  return {
    proposal: enriched,
    postRoomCount: postRooms.length,
    mepAutoCount: mepResult.autoCount,
    preservedManualMep: mepResult.preservedManualCount,
    openingAvoidedCount: mepResult.openingAvoidedCount,
    shearWallWarningCount: mepResult.shearWallWarningCount,
    luminaireCount: ceilingPlan.luminaires.length,
    circuitCount: ceilingPlan.circuits.length,
    curtainBoxCount: ceilingPlan.curtain_boxes.length,
    pavingZoneCount: pavingPlan.zones.length,
    thresholdCount: pavingPlan.thresholds.length,
  };
}
