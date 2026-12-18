import assert from 'node:assert/strict';
import type { BaseStructure } from '../../shared/bimSchema';
import { compileFloorplanTopology } from '../topologyCompiler';

let passed = 0;

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

/**
 * PR #5A 回归夹具：同一 face 上被拆成两段共线内嵌墙（stub + main）的房间隔墙。
 *
 * r_a(客厅) 位于西侧，r_b(卧室) 位于东侧，分隔面 x=2400 由两条共线墙组成：
 *   w_stub (2400,0)  -> (2400,1400)  承载平开门 op_stub_door（swing 'left_out'，wall 方向 +Y => 向 +X 摆入 r_b）
 *   w_main (2400,1400)-> (2400,4000) 承载推拉门 op_sliding
 *
 * 修复前 matchHostWallForRoomEdge 只取分最高的宿主墙（w_main），w_stub 上的门洞
 * 不会投影到两侧房间的 wall_segments —— 能量模型看不到该 keepout，沙发可穿过门洞。
 * 修复后 matchHostWallsForRoomEdge 返回全部共线墙，两墙开洞都必须出现在两侧房间。
 */
function makeInteriorStubBase(): BaseStructure {
  return {
    walls: [
      // r_a 外围护（承重）
      { id: 'w_n_a', start: [0, 0], end: [2400, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_s_a', start: [0, 4000], end: [2400, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_a_w', start: [0, 0], end: [0, 4000], thickness: 200, is_load_bearing: true, demolishable: false },
      // r_b 外围护（承重）
      { id: 'w_n_b', start: [2400, 0], end: [6000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_s_b', start: [2400, 4000], end: [6000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_e_b', start: [6000, 0], end: [6000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      // 分隔面 x=2400：同一 face 拆成两段共线内嵌墙
      { id: 'w_stub', start: [2400, 0], end: [2400, 1400], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_main', start: [2400, 1400], end: [2400, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    openings: [
      // stub 墙上的平开门：wall 方向 (0,+Y) => frame.n=(-1,0)，'left_out' dirY=-1 => swingNormal=(+1,0)，摆入 r_b
      {
        id: 'op_stub_door',
        wall_id: 'w_stub',
        type: 'door',
        offset_from_start: 250,
        width: 860,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: 'left_out',
      },
      // main 墙上的推拉门
      {
        id: 'op_sliding',
        wall_id: 'w_main',
        type: 'sliding_door',
        offset_from_start: 600,
        width: 1800,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: null,
      },
      // r_a 入户门：wall 方向 (0,+Y)，'left_out' => swingNormal=(+1,0)，摆入 r_a
      {
        id: 'op_entry',
        wall_id: 'w_a_w',
        type: 'entry_door',
        offset_from_start: 500,
        width: 900,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: 'left_out',
      },
      // r_b 东墙外窗
      {
        id: 'op_win_b',
        wall_id: 'w_e_b',
        type: 'window',
        offset_from_start: 1200,
        width: 1800,
        height: 1500,
        sill_height_ld: 900,
        swing_dir: null,
      },
    ],
    beams: [],
    mep_nodes: [],
    rooms: [
      {
        id: 'r_a',
        original_label: '客厅',
        polygon: [
          [0, 0],
          [2400, 0],
          [2400, 4000],
          [0, 4000],
        ],
        elevation_mm: 0,
        adjacent_room_ids: ['r_b'],
      },
      {
        id: 'r_b',
        original_label: '卧室',
        polygon: [
          [2400, 0],
          [6000, 0],
          [6000, 4000],
          [2400, 4000],
        ],
        elevation_mm: 0,
        adjacent_room_ids: ['r_a'],
      },
    ],
  };
}

test('1. 同 face 两段共线内嵌墙的开洞都出现在两侧房间的 wall_segments（hostWallIds 全宿主投影）', () => {
  const topo = compileFloorplanTopology(makeInteriorStubBase(), null, {
    slab_height_mm: 2800,
    floor_buildup_mm: 50,
  });

  assert.equal(topo.rooms.length, 2);

  const roomA = topo.rooms.find((r) => r.room_id === 'r_a')!;
  const roomB = topo.rooms.find((r) => r.room_id === 'r_b')!;
  assert.ok(roomA, 'r_a compiled');
  assert.ok(roomB, 'r_b compiled');

  // 两侧都应生成面向分隔面的墙段（最佳宿主为 w_main，但须承载全部共线墙开洞）
  const segA = roomA.wall_segments.find((s) => s.source_wall_id === 'w_main')!;
  const segB = roomB.wall_segments.find((s) => s.source_wall_id === 'w_main')!;
  assert.ok(segA, 'r_a must have a segment on the interior divider');
  assert.ok(segB, 'r_b must have a segment on the interior divider');
  assert.equal(segA.cardinal_hint, 'E');
  assert.equal(segB.cardinal_hint, 'W');

  for (const [label, seg] of [
    ['r_a', segA],
    ['r_b', segB],
  ] as const) {
    const ids = seg.openings.map((o) => o.opening_id);
    assert.ok(
      ids.includes('op_stub_door'),
      `${label} divider segment must project the door hosted by the co-linear w_stub (got: ${ids.join(', ')})`
    );
    assert.ok(
      ids.includes('op_sliding'),
      `${label} divider segment must project the sliding door hosted by w_main (got: ${ids.join(', ')})`
    );
    assert.equal(seg.openings.length, 2, `${label} divider segment should only carry the two real openings`);
  }

  // 两段共线墙均为可拆内嵌墙
  assert.ok(topo.demolishable_wall_ids.includes('w_stub'));
  assert.ok(topo.demolishable_wall_ids.includes('w_main'));
});

test('2. stub 门 swing_into_this_room 按房间侧分辨：卧室侧 true/客厅侧 false，且卧室侧 keepout 深度≥门宽', () => {
  const topo = compileFloorplanTopology(makeInteriorStubBase(), null, {
    slab_height_mm: 2800,
    floor_buildup_mm: 50,
  });

  const segA = topo.rooms.find((r) => r.room_id === 'r_a')!.wall_segments.find(
    (s) => s.source_wall_id === 'w_main'
  )!;
  const segB = topo.rooms.find((r) => r.room_id === 'r_b')!.wall_segments.find(
    (s) => s.source_wall_id === 'w_main'
  )!;

  const doorA = segA.openings.find((o) => o.opening_id === 'op_stub_door')!;
  const doorB = segB.openings.find((o) => o.opening_id === 'op_stub_door')!;
  assert.ok(doorA, 'op_stub_door present on r_a side');
  assert.ok(doorB, 'op_stub_door present on r_b side');

  assert.equal(doorA.swing_into_this_room, false, 'stub door swings away from r_a (客厅)');
  assert.equal(doorB.swing_into_this_room, true, 'stub door swings into r_b (卧室)');
  assert.ok(doorB.door_keepout_depth_mm >= 860, `r_b-side keepout depth ≥ door width, got ${doorB.door_keepout_depth_mm}`);
  assert.equal(doorA.door_keepout_depth_mm, 300);

  // 入口门摆入 r_a：同向 wall (0,+Y)，'left_out' => +X
  const entrySeg = topo.rooms.find((r) => r.room_id === 'r_a')!.wall_segments.find(
    (s) => s.source_wall_id === 'w_a_w'
  )!;
  assert.ok(entrySeg, 'r_a west wall segment exists');
  const entryOp = entrySeg.openings.find((o) => o.opening_id === 'op_entry')!;
  assert.ok(entryOp, 'entry door projected onto r_a west wall');
  assert.equal(entryOp.swing_into_this_room, true, 'entry door swings into r_a');
});

test('3. portals 正确连通：stub 门/推拉门 r_a↔r_b，入户门 EXTERIOR↔r_a', () => {
  const topo = compileFloorplanTopology(makeInteriorStubBase(), null, {
    slab_height_mm: 2800,
    floor_buildup_mm: 50,
  });

  const stubPortal = topo.portals.find((p) => p.opening_id === 'op_stub_door');
  assert.ok(stubPortal, 'stub door portal exists');
  assert.equal(stubPortal.kind, 'hinged_door');
  assert.equal(stubPortal.room_a_id, 'r_a');
  assert.equal(stubPortal.room_b_id, 'r_b');
  assert.ok(stubPortal.clear_passage_mm >= 700, `clear passage ≥ 700, got ${stubPortal.clear_passage_mm}`);

  const slidingPortal = topo.portals.find((p) => p.opening_id === 'op_sliding');
  assert.ok(slidingPortal, 'sliding door portal exists');
  assert.equal(slidingPortal.kind, 'sliding_door');
  assert.equal(slidingPortal.room_a_id, 'r_a');
  assert.equal(slidingPortal.room_b_id, 'r_b');

  const entryPortal = topo.portals.find((p) => p.opening_id === 'op_entry');
  assert.ok(entryPortal, 'entry door portal exists');
  assert.equal(entryPortal.kind, 'entry_door');
  assert.ok(
    entryPortal.room_a_id === 'EXTERIOR' || entryPortal.room_b_id === 'EXTERIOR',
    'entry door connects EXTERIOR to interior'
  );
  assert.ok(
    entryPortal.room_a_id === 'r_a' || entryPortal.room_b_id === 'r_a',
    'entry door connects to r_a'
  );

  // r_a 与 r_b 之间既已由门洞连通，不得再报 open_span
  assert.ok(
    !topo.portals.some(
      (p) => p.kind === 'open_span' && p.room_a_id === 'r_a' && p.room_b_id === 'r_b'
    ),
    'no spurious open_span portal between r_a and r_b'
  );
});

console.log(`\nALL TOPOLOGY COMPILER INTERIOR STUB TESTS PASSED (${passed}/3)\n`);