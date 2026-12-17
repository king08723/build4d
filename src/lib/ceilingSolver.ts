import {
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BaseStructure,
  type Beam,
  type BimMeta,
  type CeilingPlanData,
  type CeilingZone,
  type ClusterFocalAxis,
  type CurtainBox,
  type DesignProposal,
  type FurnitureBlock,
  type HvacVent,
  type LightingCircuit,
  type LuminairePoint,
  type Point2D,
  type PostRenovationRoom,
  type Wall,
  polygonCentroid,
  wallLengthMm,
} from '../shared/bimSchema';
import { pointInPolygon2D, reconstructPostRenovationRooms } from './roomTopology';
import { isOpeningDemolished } from './wallGeometry';

function bboxOfPolygon(poly: Point2D[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

function pointDistanceToSegment(pt: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq));
  return Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
}

export function isPointBlockedByObstacles(
  pt: Point2D,
  beams: Beam[],
  vents: HvacVent[],
  clearanceMm = 110
): boolean {
  for (const b of beams) {
    if (pointDistanceToSegment(pt, b.start, b.end) < b.width_lk / 2 + clearanceMm) {
      return true;
    }
  }
  for (const v of vents) {
    const rad = ((-v.rotation_deg % 360) * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const dx = pt[0] - v.center[0];
    const dy = pt[1] - v.center[1];
    const lx = Math.abs(dx * c - dy * s);
    const ly = Math.abs(dx * s + dy * c);
    if (lx < v.width_mm / 2 + clearanceMm && ly < v.depth_mm / 2 + clearanceMm) {
      return true;
    }
  }
  return false;
}

/** Shifts a proposed luminaire position slightly along orthogonal axes if it collides with a beam or HVAC vent */
function avoidCeilingObstacles(
  pt: Point2D,
  roomPoly: Point2D[],
  beams: Beam[],
  vents: HvacVent[]
): { position: Point2D; shifted: boolean } {
  if (!isPointBlockedByObstacles(pt, beams, vents, 95)) {
    return { position: [Math.round(pt[0] / 10) * 10, Math.round(pt[1] / 10) * 10], shifted: false };
  }
  const offsets: Point2D[] = [
    [0, 260],
    [0, -260],
    [260, 0],
    [-260, 0],
    [0, 420],
    [0, -420],
    [420, 0],
    [-420, 0],
    [260, 260],
    [-260, -260],
  ];
  for (const [ox, oy] of offsets) {
    const cand: Point2D = [Math.round((pt[0] + ox) / 10) * 10, Math.round((pt[1] + oy) / 10) * 10];
    if (pointInPolygon2D(cand, roomPoly) && !isPointBlockedByObstacles(cand, beams, vents, 80)) {
      return { position: cand, shifted: true };
    }
  }
  return { position: [Math.round(pt[0] / 10) * 10, Math.round(pt[1] / 10) * 10], shifted: false };
}

function localToWorld(item: FurnitureBlock, lx: number, ly: number): Point2D {
  const rad = ((item.rotation_deg % 360) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    Math.round((item.insert_point[0] + lx * c - ly * s) / 10) * 10,
    Math.round((item.insert_point[1] + lx * s + ly * c) / 10) * 10,
  ];
}

function makeControlArc(from: Point2D, to: Point2D, bowSign = 1): { from: Point2D; control: Point2D; to: Point2D } {
  const mx = (from[0] + to[0]) / 2;
  const my = (from[1] + to[1]) / 2;
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dist = Math.hypot(dx, dy) || 1;
  const bow = Math.min(420, Math.max(160, dist * 0.22)) * bowSign;
  const nx = -dy / dist;
  const ny = dx / dist;
  return {
    from,
    control: [Math.round(mx + nx * bow), Math.round(my + ny * bow)],
    to,
  };
}

/**
 * Deterministic Ceiling Elevation, Curtain Pelmet, HVAC Soffit & Anti-Glare Lighting Solver (A-06 / A-07).
 * - Computes Z-axis ceiling finish heights based on structural slab height, floor build-up, and beam LK/LG
 * - Automatically generates HVAC/ERV perimeter soffits, supply/return vents, and 450x450 inspection hatches
 * - Generates window-mounted concealed curtain boxes (200mm dual-track / 250mm motorized)
 * - Places glare-free luminaires anchored to furniture & room axes while avoiding beam & vent collisions
 * - Builds 1-way / 2-way lighting control circuits and curved CAD switching arcs
 */
export function generateCeilingAndLightingPlan(
  meta: BimMeta,
  base: BaseStructure,
  proposal: DesignProposal,
  providedPostRooms?: PostRenovationRoom[],
  providedFocalAxes?: ClusterFocalAxis[]
): CeilingPlanData {
  const slabHeight =
    meta.slab_height_mm && meta.slab_height_mm >= 2400 ? meta.slab_height_mm : DEFAULT_SLAB_HEIGHT_MM;
  const floorBuildup =
    meta.floor_buildup_mm && meta.floor_buildup_mm >= 20 ? meta.floor_buildup_mm : DEFAULT_FLOOR_BUILDUP_MM;
  const netRawHeight = slabHeight - floorBuildup;

  const postRooms = providedPostRooms || reconstructPostRenovationRooms(base, proposal);
  const focalAxes = providedFocalAxes ?? proposal.focal_axes ?? [];
  const wallMap = new Map<string, Wall>();
  for (const w of base.walls) wallMap.set(w.id, w);

  const zones: CeilingZone[] = [];
  const curtainBoxes: CurtainBox[] = [];
  const hvacVents: HvacVent[] = [];
  const luminaires: LuminairePoint[] = [];
  const circuits: LightingCircuit[] = [];

  // Overall plan centroid for determining interior normal of exterior window walls
  const allPts = base.walls.flatMap((w) => [w.start, w.end]);
  const planCenter: Point2D =
    allPts.length > 0
      ? [
          allPts.reduce((s, p) => s + p[0], 0) / allPts.length,
          allPts.reduce((s, p) => s + p[1], 0) / allPts.length,
        ]
      : [5000, 4000];

  // 1. Curtain Pelmets (窗帘盒) derived from all active exterior windows & bay windows
  let cbSeq = 1;
  const activeWindows = base.openings.filter(
    (o) =>
      !isOpeningDemolished(o, wallMap.get(o.wall_id), proposal) &&
      (o.type === 'window' || o.type === 'bay_window' || o.type === 'french_window')
  );
  for (const win of activeWindows) {
    const wall = wallMap.get(win.wall_id);
    if (!wall) continue;
    const len = wallLengthMm(wall.start, wall.end);
    if (len < 300) continue;
    const ux = (wall.end[0] - wall.start[0]) / len;
    const uy = (wall.end[1] - wall.start[1]) / len;
    const nx = -uy;
    const ny = ux;

    const startOff = Math.max(120, win.offset_from_start - 220);
    const endOff = Math.min(len - 120, win.offset_from_start + win.width + 220);
    const boxLen = Math.round(endOff - startOff);
    if (boxLen < 400) continue;

    const midX = wall.start[0] + ux * ((startOff + endOff) / 2);
    const midY = wall.start[1] + uy * ((startOff + endOff) / 2);
    const inwardSign = (planCenter[0] - midX) * nx + (planCenter[1] - midY) * ny >= 0 ? 1 : -1;

    const motorized = win.width >= 1800;
    const boxDepth = motorized ? 250 : 200;
    const innerFace = wall.thickness / 2;

    const p1: Point2D = [
      Math.round(wall.start[0] + ux * startOff + inwardSign * nx * innerFace),
      Math.round(wall.start[1] + uy * startOff + inwardSign * ny * innerFace),
    ];
    const p2: Point2D = [
      Math.round(wall.start[0] + ux * endOff + inwardSign * nx * innerFace),
      Math.round(wall.start[1] + uy * endOff + inwardSign * ny * innerFace),
    ];
    const p3: Point2D = [
      Math.round(p2[0] + inwardSign * nx * boxDepth),
      Math.round(p2[1] + inwardSign * ny * boxDepth),
    ];
    const p4: Point2D = [
      Math.round(p1[0] + inwardSign * nx * boxDepth),
      Math.round(p1[1] + inwardSign * ny * boxDepth),
    ];

    curtainBoxes.push({
      id: `cb_${String(cbSeq++).padStart(2, '0')}`,
      opening_id: win.id,
      polygon: [p1, p2, p3, p4],
      width_mm: boxDepth,
      length_mm: boxLen,
      motorized,
      finish_elevation_mm: netRawHeight,
      label: motorized ? `电动双轨窗帘盒 W=${boxDepth}` : `暗藏窗帘盒 W=${boxDepth}`,
    });
  }

  // 2. Per-Room Ceiling Zones, HVAC Perimeter Soffits & Beam-Aware Elevations
  let zoneSeq = 1;
  let ventSeq = 1;
  let lightSeq = 1;
  let circuitSeq = 1;

  const switches = (proposal.mep_points || []).filter((p) => p.kind === 'switch_panel');
  const bedsidePoints = (proposal.mep_points || []).filter((p) => p.label.includes('床头'));

  for (const room of postRooms) {
    const bb = bboxOfPolygon(room.polygon);
    const roomW = bb.maxX - bb.minX;
    const roomH = bb.maxY - bb.minY;
    const centroid = polygonCentroid(room.polygon);
    const furnInRoom = proposal.furniture_blocks.filter((f) => pointInPolygon2D(f.insert_point, room.polygon));
    const roomFocalAxes = focalAxes.filter(
      (ax) =>
        ax.room_id === room.id ||
        (room.base_room_ids && room.base_room_ids.includes(ax.room_id)) ||
        pointInPolygon2D(ax.center, room.polygon)
    );

    // Find beams intersecting this room's bounding box
    const roomBeams = base.beams.filter((b) => {
      const bMinX = Math.min(b.start[0], b.end[0]) - b.width_lk;
      const bMaxX = Math.max(b.start[0], b.end[0]) + b.width_lk;
      const bMinY = Math.min(b.start[1], b.end[1]) - b.width_lk;
      const bMaxY = Math.max(b.start[1], b.end[1]) + b.width_lk;
      return bMaxX > bb.minX + 150 && bMinX < bb.maxX - 150 && bMaxY > bb.minY + 150 && bMinY < bb.maxY - 150;
    });
    const maxBeamLg = roomBeams.reduce((m, b) => Math.max(m, b.height_lg), 0);

    // 2a. Main Ceiling Zone Elevation
    if (room.function_kind === 'kitchen' || room.function_kind === 'bathroom') {
      const targetElev = Math.min(2400, netRawHeight - 280);
      zones.push({
        id: `cz_${String(zoneSeq++).padStart(2, '0')}`,
        room_id: room.id,
        room_label: room.label,
        kind: 'wet_aluminum',
        polygon: room.polygon,
        drop_mm: netRawHeight - targetElev,
        finish_elevation_mm: targetElev,
        material_label: room.function_kind === 'bathroom' ? '蜂窝大板 / 防水石膏板' : '防油污铝扣板吊顶',
        note: `净高 H=+${targetElev}mm`,
      });
    } else {
      // Dry living/bedroom/study/corridor: flat ceiling with no-main-light recess or beam leveling
      const flatDrop = maxBeamLg > 0 && maxBeamLg <= 220 ? maxBeamLg + 30 : 120;
      const flatElev = netRawHeight - flatDrop;
      zones.push({
        id: `cz_${String(zoneSeq++).padStart(2, '0')}`,
        room_id: room.id,
        room_label: room.label,
        kind: 'flat_main',
        polygon: room.polygon,
        drop_mm: flatDrop,
        finish_elevation_mm: flatElev,
        material_label: '轻钢龙骨双层石膏板平顶',
        note: maxBeamLg > 220 ? `避主梁 LG${maxBeamLg} 局部包梁` : `全屋平顶 H=+${flatElev}mm`,
      });

      // 2b. Central AC / ERV Perimeter Soffit (边吊藏风口) for living/LDK/bedrooms/study >= 6.5m²
      const needsHvac =
        room.area_m2 >= 6.5 &&
        (room.function_kind === 'living' ||
          room.function_kind === 'ldk' ||
          room.function_kind === 'dining' ||
          room.function_kind === 'bedroom' ||
          room.function_kind === 'study');

      if (needsHvac && Math.min(roomW, roomH) >= 2200) {
        // Choose interior edge opposite to exterior window curtain box
        const soffitDepth = 620;
        const hvacDrop = Math.max(320, Math.min(380, maxBeamLg > 280 ? maxBeamLg + 20 : 320));
        const hvacElev = netRawHeight - hvacDrop;

        // Place soffit along the edge closest to planCenter (interior corridor side, opposite windows)
        const distTop = Math.abs(bb.minY - planCenter[1]);
        const distBottom = Math.abs(bb.maxY - planCenter[1]);
        const distLeft = Math.abs(bb.minX - planCenter[0]);
        const distRight = Math.abs(bb.maxX - planCenter[0]);

        const horizontalSpanPreferred = roomW >= roomH * 0.85;
        let soffitPoly: Point2D[];
        let ventCenter: Point2D;
        let hatchCenter: Point2D;
        let ventRot = 0;
        let ventW = Math.min(1300, Math.round(roomW * 0.42));

        if (horizontalSpanPreferred) {
          const useTop = distTop <= distBottom;
          const yA = useTop ? bb.minY + 110 : bb.maxY - 110 - soffitDepth;
          const yB = yA + soffitDepth;
          const xA = bb.minX + 110;
          const xB = bb.maxX - 110;
          soffitPoly = [
            [xA, yA],
            [xB, yA],
            [xB, yB],
            [xA, yB],
          ];
          const ventY = useTop ? yB - 130 : yA + 130;
          ventCenter = [Math.round((xA + xB) / 2), Math.round(ventY)];
          hatchCenter = [Math.round(Math.min(xB - 320, ventCenter[0] + ventW / 2 + 280)), Math.round((yA + yB) / 2)];
          ventRot = 0;
        } else {
          const useLeft = distLeft <= distRight;
          const xA = useLeft ? bb.minX + 110 : bb.maxX - 110 - soffitDepth;
          const xB = xA + soffitDepth;
          const yA = bb.minY + 110;
          const yB = bb.maxY - 110;
          ventW = Math.min(1300, Math.round(roomH * 0.42));
          soffitPoly = [
            [xA, yA],
            [xB, yA],
            [xB, yB],
            [xA, yB],
          ];
          const ventX = useLeft ? xB - 130 : xA + 130;
          ventCenter = [Math.round(ventX), Math.round((yA + yB) / 2)];
          hatchCenter = [Math.round((xA + xB) / 2), Math.round(Math.min(yB - 320, ventCenter[1] + ventW / 2 + 280))];
          ventRot = 90;
        }

        zones.push({
          id: `cz_${String(zoneSeq++).padStart(2, '0')}`,
          room_id: room.id,
          room_label: room.label,
          kind: 'perimeter_hvac',
          polygon: soffitPoly,
          drop_mm: hvacDrop,
          finish_elevation_mm: hvacElev,
          material_label: '中央空调/新风边吊',
          note: `下返 ${hvacDrop}mm · H=+${hvacElev}`,
        });

        hvacVents.push({
          id: `hv_${String(ventSeq++).padStart(2, '0')}`,
          room_id: room.id,
          kind: 'supply_return',
          center: ventCenter,
          width_mm: Math.max(800, ventW),
          depth_mm: 160,
          rotation_deg: ventRot,
          label: `空调出/回风口 ${Math.max(800, ventW)}×160`,
        });

        hvacVents.push({
          id: `hv_${String(ventSeq++).padStart(2, '0')}`,
          room_id: room.id,
          kind: 'inspection_hatch',
          center: hatchCenter,
          width_mm: 450,
          depth_mm: 450,
          rotation_deg: 0,
          label: '450×450 检修口',
        });
      }
    }

    // 3. Anti-Glare Luminaire Auto-Layout (avoiding Beams & HVAC vents)
    const roomLights: LuminairePoint[] = [];
    const curCircuitId = `C${circuitSeq++}`;

    const addLight = (
      kind: LuminairePoint['kind'],
      rawPos: Point2D,
      wattSpec: string,
      label: string,
      endPos?: Point2D,
      hostFurn?: FurnitureBlock
    ) => {
      const safe = avoidCeilingObstacles(rawPos, room.polygon, base.beams, hvacVents);
      // Avoid duplicates within 450mm
      if (
        roomLights.some(
          (l) => l.kind === kind && Math.hypot(l.position[0] - safe.position[0], l.position[1] - safe.position[1]) < 450
        )
      ) {
        return;
      }
      const hostIdx = hostFurn ? proposal.furniture_blocks.indexOf(hostFurn) : -1;
      const item: LuminairePoint = {
        id: `lt_${String(lightSeq++).padStart(2, '0')}`,
        room_id: room.id,
        kind,
        position: safe.position,
        end_position: endPos,
        circuit_id: curCircuitId,
        watt_spec: wattSpec,
        label,
        shifted_for_obstacle: safe.shifted,
        host_furniture_index: hostIdx >= 0 ? hostIdx : undefined,
        source: 'auto',
      };
      roomLights.push(item);
      luminaires.push(item);
    };

    if (room.function_kind === 'bathroom') {
      addLight('bath_heater', centroid, '2600W 暖风浴霸', '多功能暖风浴霸');
      const vanity = furnInRoom.find((f) => {
        const u = f.block_name.toUpperCase();
        return u.includes('VANITY') || u.includes('BASIN');
      });
      if (vanity) {
        addLight('mirror_light', localToWorld(vanity, 0, -vanity.depth * 0.25), '12W 4000K', '镜前防雾灯', undefined, vanity);
      }
    } else if (room.function_kind === 'kitchen') {
      const stepX = roomW > 2200 ? roomW * 0.28 : 0;
      if (stepX > 0) {
        addLight('panel_light', [centroid[0] - stepX, centroid[1]], '18W 4000K', '厨房平板灯');
        addLight('panel_light', [centroid[0] + stepX, centroid[1]], '18W 4000K', '厨房平板灯');
      } else {
        addLight('panel_light', centroid, '24W 4000K', '厨房防油污平板灯');
      }
    } else if (room.function_kind === 'bedroom') {
      const bedAxis = roomFocalAxes.find((ax) => ax.kind === 'bed_headboard');
      const bedFromAxis =
        bedAxis && bedAxis.anchor_furniture_indices.length > 0
          ? proposal.furniture_blocks[bedAxis.anchor_furniture_indices[0]]
          : undefined;
      const bed = bedFromAxis || furnInRoom.find((f) => f.block_name.toUpperCase().includes('BED'));
      if (bedAxis && bed) {
        // Semantic focal-axis alignment: place bed-foot anti-glare downlight along headboard -> foot axis
        const [dx, dy] = bedAxis.primary_dir;
        const dirLen = Math.hypot(dx, dy) || 1;
        const fx = dx / dirLen;
        const fy = dy / dirLen;
        const rx = -fy;
        const ry = fx;
        const footPos: Point2D = [
          Math.round((bedAxis.center[0] + fx * bed.depth * 0.28) / 10) * 10,
          Math.round((bedAxis.center[1] + fy * bed.depth * 0.28) / 10) * 10,
        ];
        addLight('downlight', footPos, '12W 3500K 防眩', '床尾防眩主筒灯', undefined, bed);
        addLight(
          'spotlight',
          [
            Math.round((bedAxis.center[0] + fx * bed.depth * 0.35 - rx * bed.width * 0.45) / 10) * 10,
            Math.round((bedAxis.center[1] + fy * bed.depth * 0.35 - ry * bed.width * 0.45) / 10) * 10,
          ],
          '7W 3000K',
          '洗墙射灯',
          undefined,
          bed
        );
        addLight(
          'spotlight',
          [
            Math.round((bedAxis.center[0] + fx * bed.depth * 0.35 + rx * bed.width * 0.45) / 10) * 10,
            Math.round((bedAxis.center[1] + fy * bed.depth * 0.35 + ry * bed.width * 0.45) / 10) * 10,
          ],
          '7W 3000K',
          '洗墙射灯',
          undefined,
          bed
        );
      } else if (bed) {
        // Place main/recessed lights at bed foot 1/3 line to avoid pillow glare!
        addLight('downlight', localToWorld(bed, 0, bed.depth * 0.28), '12W 3500K 防眩', '床尾防眩主筒灯', undefined, bed);
        addLight('spotlight', localToWorld(bed, -bed.width * 0.45, bed.depth * 0.35), '7W 3000K', '洗墙射灯', undefined, bed);
        addLight('spotlight', localToWorld(bed, bed.width * 0.45, bed.depth * 0.35), '7W 3000K', '洗墙射灯', undefined, bed);
      } else {
        addLight('downlight', centroid, '15W 3500K', '卧室主照明');
      }
      const wardrobe = furnInRoom.find((f) => f.block_name.toUpperCase().includes('WARDROBE'));
      if (wardrobe) {
        addLight('spotlight', localToWorld(wardrobe, 0, wardrobe.depth / 2 + 320), '7W 3500K', '衣柜前洗墙射灯', undefined, wardrobe);
      }
    } else if (room.function_kind === 'living' || room.function_kind === 'ldk' || room.function_kind === 'dining') {
      // Dining chandelier locked onto `dining_table` ClusterFocalAxis when available (A-06/A-07 semantic sync)
      const diningAxis = roomFocalAxes.find((ax) => ax.kind === 'dining_table');
      const diningFromAxis =
        diningAxis && diningAxis.anchor_furniture_indices.length > 0
          ? proposal.furniture_blocks[diningAxis.anchor_furniture_indices[0]]
          : undefined;
      const dining = diningFromAxis || furnInRoom.find((f) => f.block_name.toUpperCase().includes('DINING'));
      if (diningAxis) {
        addLight('pendant', diningAxis.center, '36W 3000K 吊灯', '餐厅主吊灯', undefined, dining);
      } else if (dining) {
        addLight('pendant', dining.insert_point, '36W 3000K 吊灯', '餐厅主吊灯', undefined, dining);
      }

      // TV wall anti-glare wash spotlights
      const tv = furnInRoom.find((f) => f.block_name.toUpperCase().includes('TV'));
      if (tv) {
        addLight('spotlight', localToWorld(tv, -tv.width * 0.36, 180), '7W 3500K', '电视墙洗墙射灯', undefined, tv);
        addLight('spotlight', localToWorld(tv, 0, 180), '7W 3500K', '电视墙洗墙射灯', undefined, tv);
        addLight('spotlight', localToWorld(tv, tv.width * 0.36, 180), '7W 3500K', '电视墙洗墙射灯', undefined, tv);
      }

      // Living seating linear magnetic track & downlights locked onto `living_seating` ClusterFocalAxis when available
      const livingAxis = roomFocalAxes.find((ax) => ax.kind === 'living_seating');
      const sofaFromAxis =
        livingAxis && livingAxis.anchor_furniture_indices.length > 0
          ? proposal.furniture_blocks[livingAxis.anchor_furniture_indices[0]]
          : undefined;
      const sofa = sofaFromAxis || furnInRoom.find((f) => f.block_name.toUpperCase().includes('SOFA'));
      if (livingAxis && sofa) {
        const [dx, dy] = livingAxis.primary_dir;
        const dirLen = Math.hypot(dx, dy) || 1;
        const fx = dx / dirLen;
        const fy = dy / dirLen;
        // Lateral axis perpendicular to seating->TV primary direction
        const lx = -fy;
        const ly = fx;
        const trackHalfSpan = Math.max(600, Math.round(sofa.width * 0.38));
        const trackCenter: Point2D = [
          livingAxis.center[0] + fx * Math.round(sofa.depth * 0.55),
          livingAxis.center[1] + fy * Math.round(sofa.depth * 0.55),
        ];
        const trackL: Point2D = [
          Math.round((trackCenter[0] - lx * trackHalfSpan) / 10) * 10,
          Math.round((trackCenter[1] - ly * trackHalfSpan) / 10) * 10,
        ];
        const trackR: Point2D = [
          Math.round((trackCenter[0] + lx * trackHalfSpan) / 10) * 10,
          Math.round((trackCenter[1] + ly * trackHalfSpan) / 10) * 10,
        ];
        addLight('linear_strip', trackL, '36W 3500K 磁吸轨道', '客厅磁吸泛光轨道', trackR, sofa);
        addLight(
          'downlight',
          [
            Math.round((livingAxis.center[0] - lx * sofa.width * 0.3 - fx * sofa.depth * 0.15) / 10) * 10,
            Math.round((livingAxis.center[1] - ly * sofa.width * 0.3 - fy * sofa.depth * 0.15) / 10) * 10,
          ],
          '9W 3500K',
          '沙发区防眩筒灯',
          undefined,
          sofa
        );
        addLight(
          'downlight',
          [
            Math.round((livingAxis.center[0] + lx * sofa.width * 0.3 - fx * sofa.depth * 0.15) / 10) * 10,
            Math.round((livingAxis.center[1] + ly * sofa.width * 0.3 - fy * sofa.depth * 0.15) / 10) * 10,
          ],
          '9W 3500K',
          '沙发区防眩筒灯',
          undefined,
          sofa
        );
      } else if (sofa) {
        const trackL = localToWorld(sofa, -sofa.width * 0.38, sofa.depth * 0.55);
        const trackR = localToWorld(sofa, sofa.width * 0.38, sofa.depth * 0.55);
        addLight('linear_strip', trackL, '36W 3500K 磁吸轨道', '客厅磁吸泛光轨道', trackR, sofa);
        addLight('downlight', localToWorld(sofa, -sofa.width * 0.3, -sofa.depth * 0.15), '9W 3500K', '沙发区防眩筒灯', undefined, sofa);
        addLight('downlight', localToWorld(sofa, sofa.width * 0.3, -sofa.depth * 0.15), '9W 3500K', '沙发区防眩筒灯', undefined, sofa);
      }

      if (roomLights.length === 0) {
        // Uniform 2x2 downlight grid
        const dx = Math.min(900, roomW * 0.24);
        const dy = Math.min(900, roomH * 0.24);
        addLight('downlight', [centroid[0] - dx, centroid[1] - dy], '9W 3500K', '公区防眩筒灯');
        addLight('downlight', [centroid[0] + dx, centroid[1] - dy], '9W 3500K', '公区防眩筒灯');
        addLight('downlight', [centroid[0] - dx, centroid[1] + dy], '9W 3500K', '公区防眩筒灯');
        addLight('downlight', [centroid[0] + dx, centroid[1] + dy], '9W 3500K', '公区防眩筒灯');
      }
    } else if (room.function_kind === 'corridor' || room.function_kind === 'entry') {
      const span = Math.max(roomW, roomH);
      const count = Math.max(1, Math.min(4, Math.round(span / 1450)));
      for (let i = 0; i < count; i++) {
        const frac = (i + 1) / (count + 1);
        const pos: Point2D =
          roomW >= roomH
            ? [bb.minX + roomW * frac, centroid[1]]
            : [centroid[0], bb.minY + roomH * frac];
        addLight('downlight', pos, '7W 3500K', room.function_kind === 'entry' ? '玄关筒灯' : '过道筒灯');
      }
    } else {
      // Study / Balcony / Storage
      addLight('downlight', centroid, '12W 4000K', `${room.label}主灯`);
      const deskAxis = roomFocalAxes.find((ax) => ax.kind === 'study_desk');
      const deskFromAxis =
        deskAxis && deskAxis.anchor_furniture_indices.length > 0
          ? proposal.furniture_blocks[deskAxis.anchor_furniture_indices[0]]
          : undefined;
      const desk = deskFromAxis || furnInRoom.find((f) => f.block_name.toUpperCase().includes('DESK'));
      if (deskAxis) {
        addLight('spotlight', deskAxis.center, '9W 4000K', '书桌重点照明', undefined, desk);
      } else if (desk) {
        addLight('spotlight', localToWorld(desk, 0, 0), '9W 4000K', '书桌重点照明', undefined, desk);
      }
    }

    // 4. Lighting Control Circuit & Multi-Way Switch Arcs (bound 1:1 to A-05 MEP switch IDs)
    if (roomLights.length > 0) {
      const roomSwitches: Point2D[] = [];
      const roomSwitchMepIds: (string | null)[] = [];
      let bestSw: (typeof switches)[number] | null = null;
      let bestSwDist = Infinity;
      for (const sw of switches) {
        const inside = pointInPolygon2D(sw.position, room.polygon);
        const d = Math.hypot(sw.position[0] - centroid[0], sw.position[1] - centroid[1]);
        const score = inside ? d * 0.25 : d;
        if (score < bestSwDist && (inside || d < Math.max(roomW, roomH) * 0.95)) {
          bestSwDist = score;
          bestSw = sw;
        }
      }
      if (bestSw) {
        roomSwitches.push(bestSw.position);
        roomSwitchMepIds.push(bestSw.id);
      }

      // Bedrooms automatically get 2-way switching linked to surviving bedside switch
      if (room.function_kind === 'bedroom') {
        const bedsideCandidates = bedsidePoints.filter((bp) => pointInPolygon2D(bp.position, room.polygon));
        const bedAxis = roomFocalAxes.find((ax) => ax.kind === 'bed_headboard');
        let chosenBedside = bedsideCandidates[0];
        if (
          bedAxis &&
          bedAxis.surviving_nightstand_indices &&
          bedAxis.surviving_nightstand_indices.length > 0 &&
          bedsideCandidates.length > 1
        ) {
          const ns = proposal.furniture_blocks[bedAxis.surviving_nightstand_indices[0]];
          if (ns) {
            chosenBedside = bedsideCandidates.reduce((best, cur) =>
              Math.hypot(cur.position[0] - ns.insert_point[0], cur.position[1] - ns.insert_point[1]) <
              Math.hypot(best.position[0] - ns.insert_point[0], best.position[1] - ns.insert_point[1])
                ? cur
                : best
            );
          }
        }
        if (chosenBedside) {
          roomSwitches.push(chosenBedside.position);
          roomSwitchMepIds.push(chosenBedside.id);
        }
      }

      const arcs: LightingCircuit['arcs'] = [];
      if (roomSwitches.length > 0) {
        const primarySw = roomSwitches[0];
        const sortedLights = [...roomLights].sort(
          (a, b) =>
            Math.hypot(a.position[0] - primarySw[0], a.position[1] - primarySw[1]) -
            Math.hypot(b.position[0] - primarySw[0], b.position[1] - primarySw[1])
        );
        arcs.push(makeControlArc(primarySw, sortedLights[0].position, 1));
        for (let i = 0; i < sortedLights.length - 1; i++) {
          arcs.push(makeControlArc(sortedLights[i].position, sortedLights[i + 1].position, i % 2 === 0 ? 1 : -1));
        }
        if (roomSwitches.length >= 2) {
          arcs.push(makeControlArc(roomSwitches[1], sortedLights[0].position, -1));
        }
      }

      circuits.push({
        id: curCircuitId,
        room_label: room.label,
        control_type: roomSwitches.length >= 3 ? '3-way' : roomSwitches.length === 2 ? '2-way' : '1-way',
        luminaire_ids: roomLights.map((l) => l.id),
        switch_positions: roomSwitches,
        switch_mep_ids: roomSwitchMepIds,
        arcs,
      });
    }
  }

  return {
    slab_height_mm: slabHeight,
    floor_buildup_mm: floorBuildup,
    zones,
    curtain_boxes: curtainBoxes,
    hvac_vents: hvacVents,
    luminaires,
    circuits,
  };
}

/**
 * Rebuilds luminaire memberships and curved switching arcs for all lighting circuits
 * after manual luminaire moves, circuit reassignments, additions, deletions, or switch drags.
 */
export function rebuildLightingCircuits(
  circuits: LightingCircuit[],
  luminaires: LuminairePoint[]
): LightingCircuit[] {
  const byCircuit = new Map<string, LuminairePoint[]>();
  for (const lt of luminaires) {
    const arr = byCircuit.get(lt.circuit_id) || [];
    arr.push(lt);
    byCircuit.set(lt.circuit_id, arr);
  }

  const nextCircuits: LightingCircuit[] = circuits.map((cir) => {
    const members = byCircuit.get(cir.id) || [];
    const arcs: LightingCircuit['arcs'] = [];
    if (members.length > 0 && cir.switch_positions.length > 0) {
      const primarySw = cir.switch_positions[0];
      const anchorOf = (lt: LuminairePoint): Point2D =>
        lt.kind === 'linear_strip' && lt.end_position
          ? [(lt.position[0] + lt.end_position[0]) / 2, (lt.position[1] + lt.end_position[1]) / 2]
          : lt.position;

      const sorted = [...members].sort(
        (a, b) =>
          Math.hypot(anchorOf(a)[0] - primarySw[0], anchorOf(a)[1] - primarySw[1]) -
          Math.hypot(anchorOf(b)[0] - primarySw[0], anchorOf(b)[1] - primarySw[1])
      );
      arcs.push(makeControlArc(primarySw, anchorOf(sorted[0]), 1));
      for (let i = 0; i < sorted.length - 1; i++) {
        arcs.push(makeControlArc(anchorOf(sorted[i]), anchorOf(sorted[i + 1]), i % 2 === 0 ? 1 : -1));
      }
      for (let s = 1; s < cir.switch_positions.length; s++) {
        arcs.push(makeControlArc(cir.switch_positions[s], anchorOf(sorted[0]), s % 2 === 1 ? -1 : 1));
      }
    }
    return {
      ...cir,
      control_type:
        cir.switch_positions.length >= 3
          ? '3-way'
          : cir.switch_positions.length === 2
            ? '2-way'
            : '1-way',
      luminaire_ids: members.map((l) => l.id),
      arcs,
    };
  });

  // Auto-create a circuit entry if a luminaire references a brand new circuit_id
  const knownIds = new Set(nextCircuits.map((c) => c.id));
  for (const [cid, members] of byCircuit.entries()) {
    if (!knownIds.has(cid) && members.length > 0) {
      const firstPt = members[0].position;
      const defaultSw: Point2D = [Math.round(firstPt[0] - 450), Math.round(firstPt[1] + 450)];
      const arcs: LightingCircuit['arcs'] = [makeControlArc(defaultSw, firstPt, 1)];
      for (let i = 0; i < members.length - 1; i++) {
        arcs.push(makeControlArc(members[i].position, members[i + 1].position, i % 2 === 0 ? 1 : -1));
      }
      nextCircuits.push({
        id: cid,
        room_label: '自定义回路',
        control_type: '1-way',
        luminaire_ids: members.map((l) => l.id),
        switch_positions: [defaultSw],
        arcs,
      });
    }
  }

  return nextCircuits;
}
