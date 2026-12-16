import type { BaseStructure, BimDocument, DesignProposal } from '../../../shared/bimSchema';
import { enrichProposalWithConstructionPlans } from '../../constructionSync';

export function createTestBimDocument(): BimDocument {
  const baseStructure: BaseStructure = {
    walls: [
      { id: 'w_north', start: [0, 0], end: [5000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_east', start: [5000, 0], end: [5000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_south', start: [0, 4000], end: [5000, 4000], thickness: 200, is_load_bearing: false, demolishable: true },
      { id: 'w_west', start: [0, 0], end: [0, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
    ],
    openings: [
      {
        id: 'op_entry',
        wall_id: 'w_south',
        type: 'entry_door',
        offset_from_start: 1800,
        width: 950,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: 'left_in',
      },
      {
        id: 'op_win',
        wall_id: 'w_north',
        type: 'window',
        offset_from_start: 1400,
        width: 1800,
        height: 1500,
        sill_height_ld: 900,
        swing_dir: null,
      },
    ],
    beams: [],
    mep_nodes: [
      { id: 'mep_1', center: [300, 300], radius: 110, type: 'water_riser', movable: false },
    ],
    rooms: [
      {
        id: 'r_living',
        original_label: '客厅',
        room_type: 'living',
        polygon: [
          [200, 200],
          [4800, 200],
          [4800, 3800],
          [200, 3800],
        ],
        elevation_mm: 0,
        adjacent_room_ids: [],
      },
    ],
  };

  const meta: BimDocument['meta'] = {
    unit: 'mm',
    north_angle_deg: 0,
    usable_area_m2: 16.6,
    scale_mm_per_px: 10,
    slab_height_mm: 2800,
    floor_buildup_mm: 50,
    measurement_mode: 'estimated',
    project_name: '测试户型',
    baseline_locked: true,
  };

  const rawProposals: DesignProposal[] = [
    {
      proposal_id: 'test_prop_a',
      proposal_name: '测试方案 A',
      design_rationale: '单元测试用最小合法方案 A',
      demolished_walls: [],
      new_walls: [],
      new_openings: [],
      furniture_blocks: [
        {
          id: 'f_sofa',
          block_name: 'sofa_3seat',
          insert_point: [2400, 1200],
          rotation_deg: 0,
          width: 2200,
          depth: 900,
          room_id: 'r_living',
        },
        {
          id: 'f_table',
          block_name: 'coffee_table',
          insert_point: [2400, 2300],
          rotation_deg: 0,
          width: 1200,
          depth: 600,
          room_id: 'r_living',
        },
      ],
      mep_points: [],
    },
    {
      proposal_id: 'test_prop_b',
      proposal_name: '测试方案 B',
      design_rationale: '单元测试用最小合法方案 B',
      demolished_walls: [],
      new_walls: [],
      new_openings: [],
      furniture_blocks: [
        {
          id: 'f_sofa_b',
          block_name: 'sofa_3seat',
          insert_point: [2500, 1400],
          rotation_deg: 0,
          width: 2200,
          depth: 900,
          room_id: 'r_living',
        },
      ],
      mep_points: [],
    },
  ];

  const enrichedProposals = rawProposals.map(
    (p) =>
      enrichProposalWithConstructionPlans(meta, baseStructure, p, {
        preserveManualMep: false,
        targetSheet: 'all',
      }).proposal
  );

  return {
    meta,
    base_structure: baseStructure,
    design_proposals: enrichedProposals,
  };
}
