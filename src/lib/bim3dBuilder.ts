import * as THREE from 'three';
import {
  DEFAULT_SLAB_HEIGHT_MM,
  MEP_POINT_META,
  type Beam,
  type BimDocument,
  type DesignProposal,
  type Opening,
  type Point2D,
  type SelectedEntity,
  type SpatialClash3D,
  wallLengthMm,
} from '../shared/bimSchema';
import { getBlockDefinition } from '../shared/cadBlocks';
import {
  getBlock3DSpec,
  getDefaultClearanceEnvelope,
  type Block3DPartRole,
} from './bim3dCatalog';
import { pointInPolygon2D } from './roomTopology';
import {
  type Interval1D,
  getDemolishedIntervalsForWall,
  subtractIntervals1D,
} from './wallGeometry';

export type MaterialPreset3D = 'clay' | 'semantic' | 'xray';

export type LayerKey3D =
  | 'walls'
  | 'openings'
  | 'beams'
  | 'floor'
  | 'ceiling'
  | 'furniture'
  | 'mep'
  | 'envelopes'
  | 'clashes';

export interface Bim3dBoundsMm {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  maxZ: number;
}

export interface Bim3dBuildOptions {
  mode: 'base' | 'proposal';
  wardrobeHeightMm: number;
  clippingPlanes: THREE.Plane[];
  preset: MaterialPreset3D;
  selectedEntity?: SelectedEntity;
  highlightedClashId?: string | null;
  /** Enables Stage 5 AI clay visual cues: subtle cabinet door seams, paving grid lines & crisp window glass */
  claySemanticDetail?: boolean;
  /** Controls ink wireframe outline edges in clay preset (default true; Stage 5 ClayViewfinder sets false to avoid CAD blockout lock) */
  showEdges?: boolean;
}

export interface Bim3dBuildResult {
  root: THREE.Group;
  exportGroup: THREE.Group;
  overlayGroup: THREE.Group;
  layerGroups: Record<LayerKey3D, THREE.Group>;
  boundsMm: Bim3dBoundsMm;
  pickables: THREE.Object3D[];
  applyPreset: (preset: MaterialPreset3D) => void;
  setSelectedEntity: (entity: SelectedEntity) => void;
  dispose: () => void;
}

const MM_TO_M = 0.001;

type MaterialRole =
  | 'wall_load'
  | 'wall_orig'
  | 'wall_new'
  | 'wall_glass'
  | 'beam'
  | 'riser'
  | 'floor_dry'
  | 'floor_wet'
  | 'ceiling'
  | 'ceiling_soffit'
  | 'curtain_box'
  | 'luminaire_trim'
  | 'luminaire_glow'
  | 'frame'
  | 'door_leaf'
  | 'glass'
  | 'furn_body'
  | 'furn_counter'
  | 'furn_upper'
  | 'furn_mirror'
  | 'furn_faucet'
  | 'furn_screen'
  | 'furn_accent'
  | 'mep_elec'
  | 'mep_plumb';

interface PresetStyle {
  color: number;
  opacity?: number;
  roughness?: number;
  metalness?: number;
  wireframe?: boolean;
  emissive?: number;
  emissiveIntensity?: number;
}

const CLAY_STYLES: Record<MaterialRole, PresetStyle> = {
  // High-contrast tonal separation so AI image-edit models clearly read walls, floor, stepped ceiling, luminaires, TV screen & furniture
  wall_load: { color: 0xe6e2da, roughness: 0.92 },
  wall_orig: { color: 0xebe8e1, roughness: 0.9 },
  wall_new: { color: 0xe9e4dc, roughness: 0.9 },
  wall_glass: { color: 0xbfdbfe, opacity: 0.34, roughness: 0.12 },
  beam: { color: 0xdcd6cb, roughness: 0.9 },
  riser: { color: 0xcbd2dc, roughness: 0.85 },
  floor_dry: { color: 0xcbc4b8, roughness: 0.94 },
  floor_wet: { color: 0xc2cad4, roughness: 0.92 },
  ceiling: { color: 0xf7f5f0, opacity: 1, roughness: 0.92 },
  ceiling_soffit: { color: 0xdad4c8, opacity: 1, roughness: 0.88 },
  curtain_box: { color: 0xdad5cb, roughness: 0.9 },
  luminaire_trim: { color: 0x262b33, roughness: 0.45, metalness: 0.35 },
  luminaire_glow: { color: 0xfff8e6, roughness: 0.2, emissive: 0xffdf99, emissiveIntensity: 1.15 },
  frame: { color: 0x334155, roughness: 0.5 },
  door_leaf: { color: 0xd6cfc4, roughness: 0.78 },
  glass: { color: 0x93c5fd, opacity: 0.3, roughness: 0.08 },
  furn_body: { color: 0xb3aba0, roughness: 0.85 },
  furn_counter: { color: 0xdcd7cf, roughness: 0.72 },
  furn_upper: { color: 0xc4bbb0, roughness: 0.85 },
  furn_mirror: { color: 0xcfe4fb, roughness: 0.18, metalness: 0.18 },
  furn_faucet: { color: 0x64748b, roughness: 0.3, metalness: 0.65 },
  furn_screen: { color: 0x1a2230, roughness: 0.24, metalness: 0.06 },
  furn_accent: { color: 0x9e958a, roughness: 0.85 },
  mep_elec: { color: 0xf97316, roughness: 0.5 },
  mep_plumb: { color: 0x0284c7, roughness: 0.5 },
};

const SEMANTIC_STYLES: Record<MaterialRole, PresetStyle> = {
  wall_load: { color: 0x334155, roughness: 0.85 },
  wall_orig: { color: 0x94a3b8, roughness: 0.85 },
  wall_new: { color: 0xef4444, roughness: 0.82 },
  wall_glass: { color: 0x7dd3fc, opacity: 0.42, roughness: 0.15 },
  beam: { color: 0xc084fc, roughness: 0.82 },
  riser: { color: 0xa855f7, roughness: 0.75 },
  floor_dry: { color: 0xf1f5f9, roughness: 0.95 },
  floor_wet: { color: 0xcffafe, roughness: 0.9 },
  ceiling: { color: 0xfef3c7, opacity: 0.68, roughness: 0.9 },
  ceiling_soffit: { color: 0xfde68a, opacity: 0.78, roughness: 0.88 },
  curtain_box: { color: 0xfde68a, roughness: 0.85 },
  luminaire_trim: { color: 0x334155, roughness: 0.5 },
  luminaire_glow: { color: 0xfef08a, roughness: 0.3, emissive: 0xfacc15, emissiveIntensity: 0.6 },
  frame: { color: 0x15803d, roughness: 0.6 },
  door_leaf: { color: 0x4ade80, roughness: 0.72 },
  glass: { color: 0x93c5fd, opacity: 0.36, roughness: 0.1 },
  furn_body: { color: 0x60a5fa, roughness: 0.78 },
  furn_counter: { color: 0xdbeafe, roughness: 0.65 },
  furn_upper: { color: 0x93c5fd, roughness: 0.78 },
  furn_mirror: { color: 0xbfdbfe, roughness: 0.25, metalness: 0.2 },
  furn_faucet: { color: 0x475569, roughness: 0.3, metalness: 0.65 },
  furn_screen: { color: 0x0f172a, roughness: 0.2, metalness: 0.3 },
  furn_accent: { color: 0x3b82f6, roughness: 0.8 },
  mep_elec: { color: 0xf97316, roughness: 0.45 },
  mep_plumb: { color: 0x0ea5e9, roughness: 0.45 },
};

const XRAY_STYLES: Record<MaterialRole, PresetStyle> = {
  wall_load: { color: 0x64748b, opacity: 0.24, roughness: 0.9 },
  wall_orig: { color: 0x94a3b8, opacity: 0.18, roughness: 0.9 },
  wall_new: { color: 0xf87171, opacity: 0.26, roughness: 0.9 },
  wall_glass: { color: 0x38bdf8, opacity: 0.2, roughness: 0.2 },
  beam: { color: 0xc026d3, opacity: 0.78, roughness: 0.7 },
  riser: { color: 0x9333ea, opacity: 0.82, roughness: 0.7 },
  floor_dry: { color: 0xe2e8f0, opacity: 0.55, roughness: 0.95 },
  floor_wet: { color: 0xa5f3fc, opacity: 0.6, roughness: 0.9 },
  ceiling: { color: 0xfbbf24, opacity: 0.15, wireframe: true },
  ceiling_soffit: { color: 0xf59e0b, opacity: 0.22, wireframe: true },
  curtain_box: { color: 0xf59e0b, opacity: 0.35 },
  luminaire_trim: { color: 0x64748b, opacity: 0.5 },
  luminaire_glow: { color: 0xfef08a, opacity: 0.75, emissive: 0xfacc15, emissiveIntensity: 0.5 },
  frame: { color: 0x16a34a, opacity: 0.65 },
  door_leaf: { color: 0x4ade80, opacity: 0.35 },
  glass: { color: 0x7dd3fc, opacity: 0.18 },
  furn_body: { color: 0x3b82f6, opacity: 0.48 },
  furn_counter: { color: 0x93c5fd, opacity: 0.5 },
  furn_upper: { color: 0x60a5fa, opacity: 0.45 },
  furn_mirror: { color: 0x38bdf8, opacity: 0.65 },
  furn_faucet: { color: 0x1e293b, opacity: 0.9 },
  furn_screen: { color: 0x0f172a, opacity: 0.75 },
  furn_accent: { color: 0x2563eb, opacity: 0.48 },
  mep_elec: { color: 0xea580c, opacity: 0.98 },
  mep_plumb: { color: 0x0284c7, opacity: 0.98 },
};

function subtractIntervals(baseEnd: number, cuts: Interval1D[]): Interval1D[] {
  return subtractIntervals1D(baseEnd, cuts, 5);
}

function isSameEntity(a: SelectedEntity | undefined, b: SelectedEntity | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if ('id' in a && 'id' in b) return a.id === b.id;
  if ('index' in a && 'index' in b) return a.index === b.index;
  return false;
}

function addInkEdges(
  mesh: THREE.Mesh,
  edgeMaterial: THREE.LineBasicMaterial,
  edgeLines: THREE.LineSegments[]
) {
  const edges = new THREE.EdgesGeometry(mesh.geometry, 24);
  const lines = new THREE.LineSegments(edges, edgeMaterial);
  lines.userData.isEdgeLine = true;
  lines.raycast = () => {};
  mesh.add(lines);
  edgeLines.push(lines);
}

function roleFromPart(role: Block3DPartRole): MaterialRole {
  switch (role) {
    case 'counter':
      return 'furn_counter';
    case 'upper_cabinet':
      return 'furn_upper';
    case 'mirror_cabinet':
      return 'furn_mirror';
    case 'faucet':
      return 'furn_faucet';
    case 'glass':
      return 'glass';
    case 'screen':
      return 'furn_screen';
    case 'accent':
      return 'furn_accent';
    default:
      return 'furn_body';
  }
}

function computeBounds(doc: BimDocument, proposal: DesignProposal | null, netHeightMm: number): Bim3dBoundsMm {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const pushPt = (pt: Point2D) => {
    if (pt[0] < minX) minX = pt[0];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1];
    if (pt[1] > maxY) maxY = pt[1];
  };

  for (const w of doc.base_structure.walls) {
    pushPt(w.start);
    pushPt(w.end);
  }
  for (const r of doc.base_structure.rooms) {
    for (const pt of r.polygon) pushPt(pt);
  }
  if (proposal) {
    for (const nw of proposal.new_walls) {
      pushPt(nw.start);
      pushPt(nw.end);
    }
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, maxX: 10000, minY: 0, maxY: 10000, maxZ: netHeightMm };
  }
  return { minX, maxX, minY, maxY, maxZ: netHeightMm };
}

/**
 * Builds a complete, layer-grouped 1:1 Three.js BIM scene in meters (1 unit = 1000mm).
 * Coordinate mapping: threeX = bimX/1000, threeZ = bimY/1000, threeY = elevationMm/1000.
 */
export function buildBim3dScene(
  doc: BimDocument,
  proposal: DesignProposal | null,
  clashes: SpatialClash3D[],
  options: Bim3dBuildOptions
): Bim3dBuildResult {
  const slabHeightMm = doc.meta.slab_height_mm ?? DEFAULT_SLAB_HEIGHT_MM;
  const floorBuildupMm = doc.meta.floor_buildup_mm ?? 50;
  const netHeightMm = Math.max(2200, slabHeightMm - floorBuildupMm);
  const netHeightM = netHeightMm * MM_TO_M;

  const root = new THREE.Group();
  root.name = 'BIM_ROOT';

  const exportGroup = new THREE.Group();
  exportGroup.name = 'BIM_EXPORT_MODEL';
  root.add(exportGroup);

  const overlayGroup = new THREE.Group();
  overlayGroup.name = 'BIM_OVERLAYS';
  root.add(overlayGroup);

  const layerGroups: Record<LayerKey3D, THREE.Group> = {
    floor: new THREE.Group(),
    walls: new THREE.Group(),
    openings: new THREE.Group(),
    beams: new THREE.Group(),
    ceiling: new THREE.Group(),
    furniture: new THREE.Group(),
    mep: new THREE.Group(),
    envelopes: new THREE.Group(),
    clashes: new THREE.Group(),
  };

  layerGroups.floor.name = '14_FLOOR_PAVE';
  layerGroups.walls.name = '01_04_WALLS';
  layerGroups.openings.name = '06_DOOR_WIN';
  layerGroups.beams.name = '05_BEAM_MEP';
  layerGroups.ceiling.name = '12_CEILING_GEO';
  layerGroups.furniture.name = '07_08_FURNITURE';
  layerGroups.mep.name = '10_11_MEP_POINTS';
  layerGroups.envelopes.name = '98_SAFETY_ENVELOPES';
  layerGroups.clashes.name = '99_CLASH_HIGHLIGHTS';

  exportGroup.add(
    layerGroups.floor,
    layerGroups.walls,
    layerGroups.openings,
    layerGroups.beams,
    layerGroups.ceiling,
    layerGroups.furniture,
    layerGroups.mep
  );
  overlayGroup.add(layerGroups.envelopes, layerGroups.clashes);

  const pickables: THREE.Object3D[] = [];
  const edgeLines: THREE.LineSegments[] = [];
  const materials = new Map<MaterialRole, THREE.MeshStandardMaterial>();
  const selectionClones: THREE.Material[] = [];

  const edgeMaterial = new THREE.LineBasicMaterial({
    color: 0x334155,
    transparent: true,
    opacity: 0.45,
    clippingPlanes: options.clippingPlanes,
  });

  const cabinetSeamMaterial = new THREE.LineBasicMaterial({
    color: 0x64748b,
    transparent: true,
    opacity: 0.34,
    clippingPlanes: options.clippingPlanes,
  });

  const pavingGridMaterial = new THREE.LineBasicMaterial({
    color: 0x94a3b8,
    transparent: true,
    opacity: 0.22,
    clippingPlanes: options.clippingPlanes,
  });

  const getMat = (role: MaterialRole): THREE.MeshStandardMaterial => {
    const existing = materials.get(role);
    if (existing) return existing;
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.9,
      metalness: 0.02,
      side: THREE.DoubleSide,
      clippingPlanes: options.clippingPlanes,
      clipShadows: true,
    });
    materials.set(role, mat);
    return mat;
  };

  const inferPhaseForMesh = (parent: THREE.Group, entity: SelectedEntity): string => {
    if (entity?.kind === 'new_wall' || entity?.kind === 'new_opening') return 'masonry';
    if (entity?.kind === 'mep' || entity?.kind === 'mep_point') return 'mep_rough';
    if (entity?.kind === 'paving_zone' || entity?.kind === 'threshold') return 'tiling';
    if (entity?.kind === 'ceiling_zone' || entity?.kind === 'curtain_box' || entity?.kind === 'hvac_vent') {
      return 'carpentry';
    }
    if (entity?.kind === 'furniture' || entity?.kind === 'luminaire') return 'installation';
    if (parent === layerGroups.floor) return 'tiling';
    if (parent === layerGroups.ceiling) return 'carpentry';
    if (parent === layerGroups.mep) return 'mep_rough';
    if (parent === layerGroups.furniture) return 'installation';
    if (parent === layerGroups.openings) return 'installation';
    return 'demolition';
  };

  const registerMesh = (
    mesh: THREE.Mesh,
    parent: THREE.Group,
    entity: SelectedEntity,
    label: string,
    withEdges = true
  ) => {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.entity = entity;
    mesh.userData.label = label;
    mesh.userData.phase = inferPhaseForMesh(parent, entity);
    mesh.userData.baseMaterial = mesh.material;
    if (entity) pickables.push(mesh);

    if (withEdges) {
      addInkEdges(mesh, edgeMaterial, edgeLines);
    }
    parent.add(mesh);
  };

  // Helper: place an axis-aligned box along a 2D wall segment [s0, s1] and Z [z0Mm, z1Mm]
  const createWallSpanMesh = (
    start: Point2D,
    end: Point2D,
    thicknessMm: number,
    s0Mm: number,
    s1Mm: number,
    z0Mm: number,
    z1Mm: number,
    role: MaterialRole,
    entity: SelectedEntity,
    label: string,
    parent: THREE.Group,
    layerTag: string
  ) => {
    const segLenMm = s1Mm - s0Mm;
    const segHeightMm = z1Mm - z0Mm;
    if (segLenMm < 5 || segHeightMm < 5) return;
    const totalLen = wallLengthMm(start, end);
    if (totalLen < 5) return;
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const ux = dx / totalLen;
    const uy = dy / totalLen;
    const midAlong = (s0Mm + s1Mm) / 2;
    const cxMm = start[0] + ux * midAlong;
    const cyMm = start[1] + uy * midAlong;
    const czMm = (z0Mm + z1Mm) / 2;

    const geo = new THREE.BoxGeometry(segLenMm * MM_TO_M, segHeightMm * MM_TO_M, thicknessMm * MM_TO_M);
    const mesh = new THREE.Mesh(geo, getMat(role));
    mesh.name = `${layerTag}_${label}`;
    mesh.userData.bimLayer = layerTag;
    mesh.userData.wallSegment = {
      start: [start[0] + ux * s0Mm, start[1] + uy * s0Mm] as Point2D,
      end: [start[0] + ux * s1Mm, start[1] + uy * s1Mm] as Point2D,
      wallStart: start,
      wallEnd: end,
      thicknessMm,
    };
    mesh.position.set(cxMm * MM_TO_M, czMm * MM_TO_M, cyMm * MM_TO_M);
    mesh.rotation.y = Math.atan2(-dy, dx);
    registerMesh(mesh, parent, entity, label, true);
  };

  // Helper: render an opening frame + glass / door leaf
  const buildOpeningMeshes = (
    wallStart: Point2D,
    wallEnd: Point2D,
    wallThicknessMm: number,
    op: Opening,
    entity: SelectedEntity
  ) => {
    const len = wallLengthMm(wallStart, wallEnd);
    if (len < 10) return;
    const s0 = Math.max(0, op.offset_from_start);
    const s1 = Math.min(len, op.offset_from_start + op.width);
    const opWidthMm = s1 - s0;
    if (opWidthMm < 50) return;

    const dx = wallEnd[0] - wallStart[0];
    const dy = wallEnd[1] - wallStart[1];
    const ux = dx / len;
    const uy = dy / len;
    const midAlong = (s0 + s1) / 2;
    const cxMm = wallStart[0] + ux * midAlong;
    const cyMm = wallStart[1] + uy * midAlong;
    const rotY = Math.atan2(-dy, dx);

    const opStart: Point2D = [wallStart[0] + ux * s0, wallStart[1] + uy * s0];
    const opEnd: Point2D = [wallStart[0] + ux * s1, wallStart[1] + uy * s1];

    const group = new THREE.Group();
    group.name = `06_DOOR_WIN_${op.id}`;
    group.userData.bimLayer = '06_DOOR_WIN';
    group.userData.openingMeta = {
      id: op.id,
      type: op.type,
      center: [cxMm, cyMm] as Point2D,
      opStart,
      opEnd,
      wallStart,
      wallEnd,
      widthMm: opWidthMm,
    };
    group.position.set(cxMm * MM_TO_M, 0, cyMm * MM_TO_M);
    group.rotation.y = rotY;

    const frameThicknessMm = Math.min(wallThicknessMm + 16, 120);
    const barMm = 45;
    const zBotMm = Math.max(0, op.sill_height_ld);
    const zTopMm = Math.min(netHeightMm, zBotMm + op.height);
    const hMm = zTopMm - zBotMm;
    if (hMm < 50) return;

    const addBar = (lxMm: number, lzMm: number, bwMm: number, bhMm: number, bdMm: number, role: MaterialRole, edges = true) => {
      const geo = new THREE.BoxGeometry(bwMm * MM_TO_M, bhMm * MM_TO_M, bdMm * MM_TO_M);
      const mesh = new THREE.Mesh(geo, getMat(role));
      mesh.userData.bimLayer = '06_DOOR_WIN';
      mesh.position.set(lxMm * MM_TO_M, lzMm * MM_TO_M, 0);
      registerMesh(mesh, group, entity, `${op.id} (${op.type})`, edges);
    };

    // Left / right jambs + top lintel frame
    addBar(-opWidthMm / 2 + barMm / 2, zBotMm + hMm / 2, barMm, hMm, frameThicknessMm, 'frame');
    addBar(opWidthMm / 2 - barMm / 2, zBotMm + hMm / 2, barMm, hMm, frameThicknessMm, 'frame');
    addBar(0, zTopMm - barMm / 2, opWidthMm, barMm, frameThicknessMm, 'frame');

    if (op.type === 'window' || op.type === 'bay_window' || op.type === 'french_window') {
      // Sill bar + middle mullion + translucent glass
      addBar(0, zBotMm + barMm / 2, opWidthMm, barMm, frameThicknessMm + 20, 'frame');
      if (opWidthMm > 1100) {
        addBar(0, zBotMm + hMm / 2, barMm * 0.8, hMm - barMm * 2, frameThicknessMm * 0.7, 'frame');
      }
      addBar(0, zBotMm + hMm / 2, opWidthMm - barMm * 2, hMm - barMm * 2, 16, 'glass', false);
    } else if (op.type === 'archway') {
      // Open archway casing with no door leaf
    } else if (op.type === 'sliding_door') {
      addBar(0, zBotMm + hMm / 2, opWidthMm - barMm * 2, hMm - barMm, 22, 'glass', false);
      addBar(0, zBotMm + hMm / 2, barMm * 0.7, hMm - barMm, frameThicknessMm * 0.6, 'frame');
    } else {
      // Hinged door leaf slightly ajar (24 deg)
      const leafW = Math.max(200, opWidthMm - barMm * 2);
      const leafH = Math.max(200, hMm - barMm);
      const leafGeo = new THREE.BoxGeometry(leafW * MM_TO_M, leafH * MM_TO_M, 42 * MM_TO_M);
      const leafMesh = new THREE.Mesh(leafGeo, getMat('door_leaf'));
      leafMesh.userData.bimLayer = '06_DOOR_WIN';
      leafMesh.userData.isDoorLeaf = true;
      const pivotGroup = new THREE.Group();
      const hingeLeft = !op.swing_dir || op.swing_dir.startsWith('left');
      const openOut = Boolean(op.swing_dir && op.swing_dir.endsWith('out'));
      const hingeX = (hingeLeft ? -leafW / 2 : leafW / 2) * MM_TO_M;
      pivotGroup.position.set(hingeX, (zBotMm + leafH / 2) * MM_TO_M, 0);
      leafMesh.position.set(hingeLeft ? (leafW / 2) * MM_TO_M : (-leafW / 2) * MM_TO_M, 0, 0);
      const angle = ((hingeLeft ? 1 : -1) * (openOut ? -1 : 1) * 24 * Math.PI) / 180;
      pivotGroup.rotation.y = angle;
      registerMesh(leafMesh, pivotGroup, entity, `${op.id} 门扇`, true);
      group.add(pivotGroup);
    }

    layerGroups.openings.add(group);
  };

  // 1. Floor slabs (rooms) — preserve real/verified room elevation_mm instead of hardcoding -20/0
  const roomsForFloor =
    options.mode === 'proposal' && proposal?.post_rooms?.length
      ? proposal.post_rooms.map((r) => ({
          id: r.id,
          label: r.label,
          polygon: r.polygon,
          elevation_mm: Number.isFinite(r.elevation_mm) ? r.elevation_mm : r.is_wet_zone ? -20 : 0,
          isWet: r.is_wet_zone,
        }))
      : doc.base_structure.rooms.map((r) => {
          const isWet =
            r.elevation_mm < 0 ||
            r.original_label.includes('卫') ||
            r.original_label.includes('厨') ||
            r.original_label.includes('阳');
          const hasExplicitElev =
            Number.isFinite(r.elevation_mm) &&
            (r.elevation_mm !== 0 || r.elevation_source === 'verified' || r.elevation_source === 'extracted');
          return {
            id: r.id,
            label: r.original_label,
            polygon: r.polygon,
            elevation_mm: hasExplicitElev ? r.elevation_mm : isWet ? -20 : 0,
            isWet,
          };
        });

  for (const rm of roomsForFloor) {
    if (rm.polygon.length < 3) continue;
    const shape = new THREE.Shape();
    shape.moveTo(rm.polygon[0][0] * MM_TO_M, -rm.polygon[0][1] * MM_TO_M);
    for (let i = 1; i < rm.polygon.length; i++) {
      shape.lineTo(rm.polygon[i][0] * MM_TO_M, -rm.polygon[i][1] * MM_TO_M);
    }
    shape.closePath();

    const slabThickM = 0.08;
    const geo = new THREE.ExtrudeGeometry(shape, { depth: slabThickM, bevelEnabled: false });
    const mesh = new THREE.Mesh(geo, getMat(rm.isWet ? 'floor_wet' : 'floor_dry'));
    mesh.name = `14_FLOOR_PAVE_${rm.id}`;
    mesh.userData.bimLayer = '14_FLOOR_PAVE';
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = rm.elevation_mm * MM_TO_M - slabThickM;
    registerMesh(mesh, layerGroups.floor, { kind: 'room', id: rm.id }, `地面 · ${rm.label}`, true);
  }

  // Fallback base ground plane if no rooms polygons exist yet
  const boundsMm = computeBounds(doc, proposal, netHeightMm);
  if (roomsForFloor.length === 0) {
    const pad = 600;
    const wM = (boundsMm.maxX - boundsMm.minX + pad * 2) * MM_TO_M;
    const dM = (boundsMm.maxY - boundsMm.minY + pad * 2) * MM_TO_M;
    const geo = new THREE.BoxGeometry(wM, 0.08, dM);
    const mesh = new THREE.Mesh(geo, getMat('floor_dry'));
    mesh.position.set(((boundsMm.minX + boundsMm.maxX) / 2) * MM_TO_M, -0.04, ((boundsMm.minY + boundsMm.maxY) / 2) * MM_TO_M);
    registerMesh(mesh, layerGroups.floor, null, '底板', true);
  }

  // 1b. Stage 5 Clay Semantic Detail: subtle floor paving grout grid from 14_FLOOR_PAVE
  if (options.claySemanticDetail && options.mode === 'proposal' && proposal?.paving_plan?.zones?.length) {
    const clipSegmentToPolygon = (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      poly: Point2D[]
    ): Array<[Point2D, Point2D]> => {
      // Sample intersections along horizontal or vertical grid line with polygon edges
      const isHoriz = Math.abs(y2 - y1) < 1e-3;
      const cuts: number[] = [];
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [ax, ay] = poly[j];
        const [bx, by] = poly[i];
        if (isHoriz) {
          if ((ay <= y1 && by > y1) || (by <= y1 && ay > y1)) {
            const t = (y1 - ay) / (by - ay);
            cuts.push(ax + t * (bx - ax));
          }
        } else {
          if ((ax <= x1 && bx > x1) || (bx <= x1 && ax > x1)) {
            const t = (x1 - ax) / (bx - ax);
            cuts.push(ay + t * (by - ay));
          }
        }
      }
      cuts.sort((a, b) => a - b);
      const segments: Array<[Point2D, Point2D]> = [];
      for (let k = 0; k + 1 < cuts.length; k += 2) {
        const c0 = cuts[k];
        const c1 = cuts[k + 1];
        if (c1 - c0 < 40) continue;
        if (isHoriz) {
          segments.push([[c0, y1], [c1, y1]]);
        } else {
          segments.push([[x1, c0], [x1, c1]]);
        }
      }
      return segments;
    };

    const gridPositions: number[] = [];
    for (const pz of proposal.paving_plan.zones) {
      if (pz.polygon.length < 3) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const [px, py] of pz.polygon) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      const stepX = Math.max(250, pz.tile_width_mm || 600);
      const stepY = Math.max(180, pz.tile_height_mm || 600);
      const yLiftM = pz.elevation_offset_mm * MM_TO_M + 0.003;
      const ox = pz.grid_origin?.[0] ?? minX;
      const oy = pz.grid_origin?.[1] ?? minY;

      const startY = oy + Math.ceil((minY - oy) / stepY) * stepY;
      const maxLines = 48;
      let countY = 0;
      for (let y = startY; y < maxY && countY < maxLines; y += stepY, countY++) {
        const segs = clipSegmentToPolygon(minX, y, maxX, y, pz.polygon);
        for (const [p0, p1] of segs) {
          gridPositions.push(p0[0] * MM_TO_M, yLiftM, p0[1] * MM_TO_M, p1[0] * MM_TO_M, yLiftM, p1[1] * MM_TO_M);
        }
      }

      if (pz.pattern === 'staggered') {
        // Staggered wood plank / brick joints per row
        let rowIdx = 0;
        for (let y = startY - stepY; y < maxY && rowIdx < maxLines; y += stepY, rowIdx++) {
          const y0 = Math.max(minY, y);
          const y1 = Math.min(maxY, y + stepY);
          if (y1 - y0 < 30) continue;
          const phase = (rowIdx % 2) * (stepX * 0.5);
          const startX = ox + phase + Math.ceil((minX - (ox + phase)) / stepX) * stepX;
          let countX = 0;
          for (let x = startX; x < maxX && countX < maxLines; x += stepX, countX++) {
            const segs = clipSegmentToPolygon(x, y0, x, y1, pz.polygon);
            for (const [p0, p1] of segs) {
              const clampedY0 = Math.max(y0, Math.min(p0[1], p1[1]));
              const clampedY1 = Math.min(y1, Math.max(p0[1], p1[1]));
              if (clampedY1 - clampedY0 >= 30) {
                gridPositions.push(
                  x * MM_TO_M,
                  yLiftM,
                  clampedY0 * MM_TO_M,
                  x * MM_TO_M,
                  yLiftM,
                  clampedY1 * MM_TO_M
                );
              }
            }
          }
        }
      } else {
        const startX = ox + Math.ceil((minX - ox) / stepX) * stepX;
        let countX = 0;
        for (let x = startX; x < maxX && countX < maxLines; x += stepX, countX++) {
          const segs = clipSegmentToPolygon(x, minY, x, maxY, pz.polygon);
          for (const [p0, p1] of segs) {
            gridPositions.push(p0[0] * MM_TO_M, yLiftM, p0[1] * MM_TO_M, p1[0] * MM_TO_M, yLiftM, p1[1] * MM_TO_M);
          }
        }
      }
    }

    if (gridPositions.length >= 6) {
      const gridGeo = new THREE.BufferGeometry();
      gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPositions, 3));
      const gridLines = new THREE.LineSegments(gridGeo, pavingGridMaterial);
      gridLines.name = '14_FLOOR_PAVE_GROUT_GRID';
      gridLines.userData.bimLayer = '14_FLOOR_PAVE';
      gridLines.raycast = () => {};
      layerGroups.floor.add(gridLines);
    }
  }

  // 2. Base walls & openings (with demolition subtraction via wallGeometry SSOT in proposal mode)
  const demolishedMap = new Map<string, Interval1D[]>();
  if (options.mode === 'proposal' && proposal) {
    for (const w of doc.base_structure.walls) {
      const cuts = getDemolishedIntervalsForWall(w, proposal.demolished_walls);
      if (cuts.length > 0) {
        demolishedMap.set(w.id, cuts);
      }
    }
  }

  for (const wall of doc.base_structure.walls) {
    const len = wallLengthMm(wall.start, wall.end);
    if (len < 10) continue;
    const demoCuts = demolishedMap.get(wall.id) || [];
    const wallOpenings = doc.base_structure.openings.filter((op) => op.wall_id === wall.id);
    const newOpsOnBaseWall =
      options.mode === 'proposal' && proposal
        ? proposal.new_openings
            .map((op, idx) => ({ op, idx }))
            .filter((item) => item.op.wall_id === wall.id)
        : [];

    const allCuts: Interval1D[] = [...demoCuts];
    for (const op of wallOpenings) {
      allCuts.push({ start: op.offset_from_start, end: op.offset_from_start + op.width });
    }
    for (const item of newOpsOnBaseWall) {
      allCuts.push({ start: item.op.offset_from_start, end: item.op.offset_from_start + item.op.width });
    }

    const solidSpans = subtractIntervals(len, allCuts);
    const wallRole: MaterialRole = wall.is_load_bearing ? 'wall_load' : 'wall_orig';
    const layerTag = wall.is_load_bearing ? '01_WALL_LOAD' : '02_WALL_ORIG';
    const wallLabel = `${wall.is_load_bearing ? '承重墙' : '隔墙'} ${wall.id}`;

    for (const span of solidSpans) {
      createWallSpanMesh(
        wall.start,
        wall.end,
        wall.thickness,
        span.start,
        span.end,
        0,
        netHeightMm,
        wallRole,
        { kind: 'wall', id: wall.id },
        wallLabel,
        layerGroups.walls,
        layerTag
      );
    }

    const isSpanDemolished = (s0: number, s1: number) =>
      demoCuts.some((d) => Math.min(s1, d.end) - Math.max(s0, d.start) > 20);

    for (const op of wallOpenings) {
      const s0 = Math.max(0, op.offset_from_start);
      const s1 = Math.min(len, op.offset_from_start + op.width);
      if (s1 - s0 < 20 || isSpanDemolished(s0, s1)) continue;
      if (op.sill_height_ld > 5) {
        createWallSpanMesh(
          wall.start,
          wall.end,
          wall.thickness,
          s0,
          s1,
          0,
          op.sill_height_ld,
          wallRole,
          { kind: 'wall', id: wall.id },
          `${wallLabel} 窗台`,
          layerGroups.walls,
          layerTag
        );
      }
      const opTop = op.sill_height_ld + op.height;
      if (netHeightMm - opTop > 5) {
        createWallSpanMesh(
          wall.start,
          wall.end,
          wall.thickness,
          s0,
          s1,
          opTop,
          netHeightMm,
          wallRole,
          { kind: 'wall', id: wall.id },
          `${wallLabel} 过梁`,
          layerGroups.walls,
          layerTag
        );
      }
      buildOpeningMeshes(wall.start, wall.end, wall.thickness, op, { kind: 'opening', id: op.id });
    }

    for (const item of newOpsOnBaseWall) {
      const op = item.op;
      const s0 = Math.max(0, op.offset_from_start);
      const s1 = Math.min(len, op.offset_from_start + op.width);
      if (s1 - s0 < 20 || isSpanDemolished(s0, s1)) continue;
      const opTop = op.sill_height_ld + op.height;
      if (netHeightMm - opTop > 5) {
        createWallSpanMesh(
          wall.start,
          wall.end,
          wall.thickness,
          s0,
          s1,
          opTop,
          netHeightMm,
          wallRole,
          { kind: 'wall', id: wall.id },
          `${wallLabel} 新门过梁`,
          layerGroups.walls,
          layerTag
        );
      }
      buildOpeningMeshes(wall.start, wall.end, wall.thickness, op, {
        kind: 'new_opening',
        index: item.idx,
      });
    }
  }

  // 3. New walls & new openings on new walls (proposal mode)
  if (options.mode === 'proposal' && proposal) {
    for (let i = 0; i < proposal.new_walls.length; i++) {
      const nw = proposal.new_walls[i];
      const wid = nw.id || `nw_${String(i + 1).padStart(2, '0')}`;
      const len = wallLengthMm(nw.start, nw.end);
      if (len < 10) continue;

      const ops = proposal.new_openings
        .map((op, idx) => ({ op, idx }))
        .filter((item) => item.op.wall_id === wid);

      const cuts: Interval1D[] = ops.map((item) => ({
        start: item.op.offset_from_start,
        end: item.op.offset_from_start + item.op.width,
      }));

      const role: MaterialRole = nw.material === 'glass_partition' ? 'wall_glass' : 'wall_new';
      const solidSpans = subtractIntervals(len, cuts);
      for (const span of solidSpans) {
        createWallSpanMesh(
          nw.start,
          nw.end,
          nw.thickness,
          span.start,
          span.end,
          0,
          netHeightMm,
          role,
          { kind: 'new_wall', index: i },
          `新建墙 ${wid}`,
          layerGroups.walls,
          '04_WALL_NEW'
        );
      }

      for (const item of ops) {
        const op = item.op;
        const s0 = Math.max(0, op.offset_from_start);
        const s1 = Math.min(len, op.offset_from_start + op.width);
        if (s1 - s0 < 20) continue;
        if (op.sill_height_ld > 5) {
          createWallSpanMesh(
            nw.start,
            nw.end,
            nw.thickness,
            s0,
            s1,
            0,
            op.sill_height_ld,
            role,
            { kind: 'new_wall', index: i },
            `新建墙 ${wid} 下墙`,
            layerGroups.walls,
            '04_WALL_NEW'
          );
        }
        const opTop = op.sill_height_ld + op.height;
        if (netHeightMm - opTop > 5) {
          createWallSpanMesh(
            nw.start,
            nw.end,
            nw.thickness,
            s0,
            s1,
            opTop,
            netHeightMm,
            role,
            { kind: 'new_wall', index: i },
            `新建墙 ${wid} 过梁`,
            layerGroups.walls,
            '04_WALL_NEW'
          );
        }
        buildOpeningMeshes(nw.start, nw.end, nw.thickness, op, {
          kind: 'new_opening',
          index: item.idx,
        });
      }
    }
  }

  // 4. Beams & structural MEP risers
  for (const beam of doc.base_structure.beams) {
    const len = wallLengthMm(beam.start, beam.end);
    if (len < 10) continue;
    const zBotMm = Math.max(0, netHeightMm - beam.height_lg);
    createWallSpanMesh(
      beam.start,
      beam.end,
      beam.width_lk,
      0,
      len,
      zBotMm,
      netHeightMm,
      'beam',
      { kind: 'beam', id: beam.id },
      `结构梁 ${beam.id} (LG=${beam.height_lg})`,
      layerGroups.beams,
      '05_BEAM_MEP'
    );
  }

  for (const node of doc.base_structure.mep_nodes) {
    if (node.type === 'floor_drain' || node.is_suggested_ghost) continue;
    const geo =
      node.type === 'flue'
        ? new THREE.BoxGeometry(node.radius * 2 * MM_TO_M, netHeightM, node.radius * 2 * MM_TO_M)
        : new THREE.CylinderGeometry(node.radius * MM_TO_M, node.radius * MM_TO_M, netHeightM, 16);
    const mesh = new THREE.Mesh(geo, getMat('riser'));
    mesh.name = `05_BEAM_MEP_${node.id}`;
    mesh.userData.bimLayer = '05_BEAM_MEP';
    mesh.position.set(node.center[0] * MM_TO_M, netHeightM / 2, node.center[1] * MM_TO_M);
    registerMesh(mesh, layerGroups.beams, { kind: 'mep', id: node.id }, `管井 ${node.id}`, true);
  }

  // 5. Ceiling zones, curtain boxes & luminaires (proposal mode)
  if (options.mode === 'proposal' && proposal?.ceiling_plan) {
    for (let i = 0; i < proposal.ceiling_plan.zones.length; i++) {
      const cz = proposal.ceiling_plan.zones[i];
      if (cz.polygon.length < 3) continue;
      const thickMm = Math.max(35, netHeightMm - cz.finish_elevation_mm);
      const shape = new THREE.Shape();
      shape.moveTo(cz.polygon[0][0] * MM_TO_M, -cz.polygon[0][1] * MM_TO_M);
      for (let k = 1; k < cz.polygon.length; k++) {
        shape.lineTo(cz.polygon[k][0] * MM_TO_M, -cz.polygon[k][1] * MM_TO_M);
      }
      shape.closePath();

      const geo = new THREE.ExtrudeGeometry(shape, { depth: thickMm * MM_TO_M, bevelEnabled: false });
      const ceilingRole: MaterialRole = cz.kind === 'perimeter_hvac' ? 'ceiling_soffit' : 'ceiling';
      const mesh = new THREE.Mesh(geo, getMat(ceilingRole));
      mesh.name = `12_CEILING_GEO_${cz.id}`;
      mesh.userData.bimLayer = '12_CEILING_GEO';
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = cz.finish_elevation_mm * MM_TO_M;
      registerMesh(
        mesh,
        layerGroups.ceiling,
        { kind: 'ceiling_zone', index: i },
        `${cz.room_label} 吊顶 (+${cz.finish_elevation_mm})`,
        true
      );
      // Do not cast overhead sunlight shadows through the ceiling slab so interior walls/floors receive clean daylight
      mesh.castShadow = false;
    }

    for (let i = 0; i < proposal.ceiling_plan.curtain_boxes.length; i++) {
      const cb = proposal.ceiling_plan.curtain_boxes[i];
      if (cb.polygon.length < 3) continue;
      const thickMm = Math.max(80, netHeightMm - cb.finish_elevation_mm);
      const shape = new THREE.Shape();
      shape.moveTo(cb.polygon[0][0] * MM_TO_M, -cb.polygon[0][1] * MM_TO_M);
      for (let k = 1; k < cb.polygon.length; k++) {
        shape.lineTo(cb.polygon[k][0] * MM_TO_M, -cb.polygon[k][1] * MM_TO_M);
      }
      shape.closePath();
      const geo = new THREE.ExtrudeGeometry(shape, { depth: thickMm * MM_TO_M, bevelEnabled: false });
      const mesh = new THREE.Mesh(geo, getMat('curtain_box'));
      mesh.name = `12_CEILING_GEO_${cb.id}`;
      mesh.userData.bimLayer = '12_CEILING_GEO';
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = cb.finish_elevation_mm * MM_TO_M;
      registerMesh(
        mesh,
        layerGroups.ceiling,
        { kind: 'curtain_box', index: i },
        `${cb.label} (+${cb.finish_elevation_mm})`,
        true
      );
      mesh.castShadow = false;
    }

    // 5a. Stage 5 Clay Architectural Stepped Perimeter Soffit & 3000K Cove Glow (双眼皮/回字边吊)
    // Built edge-by-edge strictly inside each dry flat_main polygon so arbitrary L-shaped rooms never self-intersect.
    if (options.preset === 'clay' && options.showEdges === false) {
      const soffitDropM = 0.13;
      const soffitWidthM = 0.32;
      for (const cz of proposal.ceiling_plan.zones) {
        if (cz.kind !== 'flat_main' || cz.polygon.length < 3) continue;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const [px, py] of cz.polygon) {
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
        if (Math.min(maxX - minX, maxY - minY) < 2000) continue;
        const ceilM = cz.finish_elevation_mm * MM_TO_M;
        const n = cz.polygon.length;
        for (let e = 0; e < n; e++) {
          const p0 = cz.polygon[e];
          const p1 = cz.polygon[(e + 1) % n];
          const dx = p1[0] - p0[0];
          const dy = p1[1] - p0[1];
          const edgeLenMm = Math.hypot(dx, dy);
          if (edgeLenMm < 1100) continue;
          const midX = (p0[0] + p1[0]) * 0.5;
          const midY = (p0[1] + p1[1]) * 0.5;
          const nx1 = -dy / edgeLenMm;
          const ny1 = dx / edgeLenMm;
          const probe1: Point2D = [midX + nx1 * 160, midY + ny1 * 160];
          const probe2: Point2D = [midX - nx1 * 160, midY - ny1 * 160];
          const in1 = pointInPolygon2D(probe1, cz.polygon);
          const in2 = pointInPolygon2D(probe2, cz.polygon);
          if (!in1 && !in2) continue;
          const inx = in1 ? nx1 : -nx1;
          const iny = in1 ? ny1 : -ny1;
          const rotY = Math.atan2(-dy, dx);
          const lenM = edgeLenMm * MM_TO_M;

          const soffitCx = (midX + inx * (soffitWidthM * 500)) * MM_TO_M;
          const soffitCz = (midY + iny * (soffitWidthM * 500)) * MM_TO_M;
          const soffitMesh = new THREE.Mesh(
            new THREE.BoxGeometry(lenM, soffitDropM, soffitWidthM),
            getMat('ceiling_soffit')
          );
          soffitMesh.name = `12_CEILING_COVE_SOFFIT_${cz.id}_${e}`;
          soffitMesh.userData.bimLayer = '12_CEILING_GEO';
          soffitMesh.position.set(soffitCx, ceilM - soffitDropM * 0.5, soffitCz);
          soffitMesh.rotation.y = rotY;
          registerMesh(soffitMesh, layerGroups.ceiling, null, `${cz.room_label} 边吊`, false);
          soffitMesh.castShadow = false;

          // Recessed warm 3000K cove strip tucked along the inner vertical edge of the soffit
          const coveCx = (midX + inx * (soffitWidthM * 1000 + 16)) * MM_TO_M;
          const coveCz = (midY + iny * (soffitWidthM * 1000 + 16)) * MM_TO_M;
          const coveLenM = Math.max(0.4, lenM - soffitWidthM * 2);
          const coveMesh = new THREE.Mesh(
            new THREE.BoxGeometry(coveLenM, 0.024, 0.032),
            getMat('luminaire_glow')
          );
          coveMesh.name = `12_CEILING_FIX_cove_${cz.id}_${e}`;
          coveMesh.userData.bimLayer = '12_CEILING_GEO';
          coveMesh.position.set(coveCx, ceilM - 0.038, coveCz);
          coveMesh.rotation.y = rotY;
          registerMesh(coveMesh, layerGroups.ceiling, null, `${cz.room_label} 暗藏灯槽`, false);
          coveMesh.castShadow = false;
          coveMesh.receiveShadow = false;
        }
      }
    }

    // Resolve the lowest finished ceiling elevation directly above any 2D point
    const resolveCeilingElevationMm = (pt: Point2D, roomId?: string): number => {
      let lowest = Infinity;
      for (const cz of proposal.ceiling_plan!.zones) {
        if (cz.polygon.length >= 3 && pointInPolygon2D(pt, cz.polygon)) {
          if (cz.finish_elevation_mm < lowest) lowest = cz.finish_elevation_mm;
        }
      }
      if (Number.isFinite(lowest)) return lowest;
      if (roomId) {
        const roomZone = proposal.ceiling_plan!.zones.find((z) => z.room_id === roomId);
        if (roomZone) return roomZone.finish_elevation_mm;
      }
      return netHeightMm;
    };

    const addCeilingFixtureMesh = (
      geo: THREE.BufferGeometry,
      role: MaterialRole,
      pos: [number, number, number],
      label: string,
      rotY = 0
    ) => {
      const mesh = new THREE.Mesh(geo, getMat(role));
      mesh.name = `12_CEILING_FIX_${label}`;
      mesh.userData.bimLayer = '12_CEILING_GEO';
      mesh.position.set(pos[0], pos[1], pos[2]);
      if (rotY) mesh.rotation.y = rotY;
      registerMesh(mesh, layerGroups.ceiling, null, label, false);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
    };

    // 5b. Linear HVAC supply/return slot grilles mounted flush on soffit underside
    for (const vent of proposal.ceiling_plan.hvac_vents || []) {
      if (vent.kind === 'inspection_hatch') continue;
      const ceilM = resolveCeilingElevationMm(vent.center, vent.room_id) * MM_TO_M;
      const wM = Math.max(0.25, vent.width_mm * MM_TO_M);
      const dM = Math.max(0.08, vent.depth_mm * MM_TO_M);
      addCeilingFixtureMesh(
        new THREE.BoxGeometry(wM, 0.014, dM),
        'luminaire_trim',
        [vent.center[0] * MM_TO_M, ceilM - 0.007, vent.center[1] * MM_TO_M],
        vent.label,
        (-vent.rotation_deg * Math.PI) / 180
      );
    }

    // 5c. Recessed downlights, spotlights, magnetic linear tracks, pendants & panel lights
    for (const lum of proposal.ceiling_plan.luminaires || []) {
      const ceilM = resolveCeilingElevationMm(lum.position, lum.room_id) * MM_TO_M;
      const lx = lum.position[0] * MM_TO_M;
      const lz = lum.position[1] * MM_TO_M;

      if (lum.kind === 'downlight' || lum.kind === 'spotlight') {
        const outerR = lum.kind === 'spotlight' ? 0.052 : 0.062;
        const innerR = outerR * 0.68;
        addCeilingFixtureMesh(
          new THREE.CylinderGeometry(outerR, outerR, 0.014, 16),
          'luminaire_trim',
          [lx, ceilM - 0.007, lz],
          lum.label
        );
        addCeilingFixtureMesh(
          new THREE.CylinderGeometry(innerR, innerR, 0.016, 16),
          'luminaire_glow',
          [lx, ceilM - 0.009, lz],
          `${lum.label}_glow`
        );
      } else if (lum.kind === 'linear_strip') {
        const endPt = lum.end_position ?? [lum.position[0] + 1400, lum.position[1]];
        const dx = (endPt[0] - lum.position[0]) * MM_TO_M;
        const dz = (endPt[1] - lum.position[1]) * MM_TO_M;
        const lenM = Math.max(0.6, Math.hypot(dx, dz));
        const mx = (lum.position[0] + endPt[0]) * 0.5 * MM_TO_M;
        const mz = (lum.position[1] + endPt[1]) * 0.5 * MM_TO_M;
        const rotY = Math.atan2(-dz, dx);
        addCeilingFixtureMesh(
          new THREE.BoxGeometry(lenM, 0.022, 0.056),
          'luminaire_trim',
          [mx, ceilM - 0.011, mz],
          lum.label,
          rotY
        );
        addCeilingFixtureMesh(
          new THREE.BoxGeometry(lenM * 0.94, 0.014, 0.03),
          'luminaire_glow',
          [mx, ceilM - 0.022, mz],
          `${lum.label}_glow`,
          rotY
        );
      } else if (lum.kind === 'pendant') {
        const dropM = Math.min(0.62, Math.max(0.36, ceilM - 1.98));
        const bodyY = ceilM - dropM;
        const hostFurn =
          lum.host_furniture_index !== undefined
            ? proposal.furniture_blocks[lum.host_furniture_index]
            : undefined;
        const rotY = hostFurn ? (-hostFurn.rotation_deg * Math.PI) / 180 : 0;
        const cosR = Math.cos(rotY);
        const sinR = Math.sin(rotY);
        const rodOff = 0.34;
        addCeilingFixtureMesh(
          new THREE.CylinderGeometry(0.06, 0.06, 0.02, 16),
          'luminaire_trim',
          [lx, ceilM - 0.01, lz],
          `${lum.label}_canopy`
        );
        addCeilingFixtureMesh(
          new THREE.CylinderGeometry(0.008, 0.008, dropM, 8),
          'luminaire_trim',
          [lx - rodOff * cosR, ceilM - dropM * 0.5, lz + rodOff * sinR],
          `${lum.label}_rod_l`
        );
        addCeilingFixtureMesh(
          new THREE.CylinderGeometry(0.008, 0.008, dropM, 8),
          'luminaire_trim',
          [lx + rodOff * cosR, ceilM - dropM * 0.5, lz - rodOff * sinR],
          `${lum.label}_rod_r`
        );
        addCeilingFixtureMesh(
          new THREE.BoxGeometry(1.05, 0.055, 0.08),
          'luminaire_trim',
          [lx, bodyY, lz],
          lum.label,
          rotY
        );
        addCeilingFixtureMesh(
          new THREE.BoxGeometry(0.98, 0.024, 0.05),
          'luminaire_glow',
          [lx, bodyY - 0.03, lz],
          `${lum.label}_glow`,
          rotY
        );
      } else if (lum.kind === 'panel_light' || lum.kind === 'bath_heater') {
        addCeilingFixtureMesh(
          new THREE.BoxGeometry(0.52, 0.014, 0.32),
          'luminaire_trim',
          [lx, ceilM - 0.007, lz],
          lum.label
        );
        addCeilingFixtureMesh(
          new THREE.BoxGeometry(0.46, 0.016, 0.26),
          'luminaire_glow',
          [lx, ceilM - 0.01, lz],
          `${lum.label}_glow`
        );
      } else if (lum.kind === 'mirror_light') {
        addCeilingFixtureMesh(
          new THREE.BoxGeometry(0.68, 0.026, 0.04),
          'luminaire_glow',
          [lx, Math.min(ceilM - 0.15, 2.02), lz],
          lum.label
        );
      }
    }
  }

  // 6. Furniture & fixed millwork blocks (proposal mode)
  if (options.mode === 'proposal' && proposal) {
    for (let i = 0; i < proposal.furniture_blocks.length; i++) {
      const furn = proposal.furniture_blocks[i];
      const def = getBlockDefinition(furn.block_name);
      const spec = getBlock3DSpec(furn.block_name, options.wardrobeHeightMm, netHeightMm);
      const furnGroup = new THREE.Group();
      furnGroup.name = `${def.layer}_${furn.block_name}_${i}`;
      furnGroup.userData.bimLayer = def.layer;
      furnGroup.userData.isTallCabinet = Boolean(def.isTallCabinet);
      furnGroup.userData.blockName = furn.block_name;
      furnGroup.position.set(furn.insert_point[0] * MM_TO_M, 0, furn.insert_point[1] * MM_TO_M);
      furnGroup.rotation.y = (-furn.rotation_deg * Math.PI) / 180;

      for (const part of spec.parts) {
        const pwM = Math.max(0.02, furn.width * part.widthRatio * MM_TO_M);
        const pdM = Math.max(0.02, furn.depth * part.depthRatio * MM_TO_M);
        const phM = Math.max(0.02, part.heightMm * MM_TO_M);
        const geo = new THREE.BoxGeometry(pwM, phM, pdM);
        const mesh = new THREE.Mesh(geo, getMat(roleFromPart(part.role)));
        mesh.userData.bimLayer = def.layer;
        mesh.userData.isTallCabinet = Boolean(def.isTallCabinet);
        mesh.position.set(
          furn.width * part.offsetXRatio * MM_TO_M,
          (part.baseZMm + part.heightMm / 2) * MM_TO_M,
          furn.depth * part.offsetYRatio * MM_TO_M
        );
        registerMesh(
          mesh,
          furnGroup,
          { kind: 'furniture', index: i },
          `${spec.label} (${furn.width}×${furn.depth})`,
          part.role !== 'glass'
        );
      }

      // Stage 5 Clay Semantic Detail: subtle door panel seams on full-height custom cabinets
      if (options.claySemanticDetail && def.isTallCabinet && furn.width >= 800) {
        const panelCount = Math.max(2, Math.min(6, Math.round(furn.width / 480)));
        const cabH = Math.min(spec.totalHeightMm, netHeightMm) * MM_TO_M;
        const halfW = (furn.width * MM_TO_M) / 2;
        const frontZ = (furn.depth * MM_TO_M) / 2 + 0.003;
        const seamVerts: number[] = [];
        for (let p = 1; p < panelCount; p++) {
          const sx = -halfW + (furn.width * MM_TO_M * p) / panelCount;
          seamVerts.push(sx, 0.08, frontZ, sx, Math.max(0.12, cabH - 0.03), frontZ);
        }
        // Subtle toe-kick & top reveal horizontal lines
        seamVerts.push(-halfW, 0.08, frontZ, halfW, 0.08, frontZ);
        if (cabH > 2.0) {
          seamVerts.push(-halfW, cabH - 0.03, frontZ, halfW, cabH - 0.03, frontZ);
        }
        const seamGeo = new THREE.BufferGeometry();
        seamGeo.setAttribute('position', new THREE.Float32BufferAttribute(seamVerts, 3));
        const seamLines = new THREE.LineSegments(seamGeo, cabinetSeamMaterial);
        seamLines.userData.isEdgeLine = true;
        seamLines.raycast = () => {};
        furnGroup.add(seamLines);
      }

      layerGroups.furniture.add(furnGroup);
    }
  }

  // 7. Proposal MEP points at real elevation_mm
  if (options.mode === 'proposal' && proposal?.mep_points) {
    for (let i = 0; i < proposal.mep_points.length; i++) {
      const mp = proposal.mep_points[i];
      const meta = MEP_POINT_META[mp.kind];
      const isElec = mp.system === 'electrical';
      const geo =
        mp.kind === 'drain_outlet'
          ? new THREE.CylinderGeometry(0.06, 0.06, 0.02, 16)
          : new THREE.BoxGeometry(0.11, 0.11, 0.045);
      const mesh = new THREE.Mesh(geo, getMat(isElec ? 'mep_elec' : 'mep_plumb'));
      const layerTag = isElec ? '10_MEP_ELEC' : '11_MEP_PLUMB';
      mesh.name = `${layerTag}_${mp.id}`;
      mesh.userData.bimLayer = layerTag;
      mesh.position.set(
        mp.position[0] * MM_TO_M,
        Math.max(0.02, mp.elevation_mm * MM_TO_M),
        mp.position[1] * MM_TO_M
      );
      registerMesh(
        mesh,
        layerGroups.mep,
        { kind: 'mep_point', index: i },
        `${meta.label} ${mp.id} (H+${mp.elevation_mm})`,
        true
      );
    }
  }

  // 8. 3D Clash bounding boxes (kept in overlayGroup, excluded from exports)
  // Tri-color policy: ONLY render 3D translucent boxes for Red & Yellow issues.
  // Blue site-checklist items are strictly list-only so the 3D white-model viewport stays clean.
  for (const clash of clashes) {
    if (clash.triColorSeverity === 'blue') continue;
    const [minX, minY, minZ, maxX, maxY, maxZ] = clash.boundsMm;
    const wM = Math.max(0.14, (maxX - minX) * MM_TO_M);
    const dM = Math.max(0.14, (maxY - minY) * MM_TO_M);
    const hM = Math.max(0.14, (maxZ - minZ) * MM_TO_M);
    const isHighlighted = options.highlightedClashId === clash.id;
    const isRed = clash.triColorSeverity ? clash.triColorSeverity === 'red' : clash.severity === 'fail';
    const color = isRed ? 0xc84b31 : 0xc57b27;

    const geo = new THREE.BoxGeometry(wM, hM, dM);
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: isHighlighted ? 0.36 : 0.18,
      depthWrite: false,
      clippingPlanes: options.clippingPlanes,
    });
    const box = new THREE.Mesh(geo, mat);
    box.position.set(
      ((minX + maxX) / 2) * MM_TO_M,
      ((minZ + maxZ) / 2) * MM_TO_M,
      ((minY + maxY) / 2) * MM_TO_M
    );
    box.userData.clashId = clash.id;
    box.userData.entity = clash.entity ?? null;
    if (clash.entity) pickables.push(box);

    const edges = new THREE.EdgesGeometry(geo);
    const lineMat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: isHighlighted ? 1 : 0.78,
      clippingPlanes: options.clippingPlanes,
    });
    const lineSeg = new THREE.LineSegments(edges, lineMat);
    lineSeg.raycast = () => {};
    box.add(lineSeg);
    layerGroups.clashes.add(box);
  }

  // 8b. Dynamic 3D Safety Clearance Envelopes (kept in overlayGroup, excluded from exports)
  if (proposal && proposal.furniture_blocks.length > 0) {
    const clashedFurnIndices = new Set<number>();
    for (const c of clashes) {
      if (c.triColorSeverity === 'blue') continue;
      if (c.entity?.kind === 'furniture') {
        clashedFurnIndices.add(c.entity.index);
      }
    }

    proposal.furniture_blocks.forEach((fb, idx) => {
      const env = fb.clearance_envelope || getDefaultClearanceEnvelope(fb.block_name);
      if (!env || env.front_depth_mm <= 0) return;

      const isClashed = clashedFurnIndices.has(idx);
      const envColor = isClashed ? 0xe11d48 : 0x0ea5e9;
      const sidePad = env.side_gap_mm ?? 0;
      const wM = Math.max(0.1, (fb.width + sidePad * 2) * MM_TO_M);
      const dM = Math.max(0.1, env.front_depth_mm * MM_TO_M);
      const hM = Math.max(0.2, Math.min(1.6, (fb.z_max_mm ?? 1100) * MM_TO_M));

      const geo = new THREE.BoxGeometry(wM, hM, dM);
      const mat = new THREE.MeshBasicMaterial({
        color: envColor,
        transparent: true,
        opacity: isClashed ? 0.24 : 0.12,
        depthWrite: false,
        clippingPlanes: options.clippingPlanes,
      });
      const envMesh = new THREE.Mesh(geo, mat);
      const rad = (fb.rotation_deg * Math.PI) / 180;
      const forwardOffsetMm = fb.depth / 2 + env.front_depth_mm / 2;
      const cxMm = fb.insert_point[0] - Math.sin(rad) * forwardOffsetMm;
      const cyMm = fb.insert_point[1] + Math.cos(rad) * forwardOffsetMm;

      envMesh.position.set(
        cxMm * MM_TO_M,
        (floorBuildupMm * MM_TO_M) + hM / 2,
        cyMm * MM_TO_M
      );
      envMesh.rotation.y = -rad;
      envMesh.userData.phase = 'installation';
      envMesh.raycast = () => {};

      const edges = new THREE.EdgesGeometry(geo);
      const lineMat = new THREE.LineBasicMaterial({
        color: envColor,
        transparent: true,
        opacity: isClashed ? 0.85 : 0.45,
        clippingPlanes: options.clippingPlanes,
      });
      const wire = new THREE.LineSegments(edges, lineMat);
      wire.raycast = () => {};
      envMesh.add(wire);
      layerGroups.envelopes.add(envMesh);
    });
  }

  let currentSelectedEntity: SelectedEntity = options.selectedEntity ?? null;
  const highlightedMeshes: THREE.Mesh[] = [];

  // P0-6: Zero-geometry-rebuild selection highlighting
  const setSelectedEntity = (nextEntity: SelectedEntity) => {
    currentSelectedEntity = nextEntity ?? null;
    for (const mesh of highlightedMeshes) {
      if (mesh.userData.baseMaterial) {
        mesh.material = mesh.userData.baseMaterial as THREE.Material;
      }
    }
    highlightedMeshes.length = 0;
    for (const m of selectionClones) m.dispose();
    selectionClones.length = 0;

    if (!currentSelectedEntity) return;
    for (const obj of pickables) {
      if (!(obj instanceof THREE.Mesh)) continue;
      const ent = obj.userData.entity as SelectedEntity | undefined;
      if (!ent || !isSameEntity(ent, currentSelectedEntity)) continue;
      const baseMat = (obj.userData.baseMaterial || obj.material) as THREE.MeshStandardMaterial;
      if (!baseMat || typeof baseMat.clone !== 'function') continue;
      const selMat = baseMat.clone();
      selMat.emissive = new THREE.Color(0x2563eb);
      selMat.emissiveIntensity = 0.28;
      obj.material = selMat;
      selectionClones.push(selMat);
      highlightedMeshes.push(obj);
    }
  };

  const applyPreset = (preset: MaterialPreset3D) => {
    const palette =
      preset === 'clay' ? CLAY_STYLES : preset === 'semantic' ? SEMANTIC_STYLES : XRAY_STYLES;

    for (const [role, mat] of materials.entries()) {
      const style = palette[role];
      mat.color.setHex(style.color);
      mat.roughness = style.roughness ?? 0.88;
      mat.metalness = style.metalness ?? 0.02;
      mat.wireframe = Boolean(style.wireframe);
      mat.emissive.setHex(style.emissive ?? 0x000000);
      mat.emissiveIntensity = style.emissiveIntensity ?? 0;
      const opacity = style.opacity ?? 1;
      mat.opacity = opacity;
      mat.transparent = opacity < 0.999;
      mat.depthWrite = opacity >= 0.999;
      mat.needsUpdate = true;
    }

    const showEdges = preset === 'clay' && options.showEdges !== false;
    for (const line of edgeLines) {
      line.visible = showEdges;
    }
    edgeMaterial.opacity = preset === 'clay' ? 0.42 : 0.2;

    if (currentSelectedEntity) {
      setSelectedEntity(currentSelectedEntity);
    }
  };

  applyPreset(options.preset);
  setSelectedEntity(currentSelectedEntity);

  const dispose = () => {
    setSelectedEntity(null);
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else if (obj.material) {
          obj.material.dispose();
        }
      }
    });
    for (const m of selectionClones) m.dispose();
    edgeMaterial.dispose();
    cabinetSeamMaterial.dispose();
    pavingGridMaterial.dispose();
  };

  return {
    root,
    exportGroup,
    overlayGroup,
    layerGroups,
    boundsMm,
    pickables,
    applyPreset,
    setSelectedEntity,
    dispose,
  };
}
