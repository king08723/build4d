import assert from 'node:assert/strict';
import type { BaseStructure, PostRenovationRoom, Room } from '../../shared/bimSchema';
import { applySubdividedPrivateRoomLabels } from '../roomTopology';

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

// ---------------------------------------------------------------------------
// PR #5B note ② — regression coverage for applySubdividedPrivateRoomLabels
// (Stage 1 切割片改标：小面积 / 无窗 / 无独立门 的卧室·书房切割片自动改标为
//  衣帽间 / 储物间，避免 Stage 2 重复摆放床位)。
// ---------------------------------------------------------------------------

function makeBase(
  over: Partial<BaseStructure> & { rooms: BaseStructure['rooms'] }
): BaseStructure {
  return {
    walls: [],
    openings: [],
    beams: [],
    mep_nodes: [],
    ...over,
  };
}

function makePiece(
  id: string,
  over: Partial<PostRenovationRoom> = {}
): PostRenovationRoom {
  return {
    id,
    label: '主卧',
    function_kind: 'bedroom',
    polygon: [
      [0, 0],
      [3000, 0],
      [3000, 3000],
      [0, 3000],
    ],
    area_m2: 9,
    elevation_mm: 0,
    base_room_ids: ['r_bed'],
    is_wet_zone: false,
    source: 'reconstructed',
    ...over,
  };
}

const BED_BASE_ROOM: Room = {
  id: 'r_bed',
  original_label: '主卧',
  polygon: [
    [0, 0],
    [4000, 0],
    [4000, 3000],
    [0, 3000],
  ],
  elevation_mm: 0,
  adjacent_room_ids: [],
};

test('卧室切割片：主管保留，小片无窗改标为衣帽间', () => {
  const main = makePiece('pr_main', { area_m2: 20 });
  const small = makePiece('pr_small', { area_m2: 4, label: '主卧', function_kind: 'bedroom' });
  const base = makeBase({ rooms: [BED_BASE_ROOM] });

  applySubdividedPrivateRoomLabels([main, small], base);

  assert.equal(small.label, '衣帽间');
  assert.equal(small.function_kind, 'storage');
  assert.equal(small.is_wet_zone, false);
  // 面积最大的主管保有原卧室标签，不会被误改
  assert.equal(main.label, '主卧');
  assert.equal(main.function_kind, 'bedroom');
});

test('书房切割片：小片无窗改标为储物间', () => {
  const studyBase = { ...BED_BASE_ROOM, id: 'r_study', original_label: '书房' };
  const main = makePiece('pr_main', {
    area_m2: 10,
    base_room_ids: ['r_study'],
    label: '书房',
    function_kind: 'study',
  });
  const small = makePiece('pr_small', {
    area_m2: 3,
    base_room_ids: ['r_study'],
    label: '书房',
    function_kind: 'study',
  });
  const base = makeBase({ rooms: [studyBase] });

  applySubdividedPrivateRoomLabels([main, small], base);

  assert.equal(small.label, '储物间');
  assert.equal(small.function_kind, 'storage');
});

test('切割片贴外窗（faceTouchesExteriorWindow）则不改标', () => {
  const main = makePiece('pr_main', {
    area_m2: 20,
    polygon: [
      [0, 0],
      [2000, 0],
      [2000, 3000],
      [0, 3000],
    ],
  });
  // 右侧窄条，右边缘与外窗重合
  const small = makePiece('pr_small', {
    area_m2: 4,
    polygon: [
      [2000, 0],
      [3000, 0],
      [3000, 3000],
      [2000, 3000],
    ],
  });
  const base = makeBase({
    rooms: [BED_BASE_ROOM],
    walls: [
      {
        id: 'w_e',
        start: [3000, 0],
        end: [3000, 3000],
        thickness: 200,
        is_load_bearing: false,
        demolishable: true,
      },
    ],
    openings: [
      {
        id: 'op_win',
        wall_id: 'w_e',
        type: 'window',
        offset_from_start: 500,
        width: 1000,
        height: 1500,
        sill_height_ld: 900,
        swing_dir: null,
      },
    ],
  });

  applySubdividedPrivateRoomLabels([main, small], base);

  // 有外窗的小切割片不视为衣帽间/储物间
  assert.notEqual(small.label, '衣帽间');
  assert.notEqual(small.label, '储物间');
});

test('切割片占比 >45% 或面积 >12㎡ 不改标', () => {
  const base = makeBase({ rooms: [BED_BASE_ROOM] });

  // 占比 9/19 ≈ 47% > 45% → 保留
  const bigRatioSmall = makePiece('pr_ratio', { area_m2: 9 });
  const bigRatioMain = makePiece('pr_ratio_main', { area_m2: 10 });
  const rooms1 = [bigRatioMain, bigRatioSmall];
  applySubdividedPrivateRoomLabels(rooms1, base);
  assert.equal(bigRatioSmall.label, '主卧');

  // 面积 13㎡ > 12㎡ → 保留（尽管占比 13/33 ≈ 39% < 45%）
  const bigAreaSmall = makePiece('pr_area', { area_m2: 13 });
  const bigAreaMain = makePiece('pr_area_main', { area_m2: 20 });
  const rooms2 = [bigAreaMain, bigAreaSmall];
  applySubdividedPrivateRoomLabels(rooms2, base);
  assert.equal(bigAreaSmall.label, '主卧');
});

test('非卧室/书房基座房（客厅）即使拆分也不改标', () => {
  const livingBase = { ...BED_BASE_ROOM, id: 'r_liv', original_label: '客厅' };
  const main = makePiece('pr_main', {
    area_m2: 20,
    base_room_ids: ['r_liv'],
    label: '客厅',
    function_kind: 'living',
  });
  const small = makePiece('pr_small', {
    area_m2: 4,
    base_room_ids: ['r_liv'],
    label: '客厅',
    function_kind: 'living',
  });
  const base = makeBase({ rooms: [livingBase] });

  applySubdividedPrivateRoomLabels([main, small], base);

  assert.equal(small.label, '客厅');
  assert.equal(small.function_kind, 'living');
});

test('单个未拆分房间不改标', () => {
  const single = makePiece('pr_single', { area_m2: 9 });
  const base = makeBase({ rooms: [BED_BASE_ROOM] });

  applySubdividedPrivateRoomLabels([single], base);

  assert.equal(single.label, '主卧');
  assert.equal(single.function_kind, 'bedroom');
});

console.log(`\nALL ROOM-TOPOLOGY SUBDIVISION TESTS PASSED (${passed}/${passed})`);