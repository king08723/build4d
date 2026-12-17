/**
 * Build4D Neuro-Symbolic V2 — Offline CLI Benchmark Suite
 *
 * Usage:
 *   npx tsx scripts/planner-benchmark.ts
 *   npx tsx scripts/planner-benchmark.ts --dir=benchmarks/planner-eval
 *   npx tsx scripts/planner-benchmark.ts --out=benchmarks/planner-eval/latest-report.md
 *
 * Runs Stage 0 (topologyCompiler) -> Deterministic Stage 2 IR -> Stage 3 (solveWholeProposalV2)
 * -> Stage 4 (enrichProposalWithConstructionPlans + evaluateAutonomousProposalAudit + MEP-04 check)
 * at zero LLM API cost and outputs a Markdown comparison report.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { BaseStructure, BimDocument, BimMeta, DesignProposal } from '../src/shared/bimSchema';
import { compileFloorplanTopology } from '../src/lib/topologyCompiler';
import { buildDeterministicRoomSemanticIr } from '../src/server/services/roomSemanticPlanner';
import { solveWholeProposalV2 } from '../src/lib/solver/ergonomicSolverV2';
import { enrichProposalWithConstructionPlans } from '../src/lib/constructionSync';
import { evaluateAutonomousProposalAudit } from '../src/lib/autonomousAudit';
import { runUnifiedAudit } from '../src/lib/rules/unifiedAuditEngine';

interface BenchmarkCase {
  id: string;
  label: string;
  source: 'builtin' | 'file';
  meta: BimMeta;
  base_structure: BaseStructure;
}

interface BenchmarkRow {
  id: string;
  label: string;
  source: 'builtin' | 'file';
  roomCount: number;
  furnitureCount: number;
  mustHavePreserved: boolean;
  solverMs: number;
  auditMs: number;
  tracksSummary: string;
  overall: number;
  feasibility: number;
  ergonomics: number;
  circulation: number;
  storage: number;
  daylight: number;
  hardConflicts: number;
  tightWarnings: number;
  compromises: number;
  mep04RedCount: number;
}

function makeDefaultMeta(areaM2: number): BimMeta {
  return {
    unit: 'mm',
    north_angle_deg: 0,
    usable_area_m2: areaM2,
    scale_mm_per_px: 10,
    slab_height_mm: 2800,
    floor_buildup_mm: 50,
  };
}

function makeRectRoomWalls(
  prefix: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  t = 200
) {
  return [
    { id: `${prefix}_n`, start: [x0, y0] as [number, number], end: [x1, y0] as [number, number], thickness: t, is_load_bearing: true, demolishable: false },
    { id: `${prefix}_e`, start: [x1, y0] as [number, number], end: [x1, y1] as [number, number], thickness: t, is_load_bearing: true, demolishable: false },
    { id: `${prefix}_s`, start: [x1, y1] as [number, number], end: [x0, y1] as [number, number], thickness: t, is_load_bearing: true, demolishable: false },
    { id: `${prefix}_w`, start: [x0, y1] as [number, number], end: [x0, y0] as [number, number], thickness: t, is_load_bearing: true, demolishable: false },
  ];
}

function buildBuiltinFixtures(): BenchmarkCase[] {
  // 1. Compact 2BR 68m2 (includes 2950mm tight master bedroom)
  const compact2Br: BenchmarkCase = {
    id: 'compact_2br_68m2',
    label: '紧凑刚需两房 (含2950mm主卧)',
    source: 'builtin',
    meta: makeDefaultMeta(68),
    base_structure: {
      walls: [
        // Outer perimeter: 9600 x 7200
        { id: 'w_top', start: [0, 0], end: [9600, 0], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'w_right', start: [9600, 0], end: [9600, 7200], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'w_bottom', start: [9600, 7200], end: [0, 7200], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'w_left', start: [0, 7200], end: [0, 0], thickness: 200, is_load_bearing: true, demolishable: false },
        // Internal partitions
        { id: 'w_mid_v', start: [4600, 0], end: [4600, 7200], thickness: 120, is_load_bearing: false, demolishable: true },
        { id: 'w_right_h', start: [4600, 3150], end: [9600, 3150], thickness: 120, is_load_bearing: false, demolishable: true },
        { id: 'w_bath_v', start: [7400, 3150], end: [7400, 7200], thickness: 120, is_load_bearing: false, demolishable: true },
      ],
      openings: [
        { id: 'op_entry', wall_id: 'w_bottom', type: 'entry_door', offset_from_start: 6800, width: 950, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
        { id: 'op_win_ldk', wall_id: 'w_top', type: 'window', offset_from_start: 1000, width: 2400, height: 1500, sill_height_ld: 900, swing_dir: null },
        { id: 'op_win_mbr', wall_id: 'w_top', type: 'window', offset_from_start: 6000, width: 1800, height: 1500, sill_height_ld: 900, swing_dir: null },
        { id: 'op_d_mbr', wall_id: 'w_mid_v', type: 'door', offset_from_start: 2000, width: 860, height: 2100, sill_height_ld: 0, swing_dir: 'right_in' },
        { id: 'op_d_kit', wall_id: 'w_mid_v', type: 'sliding_door', offset_from_start: 4600, width: 1100, height: 2100, sill_height_ld: 0, swing_dir: null },
        { id: 'op_d_bath', wall_id: 'w_bath_v', type: 'door', offset_from_start: 1200, width: 760, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      ],
      beams: [],
      mep_nodes: [
        { id: 'mep_flue', type: 'flue', center: [5100, 6800], radius: 180, movable: false },
        { id: 'mep_sewage', type: 'sewage_stack', center: [9200, 6800], radius: 110, movable: false },
        { id: 'mep_riser', type: 'water_riser', center: [9200, 6400], radius: 80, movable: false },
      ],
      rooms: [
        { id: 'r_ldk', original_label: '客餐厅', room_type: 'ldk', polygon: [[0, 0], [4600, 0], [4600, 7200], [0, 7200]], elevation_mm: 0, adjacent_room_ids: ['r_mbr', 'r_kit'] },
        { id: 'r_mbr', original_label: '主卧', room_type: 'bedroom', polygon: [[4600, 0], [9600, 0], [9600, 3150], [4600, 3150]], elevation_mm: 0, adjacent_room_ids: ['r_ldk'] },
        { id: 'r_kit', original_label: '厨房', room_type: 'kitchen', polygon: [[4600, 3150], [7400, 3150], [7400, 7200], [4600, 7200]], elevation_mm: -15, adjacent_room_ids: ['r_ldk', 'r_bath'] },
        { id: 'r_bath', original_label: '卫生间', room_type: 'bathroom', polygon: [[7400, 3150], [9600, 3150], [9600, 7200], [7400, 7200]], elevation_mm: -20, adjacent_room_ids: ['r_kit'] },
      ],
    },
  };

  // 2. Standard 3BR 8-room 108m2 (stress-tests 8-room solver + audit latency)
  const standard3Br: BenchmarkCase = {
    id: 'standard_3br_8rooms',
    label: '改善三房八空间 (108m2)',
    source: 'builtin',
    meta: makeDefaultMeta(108),
    base_structure: {
      walls: [
        ...makeRectRoomWalls('r1', 0, 0, 4400, 4200, 200),
        ...makeRectRoomWalls('r2', 4400, 0, 8000, 4200, 200),
        ...makeRectRoomWalls('r3', 8000, 0, 12000, 4200, 200),
        ...makeRectRoomWalls('r4', 12000, 0, 15600, 4200, 200),
        ...makeRectRoomWalls('r5', 0, 4200, 3400, 7600, 200),
        ...makeRectRoomWalls('r6', 3400, 4200, 6200, 7600, 200),
        ...makeRectRoomWalls('r7', 6200, 4200, 9000, 7600, 200),
        ...makeRectRoomWalls('r8', 9000, 4200, 11400, 7600, 200),
      ],
      openings: [
        { id: 'o_living_w', wall_id: 'r1_n', type: 'window', offset_from_start: 800, width: 2400, height: 1500, sill_height_ld: 900, swing_dir: null },
        { id: 'o_entry', wall_id: 'r1_s', type: 'entry_door', offset_from_start: 1600, width: 950, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
        { id: 'o_mbr_d', wall_id: 'r3_s', type: 'door', offset_from_start: 1600, width: 860, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
        { id: 'o_mbr_w', wall_id: 'r3_n', type: 'window', offset_from_start: 1000, width: 1800, height: 1500, sill_height_ld: 900, swing_dir: null },
        { id: 'o_br2_d', wall_id: 'r4_s', type: 'door', offset_from_start: 1200, width: 860, height: 2100, sill_height_ld: 0, swing_dir: 'right_in' },
        { id: 'o_study_d', wall_id: 'r5_n', type: 'door', offset_from_start: 1000, width: 860, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
        { id: 'o_kit_d', wall_id: 'r6_n', type: 'sliding_door', offset_from_start: 800, width: 1100, height: 2100, sill_height_ld: 0, swing_dir: null },
        { id: 'o_b1_d', wall_id: 'r7_n', type: 'door', offset_from_start: 900, width: 760, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
        { id: 'o_b2_d', wall_id: 'r8_n', type: 'door', offset_from_start: 700, width: 760, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      ],
      beams: [],
      mep_nodes: [
        { id: 'm_flue', type: 'flue', center: [3800, 7200], radius: 180, movable: false },
        { id: 'm_sew1', type: 'sewage_stack', center: [8600, 7200], radius: 110, movable: false },
        { id: 'm_sew2', type: 'sewage_stack', center: [11000, 7200], radius: 110, movable: false },
      ],
      rooms: [
        { id: 'rm_living', original_label: '客厅', room_type: 'living', polygon: [[0, 0], [4400, 0], [4400, 4200], [0, 4200]], elevation_mm: 0, adjacent_room_ids: ['rm_dining'] },
        { id: 'rm_dining', original_label: '餐厅', room_type: 'dining', polygon: [[4400, 0], [8000, 0], [8000, 4200], [4400, 4200]], elevation_mm: 0, adjacent_room_ids: ['rm_living', 'rm_kit'] },
        { id: 'rm_mbr', original_label: '主卧', room_type: 'bedroom', polygon: [[8000, 0], [12000, 0], [12000, 4200], [8000, 4200]], elevation_mm: 0, adjacent_room_ids: ['rm_bath1'] },
        { id: 'rm_br2', original_label: '次卧', room_type: 'bedroom', polygon: [[12000, 0], [15600, 0], [15600, 4200], [12000, 4200]], elevation_mm: 0, adjacent_room_ids: ['rm_mbr'] },
        { id: 'rm_study', original_label: '书房', room_type: 'study', polygon: [[0, 4200], [3400, 4200], [3400, 7600], [0, 7600]], elevation_mm: 0, adjacent_room_ids: ['rm_living'] },
        { id: 'rm_kit', original_label: '厨房', room_type: 'kitchen', polygon: [[3400, 4200], [6200, 4200], [6200, 7600], [3400, 7600]], elevation_mm: -15, adjacent_room_ids: ['rm_dining'] },
        { id: 'rm_bath1', original_label: '主卫', room_type: 'bathroom', polygon: [[6200, 4200], [9000, 4200], [9000, 7600], [6200, 7600]], elevation_mm: -20, adjacent_room_ids: ['rm_mbr'] },
        { id: 'rm_bath2', original_label: '客卫', room_type: 'bathroom', polygon: [[9000, 4200], [11400, 4200], [11400, 7600], [9000, 7600]], elevation_mm: -20, adjacent_room_ids: ['rm_br2'] },
      ],
    },
  };

  // 3. Oblique 45-degree chamfered living room
  const obliqueLoft: BenchmarkCase = {
    id: 'oblique_45deg_chamfer',
    label: '45°斜墙异形客厅',
    source: 'builtin',
    meta: makeDefaultMeta(36),
    base_structure: {
      walls: [
        { id: 'ow1', start: [0, 0], end: [4200, 0], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'ow2', start: [4200, 0], end: [6200, 2000], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'ow3', start: [6200, 2000], end: [6200, 5200], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'ow4', start: [6200, 5200], end: [0, 5200], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'ow5', start: [0, 5200], end: [0, 0], thickness: 200, is_load_bearing: true, demolishable: false },
      ],
      openings: [
        { id: 'oo_entry', wall_id: 'ow4', type: 'entry_door', offset_from_start: 4200, width: 950, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
        { id: 'oo_win', wall_id: 'ow2', type: 'window', offset_from_start: 500, width: 1600, height: 1500, sill_height_ld: 900, swing_dir: null },
      ],
      beams: [],
      mep_nodes: [],
      rooms: [
        {
          id: 'rm_oblique_ldk',
          original_label: '异形客餐厅',
          room_type: 'ldk',
          polygon: [[0, 0], [4200, 0], [6200, 2000], [6200, 5200], [0, 5200]],
          elevation_mm: 0,
          adjacent_room_ids: [],
        },
      ],
    },
  };

  // 4. Extreme 1800x1800 tight bedroom (No-Silent-Deletion stress test)
  const extremeTight: BenchmarkCase = {
    id: 'extreme_tight_1800',
    label: '极限小房 (1800×1800零删减)',
    source: 'builtin',
    meta: makeDefaultMeta(3.24),
    base_structure: {
      walls: makeRectRoomWalls('et', 0, 0, 2000, 2000, 200),
      openings: [
        { id: 'et_door', wall_id: 'et_s', type: 'door', offset_from_start: 600, width: 800, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      ],
      beams: [],
      mep_nodes: [],
      rooms: [
        {
          id: 'rm_tiny_br',
          original_label: '极限次卧',
          room_type: 'bedroom',
          polygon: [[0, 0], [2000, 0], [2000, 2000], [0, 2000]],
          elevation_mm: 0,
          adjacent_room_ids: [],
        },
      ],
    },
  };

  return [compact2Br, standard3Br, obliqueLoft, extremeTight];
}

function loadExternalCases(evalDir: string): BenchmarkCase[] {
  if (!fs.existsSync(evalDir)) return [];
  const files = fs
    .readdirSync(evalDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const cases: BenchmarkCase[] = [];
  for (const file of files) {
    try {
      const fullPath = path.join(evalDir, file);
      const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      const base: BaseStructure | undefined = raw?.base_structure;
      const meta: BimMeta | undefined = raw?.meta;
      if (!base || !Array.isArray(base.walls) || !Array.isArray(base.rooms)) continue;
      const id = path.basename(file, '.json');
      cases.push({
        id,
        label: raw?.label || raw?.meta?.project_name || id,
        source: 'file',
        meta: meta || makeDefaultMeta(80),
        base_structure: base,
      });
    } catch {
      // Skip malformed JSON files gracefully
    }
  }
  return cases;
}

function runBenchmarkCase(bc: BenchmarkCase): BenchmarkRow {
  const topology = compileFloorplanTopology(bc.base_structure, null, bc.meta);
  const roomIrs = Object.fromEntries(
    topology.rooms.map((room) => [room.room_id, buildDeterministicRoomSemanticIr(room)])
  );

  const solveResult = solveWholeProposalV2({
    topology,
    roomIrs,
    seed: 20260401,
  });

  const mustHavePreserved = Object.values(solveResult.room_results).every(
    (r) => r.output_must_have_count === r.input_must_have_count
  );

  const draftProposal: DesignProposal = {
    proposal_id: `bench_${bc.id}`,
    proposal_name: `Benchmark ${bc.id}`,
    design_rationale: 'Offline CLI benchmark',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: solveResult.placements,
    room_semantic_irs: roomIrs,
    focal_axes: solveResult.focal_axes,
    planner_engine: 'v2',
  };

  const enriched = enrichProposalWithConstructionPlans(bc.meta, bc.base_structure, draftProposal, {
    preserveManualMep: false,
    focalAxes: solveResult.focal_axes,
  }).proposal;

  const tAudit0 = performance.now();
  const audit = evaluateAutonomousProposalAudit({
    meta: bc.meta,
    base: bc.base_structure,
    proposal: enriched,
    postTopology: topology,
    roomIrs,
    solveResult,
  });
  const auditMs = Math.round((performance.now() - tAudit0) * 100) / 100;

  const doc: BimDocument = {
    meta: bc.meta,
    base_structure: bc.base_structure,
    design_proposals: [{ ...enriched, audit_report: audit }],
  };
  const unified = runUnifiedAudit(doc, doc.design_proposals[0], {
    ruleIds: ['MEP-04'],
    includeBlueChecklist: false,
  });
  const mep04RedCount = unified.issues.filter(
    (i) => i.ruleCode === 'MEP-04' && i.severity === 'red'
  ).length;

  const trackCounts: Record<string, number> = {};
  for (const t of Object.values(solveResult.winning_track_by_room)) {
    trackCounts[t] = (trackCounts[t] || 0) + 1;
  }
  const tracksSummary = Object.entries(trackCounts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([t, c]) => `${t}:${c}`)
    .join(' ');

  return {
    id: bc.id,
    label: bc.label,
    source: bc.source,
    roomCount: topology.rooms.length,
    furnitureCount: solveResult.placements.length,
    mustHavePreserved,
    solverMs: solveResult.solver_elapsed_ms,
    auditMs,
    tracksSummary: tracksSummary || '-',
    overall: audit.scores.overall,
    feasibility: audit.scores.feasibility,
    ergonomics: audit.scores.ergonomics,
    circulation: audit.scores.circulation,
    storage: audit.scores.storage_efficiency,
    daylight: audit.scores.daylight_sightline,
    hardConflicts: audit.hard_conflicts.length,
    tightWarnings: audit.tight_warnings.length,
    compromises: audit.practical_compromises.length,
    mep04RedCount,
  };
}

function formatMarkdownReport(rows: BenchmarkRow[], evalDir: string, externalCount: number): string {
  const lines: string[] = [
    '# Build4D Neuro-Symbolic V2 — Offline CLI Benchmark Report',
    '',
    `- Eval Directory: \`${evalDir}\` (${externalCount} external floorplan JSONs loaded, ${rows.length - externalCount} built-in fixtures)`,
    `- Deterministic Seed: \`20260401\``,
    '',
    '| Case ID | 户型说明 | 房间 | 家具 | 零删减 | 求解(ms) | 审计(ms) | 胜出轨道 | 综合分 | 可行/工学/动线/收纳/采光 | 硬冲突/紧凑/妥协 | MEP-04红牌 |',
    '| --- | --- | ---: | ---: | :---: | ---: | ---: | --- | ---: | --- | --- | ---: |',
  ];

  for (const r of rows) {
    const scores = `${r.feasibility}/${r.ergonomics}/${r.circulation}/${r.storage}/${r.daylight}`;
    const issues = `${r.hardConflicts}/${r.tightWarnings}/${r.compromises}`;
    lines.push(
      `| \`${r.id}\` | ${r.label} | ${r.roomCount} | ${r.furnitureCount} | ${r.mustHavePreserved ? 'PASS' : 'FAIL'} | ${r.solverMs.toFixed(2)} | ${r.auditMs.toFixed(2)} | ${r.tracksSummary} | **${r.overall}** | ${scores} | ${issues} | ${r.mep04RedCount} |`
    );
  }

  const avgOverall =
    rows.reduce((s, r) => s + r.overall, 0) / Math.max(1, rows.length);
  const maxSolverMs = Math.max(...rows.map((r) => r.solverMs));
  const maxAuditMs = Math.max(...rows.map((r) => r.auditMs));
  const totalMep04Red = rows.reduce((s, r) => s + r.mep04RedCount, 0);
  const allZeroDeletion = rows.every((r) => r.mustHavePreserved);

  lines.push(
    '',
    '## Summary',
    `- Cases evaluated: **${rows.length}**`,
    `- Average Overall Score: **${avgOverall.toFixed(1)} / 100**`,
    `- Max Solver Latency: **${maxSolverMs.toFixed(2)}ms** (budget <= 300ms)`,
    `- Max Audit Latency: **${maxAuditMs.toFixed(2)}ms** (budget < 15ms)`,
    `- Zero-Silent-Deletion Invariant: **${allZeroDeletion ? 'PASS (100%)' : 'FAIL'}**`,
    `- Total MEP-04 Red Cards: **${totalMep04Red}**`
  );

  return lines.join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const dirArg = args.find((a) => a.startsWith('--dir='))?.slice('--dir='.length);
  const outArg = args.find((a) => a.startsWith('--out='))?.slice('--out='.length);
  const evalDir = path.resolve(process.cwd(), dirArg || 'benchmarks/planner-eval');

  const externalCases = loadExternalCases(evalDir);
  const allCases = [...buildBuiltinFixtures(), ...externalCases];
  const rows = allCases.map(runBenchmarkCase);
  const report = formatMarkdownReport(rows, evalDir, externalCases.length);

  console.log(report);

  if (outArg) {
    const outPath = path.resolve(process.cwd(), outArg);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${report}\n`, 'utf8');
    console.log(`\nReport written to: ${outPath}`);
  }

  // Hard invariant gates
  const failedZeroDel = rows.filter((r) => !r.mustHavePreserved);
  if (failedZeroDel.length > 0) {
    console.error(
      `\n[BENCHMARK FAIL] Silent deletion detected in: ${failedZeroDel.map((r) => r.id).join(', ')}`
    );
    process.exit(1);
  }
}

main();
