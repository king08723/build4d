import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  AlertTriangle,
  ArrowRight,
  Box,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Compass,
  Eye,
  EyeOff,
  Footprints,
  Layers,
  Orbit,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Ruler,
  Scissors,
  Sliders,
  Sparkles,
} from 'lucide-react';
import {
  DEFAULT_SLAB_HEIGHT_MM,
  type Beam,
  type BimDocument,
  type BimMeta,
  type ConstructionPhase,
  type DesignProposal,
  type Opening,
  type Point2D,
  type ProposalMepPoint,
  type SelectedEntity,
  type SpatialClash3D,
  polygonCentroid,
} from '../shared/bimSchema';
import {
  type Bim3dBuildResult,
  type LayerKey3D,
  type MaterialPreset3D,
  buildBim3dScene,
} from '../lib/bim3dBuilder';
import { selectUnifiedAudit } from '../store/useAuditStore';
import { pointInPolygon2D } from '../lib/roomTopology';
import { applyPhase4dVisibility } from '../lib/phase4dEngine';
import { Timeline4dBar } from './Timeline4dBar';
import { type CustomRenderCameraJob, useRenderStore } from '../store/useRenderStore';
import { isSameSelectedEntity, useViewportStore } from '../store/useViewportStore';
import { useBimStore } from '../store/useBimStore';
import {
  captureViewportPng,
  downloadSketchUpHelperRuby,
  exportBim3dToGlb,
  exportBim3dToObj,
  exportBim3dToSketchUpDae,
} from '../lib/bim3dExporters';

export type CameraViewMode = 'orbit' | 'walk' | 'elevation';
export type ElevationFacing = 'north' | 'south' | 'east' | 'west';

export interface Model3dExportActions {
  exportGlb: () => Promise<void>;
  exportObj: () => void;
  exportSketchUpDae: () => void;
  exportSketchUpRuby: () => void;
  capturePng: () => void;
}

interface Model3dWorkspaceProps {
  document: BimDocument;
  finalizedProposal: DesignProposal | null;
  wardrobeHeightMm: number;
  onUpdateMeta: (patch: Partial<BimMeta>) => void;
  onUpdateOpening: (updated: Opening) => void;
  onUpdateNewOpening: (index: number, updated: Opening) => void;
  onUpdateBeam: (updated: Beam) => void;
  onUpdateMepPoint: (index: number, updated: ProposalMepPoint) => void;
  onGoToBaseStage: () => void;
  onGoToDesignStage: () => void;
  onGoToRenderStage?: () => void;
  onRegisterExporters?: (actions: Model3dExportActions | null) => void;
  onNotify?: (msg: string) => void;
}

const LAYER_META: { key: LayerKey3D; label: string }[] = [
  { key: 'walls', label: '结构墙与隔墙' },
  { key: 'openings', label: '门窗洞口' },
  { key: 'beams', label: '结构梁与立管' },
  { key: 'floor', label: '楼板与地坪' },
  { key: 'ceiling', label: '天花吊顶' },
  { key: 'furniture', label: '定制与家具' },
  { key: 'mep', label: '水电点位' },
  { key: 'envelopes', label: '安全包络体' },
  { key: 'clashes', label: '防踩坑红框' },
];

const FACING_LABELS: Record<ElevationFacing, string> = {
  north: '北',
  south: '南',
  east: '东',
  west: '西',
};

const MM_TO_M = 0.001;

export const Model3dWorkspace: React.FC<Model3dWorkspaceProps> = ({
  document,
  finalizedProposal,
  wardrobeHeightMm,
  onUpdateMeta,
  onUpdateOpening,
  onUpdateNewOpening,
  onUpdateBeam,
  onUpdateMepPoint,
  onGoToBaseStage,
  onGoToDesignStage,
  onGoToRenderStage,
  onRegisterExporters,
  onNotify,
}) => {
  const hasFloorplan = document.base_structure.walls.length > 0;
  const slabHeightMm = document.meta.slab_height_mm ?? DEFAULT_SLAB_HEIGHT_MM;
  const floorBuildupMm = document.meta.floor_buildup_mm ?? 50;
  const netHeightMm = Math.max(2200, slabHeightMm - floorBuildupMm);

  const [preset, setPreset] = useState<MaterialPreset3D>('clay');
  const [cameraMode, setCameraMode] = useState<CameraViewMode>('orbit');
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightTab, setRightTab] = useState<'clashes' | 'params'>('clashes');
  const [clashFilter, setClashFilter] = useState<'all' | 'red' | 'yellow' | 'blue'>('all');

  const [layerVisible, setLayerVisible] = useState<Record<LayerKey3D, boolean>>({
    walls: true,
    openings: true,
    beams: true,
    floor: true,
    ceiling: false, // Hidden by default so interior layout & beams are immediately clear
    furniture: true,
    mep: true,
    envelopes: false,
    clashes: true,
  });

  // 4D Construction Phase Timeline state (visibility-only, zero geometry rebuild)
  const [activePhase4d, setActivePhase4d] = useState<ConstructionPhase | null>(null);
  const [onlyCurrentPhase4d, setOnlyCurrentPhase4d] = useState(false);

  // Elevation section rail height (mm). Default = full height + 200 (no cut)
  const [sectionHeightMm, setSectionHeightMm] = useState<number>(slabHeightMm + 100);
  const [sectionEnabled, setSectionEnabled] = useState<boolean>(false);

  // P0-6: Share selectedEntity with 2D & split-3D via useViewportStore
  const selectedEntity = useViewportStore((s) => s.selectedEntity);
  const setSelectedEntity = useViewportStore((s) => s.setSelectedEntity);
  const selectedEntityRef = useRef(selectedEntity);
  selectedEntityRef.current = selectedEntity;
  const [highlightedClashId, setHighlightedClashId] = useState<string | null>(null);
  const [activeElevation, setActiveElevation] = useState<{
    roomId: string;
    roomLabel: string;
    facing: ElevationFacing;
  } | null>(null);

  // Clear stale proposal-specific selection when finalized proposal changes
  useEffect(() => {
    setHighlightedClashId(null);
    const prev = useViewportStore.getState().selectedEntity;
    if (
      prev &&
      (prev.kind === 'new_opening' || prev.kind === 'mep_point' || prev.kind === 'furniture')
    ) {
      setSelectedEntity(null);
    }
  }, [finalizedProposal?.proposal_id, setSelectedEntity]);

  // Sync section slider ceiling cap if slabHeightMm increases
  useEffect(() => {
    if (!sectionEnabled) {
      setSectionHeightMm(slabHeightMm + 100);
    }
  }, [slabHeightMm, sectionEnabled]);

  const unifiedAudit = useMemo(
    () =>
      selectUnifiedAudit(document, finalizedProposal, {
        mode: finalizedProposal ? 'proposal' : 'base',
        wardrobeHeightMm,
      }),
    [document, finalizedProposal, wardrobeHeightMm]
  );

  // Strictly pass ONLY active Red & Yellow 3D clashes to the Three.js scene builder (never Blue or waived)
  const clashes = useMemo(
    () => unifiedAudit.clashes3d.filter((c) => c.triColorSeverity !== 'blue'),
    [unifiedAudit.clashes3d]
  );

  const blueIssues = useMemo(
    () => unifiedAudit.issues.filter((i) => i.severity === 'blue'),
    [unifiedAudit.issues]
  );

  const redClashes = useMemo(
    () => clashes.filter((c) => (c.triColorSeverity ? c.triColorSeverity === 'red' : c.severity === 'fail')),
    [clashes]
  );
  const yellowClashes = useMemo(
    () => clashes.filter((c) => (c.triColorSeverity ? c.triColorSeverity === 'yellow' : c.severity === 'warn')),
    [clashes]
  );

  const failCount = redClashes.length;
  const warnCount = yellowClashes.length;
  const blueCount = blueIssues.length;

  const roomsList = useMemo(() => {
    if (finalizedProposal?.post_rooms?.length) {
      return finalizedProposal.post_rooms.map((r) => ({
        id: r.id,
        label: r.label,
        polygon: r.polygon,
      }));
    }
    return document.base_structure.rooms.map((r) => ({
      id: r.id,
      label: r.original_label,
      polygon: r.polygon,
    }));
  }, [finalizedProposal, document.base_structure.rooms]);

  const lowestBeamBottomMm = useMemo(() => {
    let minBot = netHeightMm;
    for (const b of document.base_structure.beams) {
      minBot = Math.min(minBot, netHeightMm - b.height_lg);
    }
    return minBot;
  }, [document.base_structure.beams, netHeightMm]);

  // Three.js refs
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const perspCamRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orthoCamRef = useRef<THREE.OrthographicCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const transformControlsRef = useRef<TransformControls | null>(null);
  const gizmoProxyRef = useRef<THREE.Object3D | null>(null);
  const [gizmoMode, setGizmoMode] = useState<'translate' | 'rotate'>('translate');
  const [isSpacePanning, setIsSpacePanning] = useState(false);
  const isSpacePanningRef = useRef(false);
  const finalizedProposalRef = useRef(finalizedProposal);
  finalizedProposalRef.current = finalizedProposal;
  const buildRef = useRef<Bim3dBuildResult | null>(null);

  // Shared clipping planes: [0] horizontal elevation cut, [1] front-wall elevation view cut
  const horizontalClipRef = useRef(new THREE.Plane(new THREE.Vector3(0, -1, 0), 10));
  const elevationClipRef = useRef(new THREE.Plane(new THREE.Vector3(0, 0, -1), 100));
  const cameraModeRef = useRef<CameraViewMode>(cameraMode);
  cameraModeRef.current = cameraMode;

  // Walk mode state
  const walkStateRef = useRef({
    yaw: Math.PI / 4,
    pitch: -0.05,
    keys: new Set<string>(),
    dragging: false,
    lastX: 0,
    lastY: 0,
    movedDistance: 0,
  });

  // Camera smooth animation target
  const camAnimRef = useRef<{
    active: boolean;
    endPos: THREE.Vector3;
    endTarget: THREE.Vector3;
  } | null>(null);

  const hasInitializedCameraRef = useRef(false);
  const customCamSeqRef = useRef(0);

  const resetOrbitCamera = useCallback(() => {
    const build = buildRef.current;
    const cam = perspCamRef.current;
    const controls = controlsRef.current;
    if (!build || !cam || !controls) return;
    const { minX, maxX, minY, maxY, maxZ } = build.boundsMm;
    const cx = ((minX + maxX) / 2) * MM_TO_M;
    const cz = ((minY + maxY) / 2) * MM_TO_M;
    const span = Math.max(maxX - minX, maxY - minY, 6000) * MM_TO_M;

    elevationClipRef.current.constant = 500;
    setActiveElevation(null);
    setCameraMode('orbit');
    controls.enabled = true;
    camAnimRef.current = {
      active: true,
      endPos: new THREE.Vector3(cx + span * 0.72, (maxZ * MM_TO_M) + span * 0.68, cz + span * 0.78),
      endTarget: new THREE.Vector3(cx, (maxZ * MM_TO_M) * 0.35, cz),
    };
  }, []);

  // Initialize WebGLRenderer, Scene, Cameras, OrbitControls & render loop
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !hasFloorplan) return;

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true, // Needed for instant PNG white-model snapshots
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.localClippingEnabled = true;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    // Studio drafting lights (soft key + sky fill for architectural clay modeling)
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0xd8dee9, 1.15);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfffdf8, 1.35);
    keyLight.position.set(16, 26, 14);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 65;
    const d = 18;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xe0f2fe, 0.55);
    fillLight.position.set(-14, 12, -12);
    scene.add(fillLight);

    const grid = new THREE.GridHelper(32, 32, 0xcbd5e1, 0xe2e8f0);
    grid.position.set(5, -0.085, 5);
    scene.add(grid);

    const perspCam = new THREE.PerspectiveCamera(45, width / height, 0.08, 180);
    perspCam.position.set(12, 10, 14);
    perspCamRef.current = perspCam;

    const aspect = width / height;
    const orthoHalfH = 2.6;
    const orthoCam = new THREE.OrthographicCamera(
      -orthoHalfH * aspect,
      orthoHalfH * aspect,
      orthoHalfH,
      -orthoHalfH,
      0.05,
      120
    );
    orthoCamRef.current = orthoCam;

    const controls = new OrbitControls(perspCam, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.minDistance = 0.8;
    controls.maxDistance = 55;
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };
    controlsRef.current = controls;

    // P2-3: Persist 3D camera pose across 2D / Split / Full 3D switches
    const saveCameraPose = () => {
      if (cameraModeRef.current !== 'orbit') return;
      useViewportStore.getState().setCamera3dPose({
        pos: [perspCam.position.x, perspCam.position.y, perspCam.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
      });
    };
    controls.addEventListener('end', saveCameraPose);

    // P2-1: 3D TransformControls Spatial Gizmo
    const gizmoProxy = new THREE.Object3D();
    scene.add(gizmoProxy);
    gizmoProxyRef.current = gizmoProxy;

    const tc = new TransformControls(perspCam, renderer.domElement);
    tc.setSize(0.75);
    tc.setTranslationSnap(0.05);
    tc.setRotationSnap(THREE.MathUtils.degToRad(15));
    scene.add(tc.getHelper());
    transformControlsRef.current = tc;

    let gizmoStart: {
      pos: THREE.Vector3;
      rotY: number;
      entity: SelectedEntity;
      meshes: { obj: THREE.Object3D; basePos: THREE.Vector3; baseRotY: number }[];
    } | null = null;

    tc.addEventListener('dragging-changed', (ev) => {
      const dragging = Boolean((ev as { value?: boolean }).value);
      if (cameraModeRef.current === 'orbit') {
        controls.enabled = !dragging;
      }
      if (dragging) {
        const build = buildRef.current;
        const sel = selectedEntityRef.current;
        const meshes: { obj: THREE.Object3D; basePos: THREE.Vector3; baseRotY: number }[] = [];
        if (build && sel) {
          for (const obj of build.pickables) {
            if (obj.userData?.entity && isSameSelectedEntity(obj.userData.entity, sel)) {
              meshes.push({ obj, basePos: obj.position.clone(), baseRotY: obj.rotation.y });
            }
          }
        }
        gizmoStart = {
          pos: gizmoProxy.position.clone(),
          rotY: gizmoProxy.rotation.y,
          entity: sel,
          meshes,
        };
      } else if (gizmoStart && gizmoStart.entity && finalizedProposalRef.current) {
        const dxMm = Math.round((gizmoProxy.position.x - gizmoStart.pos.x) / MM_TO_M);
        const dzMm = Math.round((gizmoProxy.position.z - gizmoStart.pos.z) / MM_TO_M);
        const dyMm = Math.round((gizmoProxy.position.y - gizmoStart.pos.y) / MM_TO_M);
        const dRotDeg = Math.round(THREE.MathUtils.radToDeg(-(gizmoProxy.rotation.y - gizmoStart.rotY)));
        const sel = gizmoStart.entity;
        const propId = finalizedProposalRef.current.proposal_id;
        gizmoStart = null;

        if (dxMm !== 0 || dzMm !== 0 || dyMm !== 0 || dRotDeg !== 0) {
          if (sel.kind === 'furniture') {
            useBimStore.getState().commitDoc(
              (prev) => ({
                ...prev,
                design_proposals: prev.design_proposals.map((p) =>
                  p.proposal_id === propId
                    ? {
                        ...p,
                        furniture_blocks: p.furniture_blocks.map((f, idx) =>
                          idx === sel.index
                            ? {
                                ...f,
                                insert_point: [
                                  Math.round(f.insert_point[0] + dxMm),
                                  Math.round(f.insert_point[1] + dzMm),
                                ],
                                rotation_deg: (((f.rotation_deg + dRotDeg) % 360) + 360) % 360,
                              }
                            : f
                        ),
                      }
                    : p
                ),
              }),
              '3D 变换家具'
            );
          } else if (sel.kind === 'mep_point') {
            useBimStore.getState().commitDoc(
              (prev) => ({
                ...prev,
                design_proposals: prev.design_proposals.map((p) =>
                  p.proposal_id === propId
                    ? {
                        ...p,
                        mep_points: (p.mep_points || []).map((mp, idx) =>
                          idx === sel.index
                            ? {
                                ...mp,
                                position: [
                                  Math.round(mp.position[0] + dxMm),
                                  Math.round(mp.position[1] + dzMm),
                                ],
                                elevation_mm: Math.max(
                                  0,
                                  Math.min(3000, Math.round(mp.elevation_mm + dyMm))
                                ),
                                source: 'manual',
                              }
                            : mp
                        ),
                      }
                    : p
                ),
              }),
              '3D 调整水电点位'
            );
          }
        }
      }
    });

    tc.addEventListener('objectChange', () => {
      if (!gizmoStart) return;
      const dx = gizmoProxy.position.x - gizmoStart.pos.x;
      const dy = gizmoProxy.position.y - gizmoStart.pos.y;
      const dz = gizmoProxy.position.z - gizmoStart.pos.z;
      const dRot = gizmoProxy.rotation.y - gizmoStart.rotY;
      for (const m of gizmoStart.meshes) {
        m.obj.position.set(m.basePos.x + dx, m.basePos.y + dy, m.basePos.z + dz);
        m.obj.rotation.y = m.baseRotY + dRot;
      }
    });

    // Resize handling
    const resizeObs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect.width;
        const h = entry.contentRect.height;
        if (w <= 0 || h <= 0) continue;
        renderer.setSize(w, h);
        perspCam.aspect = w / h;
        perspCam.updateProjectionMatrix();
        const halfH = (orthoCam.top - orthoCam.bottom) / 2;
        const nextAsp = w / h;
        orthoCam.left = -halfH * nextAsp;
        orthoCam.right = halfH * nextAsp;
        orthoCam.updateProjectionMatrix();
      }
    });
    resizeObs.observe(container);

    // Raycast click selection & Walk pointer controls
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const setSpacePanMode = (active: boolean) => {
      if (isSpacePanningRef.current === active) return;
      isSpacePanningRef.current = active;
      setIsSpacePanning(active);
      controls.mouseButtons.LEFT = active ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
      if (cameraModeRef.current === 'orbit') {
        renderer.domElement.style.cursor = 'grab';
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
      camAnimRef.current = null;
      if (cameraModeRef.current === 'walk') {
        walkStateRef.current.dragging = true;
        walkStateRef.current.lastX = e.clientX;
        walkStateRef.current.lastY = e.clientY;
        walkStateRef.current.movedDistance = 0;
      } else if (
        cameraModeRef.current === 'orbit' &&
        (isSpacePanningRef.current || e.button === 1 || e.button === 2)
      ) {
        renderer.domElement.style.cursor = 'grabbing';
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (cameraModeRef.current !== 'walk' || !walkStateRef.current.dragging) return;
      const dx = e.clientX - walkStateRef.current.lastX;
      const dy = e.clientY - walkStateRef.current.lastY;
      walkStateRef.current.lastX = e.clientX;
      walkStateRef.current.lastY = e.clientY;
      walkStateRef.current.movedDistance += Math.abs(dx) + Math.abs(dy);
      walkStateRef.current.yaw -= dx * 0.0045;
      walkStateRef.current.pitch = Math.max(
        -1.0,
        Math.min(1.0, walkStateRef.current.pitch - dy * 0.004)
      );
    };

    const onPointerUp = (e: PointerEvent) => {
      if (cameraModeRef.current === 'walk') {
        walkStateRef.current.dragging = false;
      }
      if (isSpacePanningRef.current) {
        renderer.domElement.style.cursor = 'grab';
        return;
      }
      if (e.button !== 0) {
        if (cameraModeRef.current === 'orbit') {
          renderer.domElement.style.cursor = 'grab';
        }
        return;
      }
      if (e.target !== renderer.domElement) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
      const build = buildRef.current;
      if (!build) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      const activeCam = cameraModeRef.current === 'elevation' ? orthoCam : perspCam;
      raycaster.setFromCamera(pointer, activeCam);
      const hits = raycaster.intersectObjects(build.pickables, false);
      const visibleHit = hits.find((h) => {
        let cur: THREE.Object3D | null = h.object;
        while (cur) {
          if (!cur.visible) return false;
          cur = cur.parent;
        }
        return Boolean(h.object.userData?.entity);
      });
      if (visibleHit) {
        const ent = visibleHit.object.userData.entity as SelectedEntity;
        setSelectedEntity(ent);
        if (visibleHit.object.userData.clashId) {
          setHighlightedClashId(String(visibleHit.object.userData.clashId));
          setRightTab('clashes');
        } else {
          setRightTab('params');
        }
        setRightOpen(true);
      } else {
        setSelectedEntity(null);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }

      if (
        e.code === 'Space' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        cameraModeRef.current === 'orbit'
      ) {
        e.preventDefault();
        setSpacePanMode(true);
        return;
      }

      if (e.key === 'Escape') {
        if (cameraModeRef.current !== 'orbit') {
          e.preventDefault();
          resetOrbitCamera();
        } else if (selectedEntityRef.current) {
          e.preventDefault();
          setSelectedEntity(null);
        }
        return;
      }

      if (cameraModeRef.current === 'walk') {
        walkStateRef.current.keys.add(e.key.toLowerCase());
        return;
      }

      // P1-7: 3D Camera preset shortcuts (1 Top / 2 Iso / F Focus Selected)
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const build = buildRef.current;
        if (!build) return;
        const { minX, maxX, minY, maxY, maxZ } = build.boundsMm;
        const cx = ((minX + maxX) / 2) * MM_TO_M;
        const cz = ((minY + maxY) / 2) * MM_TO_M;
        const span = Math.max(maxX - minX, maxY - minY, 6000) * MM_TO_M;
        if (e.key === '1') {
          e.preventDefault();
          elevationClipRef.current.constant = 500;
          setActiveElevation(null);
          setCameraMode('orbit');
          controls.enabled = true;
          camAnimRef.current = {
            active: true,
            endPos: new THREE.Vector3(cx, maxZ * MM_TO_M + span * 1.25, cz + 0.08),
            endTarget: new THREE.Vector3(cx, 0, cz),
          };
          return;
        }
        if (e.key === '2') {
          e.preventDefault();
          resetOrbitCamera();
          return;
        }
        if (e.key === 'g' || e.key === 'G') {
          e.preventDefault();
          setGizmoMode('translate');
          return;
        }
        if (e.key === 'r' || e.key === 'R') {
          if (selectedEntityRef.current?.kind === 'furniture') {
            e.preventDefault();
            setGizmoMode('rotate');
          }
          return;
        }
        if (e.key === 'f' || e.key === 'F') {
          const sel = selectedEntityRef.current;
          if (!sel) return;
          const box = new THREE.Box3();
          let matched = false;
          for (const obj of build.pickables) {
            if (obj.userData?.entity && isSameSelectedEntity(obj.userData.entity, sel)) {
              box.expandByObject(obj);
              matched = true;
            }
          }
          if (matched && !box.isEmpty()) {
            e.preventDefault();
            const center = new THREE.Vector3();
            const size = new THREE.Vector3();
            box.getCenter(center);
            box.getSize(size);
            const radius = Math.max(size.length() * 0.85, 2.2);
            elevationClipRef.current.constant = 500;
            setActiveElevation(null);
            setCameraMode('orbit');
            controls.enabled = true;
            camAnimRef.current = {
              active: true,
              endPos: new THREE.Vector3(center.x + radius, center.y + radius * 0.85, center.z + radius),
              endTarget: center,
            };
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      walkStateRef.current.keys.delete(e.key.toLowerCase());
      if (e.code === 'Space') {
        setSpacePanMode(false);
      }
    };

    const onWindowBlur = () => {
      walkStateRef.current.keys.clear();
      walkStateRef.current.dragging = false;
      setSpacePanMode(false);
    };

    let lastHoverTs = 0;
    const onCanvasHover = (e: PointerEvent) => {
      if (cameraModeRef.current === 'walk') return;
      if (isSpacePanningRef.current) {
        renderer.domElement.style.cursor = e.buttons & 1 ? 'grabbing' : 'grab';
        return;
      }
      const now = performance.now();
      if (now - lastHoverTs < 60) return;
      lastHoverTs = now;
      const build = buildRef.current;
      if (!build) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      const activeCam = cameraModeRef.current === 'elevation' ? orthoCam : perspCam;
      raycaster.setFromCamera(pointer, activeCam);
      const hits = raycaster.intersectObjects(build.pickables, false);
      renderer.domElement.style.cursor = hits.length > 0 ? 'pointer' : 'grab';
    };

    const dom = renderer.domElement;
    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onCanvasHover);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);

    let rafId = 0;
    let prevTime = performance.now();

    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - prevTime) / 1000);
      prevTime = now;

      const mode = cameraModeRef.current;

      if (mode === 'walk') {
        const ws = walkStateRef.current;
        const speed = (ws.keys.has('shift') ? 5.2 : 2.6) * dt;
        const forward = new THREE.Vector3(-Math.sin(ws.yaw), 0, -Math.cos(ws.yaw));
        const right = new THREE.Vector3(Math.cos(ws.yaw), 0, -Math.sin(ws.yaw));

        if (ws.keys.has('w') || ws.keys.has('arrowup')) {
          perspCam.position.addScaledVector(forward, speed);
        }
        if (ws.keys.has('s') || ws.keys.has('arrowdown')) {
          perspCam.position.addScaledVector(forward, -speed);
        }
        if (ws.keys.has('a') || ws.keys.has('arrowleft')) {
          perspCam.position.addScaledVector(right, -speed);
        }
        if (ws.keys.has('d') || ws.keys.has('arrowright')) {
          perspCam.position.addScaledVector(right, speed);
        }
        perspCam.position.y = 1.65;

        const lookTarget = new THREE.Vector3(
          perspCam.position.x - Math.sin(ws.yaw) * Math.cos(ws.pitch),
          perspCam.position.y + Math.sin(ws.pitch),
          perspCam.position.z - Math.cos(ws.yaw) * Math.cos(ws.pitch)
        );
        perspCam.lookAt(lookTarget);
        renderer.render(scene, perspCam);
        return;
      }

      if (camAnimRef.current?.active) {
        const anim = camAnimRef.current;
        const cam = mode === 'elevation' ? orthoCam : perspCam;
        cam.position.lerp(anim.endPos, 0.14);
        controls.target.lerp(anim.endTarget, 0.14);
        if (
          cam.position.distanceTo(anim.endPos) < 0.03 &&
          controls.target.distanceTo(anim.endTarget) < 0.03
        ) {
          cam.position.copy(anim.endPos);
          controls.target.copy(anim.endTarget);
          anim.active = false;
        }
      }

      controls.update();
      renderer.render(scene, mode === 'elevation' ? orthoCam : perspCam);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObs.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onCanvasHover);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      isSpacePanningRef.current = false;
      setIsSpacePanning(false);
      saveCameraPose();
      controls.removeEventListener('end', saveCameraPose);
      tc.detach();
      scene.remove(tc.getHelper());
      tc.dispose();
      scene.remove(gizmoProxy);
      transformControlsRef.current = null;
      gizmoProxyRef.current = null;
      controls.dispose();
      if (buildRef.current) {
        scene.remove(buildRef.current.root);
        buildRef.current.dispose();
        buildRef.current = null;
      }
      renderer.dispose();
      if (dom.parentNode === container) {
        container.removeChild(dom);
      }
      rendererRef.current = null;
      sceneRef.current = null;
      perspCamRef.current = null;
      orthoCamRef.current = null;
      controlsRef.current = null;
      hasInitializedCameraRef.current = false;
    };
  }, [hasFloorplan]);

  // Rebuild 3D geometry whenever BIM document / proposal / mode / selection changes
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !hasFloorplan) return;

    if (buildRef.current) {
      scene.remove(buildRef.current.root);
      buildRef.current.dispose();
    }

    const nextBuild = buildBim3dScene(document, finalizedProposal, clashes, {
      mode: finalizedProposal ? 'proposal' : 'base',
      wardrobeHeightMm,
      clippingPlanes: [horizontalClipRef.current, elevationClipRef.current],
      preset,
      selectedEntity: selectedEntityRef.current,
      highlightedClashId,
    });

    (Object.keys(layerVisible) as LayerKey3D[]).forEach((k) => {
      nextBuild.layerGroups[k].visible = layerVisible[k];
    });

    scene.add(nextBuild.root);
    buildRef.current = nextBuild;
    applyPhase4dVisibility(nextBuild.root, activePhase4d, onlyCurrentPhase4d);

    if (!hasInitializedCameraRef.current) {
      hasInitializedCameraRef.current = true;
      const savedPose = useViewportStore.getState().camera3dPose;
      if (savedPose && perspCamRef.current && controlsRef.current) {
        perspCamRef.current.position.set(...savedPose.pos);
        controlsRef.current.target.set(...savedPose.target);
        controlsRef.current.update();
      } else {
        const { minX, maxX, minY, maxY, maxZ } = nextBuild.boundsMm;
        const cx = ((minX + maxX) / 2) * MM_TO_M;
        const cz = ((minY + maxY) / 2) * MM_TO_M;
        const span = Math.max(maxX - minX, maxY - minY, 6000) * MM_TO_M;
        if (perspCamRef.current && controlsRef.current) {
          perspCamRef.current.position.set(cx + span * 0.72, maxZ * MM_TO_M + span * 0.68, cz + span * 0.78);
          controlsRef.current.target.set(cx, (maxZ * MM_TO_M) * 0.35, cz);
          controlsRef.current.update();
        }
      }
    }
  }, [
    document,
    finalizedProposal,
    clashes,
    wardrobeHeightMm,
    highlightedClashId,
    hasFloorplan,
  ]);

  // P0-6 + P2-1: Fast selection highlight update & attach 3D TransformControls Gizmo without geometry rebuild
  useEffect(() => {
    const build = buildRef.current;
    build?.setSelectedEntity(selectedEntity);

    const tc = transformControlsRef.current;
    const proxy = gizmoProxyRef.current;
    if (!tc || !proxy) return;

    if (
      cameraMode === 'orbit' &&
      build &&
      finalizedProposal &&
      selectedEntity &&
      (selectedEntity.kind === 'furniture' || selectedEntity.kind === 'mep_point')
    ) {
      const box = new THREE.Box3();
      let matched = false;
      for (const obj of build.pickables) {
        if (obj.userData?.entity && isSameSelectedEntity(obj.userData.entity, selectedEntity)) {
          box.expandByObject(obj);
          matched = true;
        }
      }
      if (matched && !box.isEmpty()) {
        const center = new THREE.Vector3();
        box.getCenter(center);
        proxy.position.copy(center);
        proxy.rotation.set(0, 0, 0);
        const mode = selectedEntity.kind === 'mep_point' ? 'translate' : gizmoMode;
        tc.setMode(mode);
        if (mode === 'rotate') {
          tc.showX = false;
          tc.showY = true;
          tc.showZ = false;
        } else {
          tc.showX = true;
          tc.showY = selectedEntity.kind === 'mep_point';
          tc.showZ = true;
        }
        tc.attach(proxy);
        return;
      }
    }
    tc.detach();
  }, [selectedEntity, gizmoMode, cameraMode, finalizedProposal, document]);

  // Fast preset switch without rebuilding scene geometry
  useEffect(() => {
    buildRef.current?.applyPreset(preset);
  }, [preset]);

  // Fast layer visibility toggle
  useEffect(() => {
    const build = buildRef.current;
    if (!build) return;
    (Object.keys(layerVisible) as LayerKey3D[]).forEach((k) => {
      build.layerGroups[k].visible = layerVisible[k];
    });
  }, [layerVisible]);

  // Fast 4D phase visibility toggle (zero geometry rebuild, 60fps)
  useEffect(() => {
    const build = buildRef.current;
    if (!build) return;
    applyPhase4dVisibility(build.root, activePhase4d, onlyCurrentPhase4d);
  }, [activePhase4d, onlyCurrentPhase4d]);

  // Sync horizontal section clipping plane
  useEffect(() => {
    horizontalClipRef.current.constant = sectionEnabled ? sectionHeightMm * MM_TO_M : 20;
  }, [sectionEnabled, sectionHeightMm]);

  // Switch between Orbit / Walk / Elevation camera controllers
  const switchCameraMode = useCallback(
    (nextMode: CameraViewMode) => {
      const controls = controlsRef.current;
      const perspCam = perspCamRef.current;
      const orthoCam = orthoCamRef.current;
      const build = buildRef.current;
      if (!controls || !perspCam || !orthoCam || !build) return;

      if (nextMode === 'walk') {
        elevationClipRef.current.constant = 500;
        setActiveElevation(null);
        controls.enabled = false;
        const firstRoom = roomsList[0];
        const centerPt: Point2D = firstRoom
          ? polygonCentroid(firstRoom.polygon)
          : [
              (build.boundsMm.minX + build.boundsMm.maxX) / 2,
              (build.boundsMm.minY + build.boundsMm.maxY) / 2,
            ];
        perspCam.position.set(centerPt[0] * MM_TO_M, 1.65, centerPt[1] * MM_TO_M);
        walkStateRef.current.yaw = Math.PI * 0.25;
        walkStateRef.current.pitch = -0.04;
        setCameraMode('walk');
        onNotify?.('已进入 1.65m 第一人称漫游：WASD 移动，鼠标拖拽环顾');
      } else if (nextMode === 'orbit') {
        elevationClipRef.current.constant = 500;
        setActiveElevation(null);
        controls.object = perspCam;
        controls.enableRotate = true;
        controls.enabled = true;
        controls.maxPolarAngle = Math.PI * 0.495;
        setCameraMode('orbit');
      } else {
        setCameraMode('elevation');
      }
    },
    [roomsList, onNotify]
  );

  // Jump into a room's 4-way orthographic elevation view with front-wall clipping
  const enterRoomElevation = useCallback(
    (roomId: string, roomLabel: string, poly: Point2D[], facing: ElevationFacing) => {
      const controls = controlsRef.current;
      const orthoCam = orthoCamRef.current;
      const container = containerRef.current;
      if (!controls || !orthoCam || !container || poly.length < 3) return;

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

      const cxM = ((minX + maxX) / 2) * MM_TO_M;
      const czM = ((minY + maxY) / 2) * MM_TO_M;
      const spanXM = Math.max(2.4, (maxX - minX) * MM_TO_M);
      const spanZM = Math.max(2.4, (maxY - minY) * MM_TO_M);
      const midYM = (netHeightMm * MM_TO_M) / 2;

      const aspect = (container.clientWidth || 800) / (container.clientHeight || 600);
      const viewWidthM = facing === 'north' || facing === 'south' ? spanXM : spanZM;
      const halfH = Math.max(netHeightMm * MM_TO_M * 0.72, viewWidthM / (2 * aspect) + 0.45);
      orthoCam.top = halfH;
      orthoCam.bottom = -halfH;
      orthoCam.left = -halfH * aspect;
      orthoCam.right = halfH * aspect;
      orthoCam.zoom = 1;
      orthoCam.updateProjectionMatrix();

      const dist = 12;
      const eye = new THREE.Vector3(cxM, midYM, czM);
      const target = new THREE.Vector3(cxM, midYM, czM);

      // Set front-wall clipping plane so foreground walls outside the room are cleanly sliced away
      if (facing === 'north') {
        eye.z = czM + dist;
        elevationClipRef.current.set(new THREE.Vector3(0, 0, -1), maxY * MM_TO_M - 0.12);
      } else if (facing === 'south') {
        eye.z = czM - dist;
        elevationClipRef.current.set(new THREE.Vector3(0, 0, 1), -(minY * MM_TO_M + 0.12));
      } else if (facing === 'east') {
        eye.x = cxM - dist;
        elevationClipRef.current.set(new THREE.Vector3(1, 0, 0), -(minX * MM_TO_M + 0.12));
      } else {
        eye.x = cxM + dist;
        elevationClipRef.current.set(new THREE.Vector3(-1, 0, 0), maxX * MM_TO_M - 0.12);
      }

      controls.object = orthoCam;
      controls.enableRotate = false;
      controls.enabled = true;
      orthoCam.position.copy(eye);
      controls.target.copy(target);
      controls.update();

      setActiveElevation({ roomId, roomLabel, facing });
      setCameraMode('elevation');
      onNotify?.(`已切换至「${roomLabel} · ${FACING_LABELS[facing]}向正交立面」`);
    },
    [netHeightMm, onNotify]
  );

  // Teleport camera in walk mode or focus in orbit mode
  const focusRoom = useCallback(
    (roomId: string, poly: Point2D[]) => {
      const center = polygonCentroid(poly);
      const perspCam = perspCamRef.current;
      const controls = controlsRef.current;
      if (!perspCam || !controls) return;

      if (cameraMode === 'walk') {
        perspCam.position.set(center[0] * MM_TO_M, 1.65, center[1] * MM_TO_M);
        return;
      }
      elevationClipRef.current.constant = 500;
      setActiveElevation(null);
      controls.object = perspCam;
      controls.enableRotate = true;
      controls.enabled = true;
      setCameraMode('orbit');
      const cxM = center[0] * MM_TO_M;
      const czM = center[1] * MM_TO_M;
      camAnimRef.current = {
        active: true,
        endPos: new THREE.Vector3(cxM + 2.8, 3.2, czM + 3.2),
        endTarget: new THREE.Vector3(cxM, 1.1, czM),
      };
      void roomId;
    },
    [cameraMode]
  );

  const focusPoint3D = useCallback((pt: Point2D, zMm = 1200) => {
    const perspCam = perspCamRef.current;
    const controls = controlsRef.current;
    if (!perspCam || !controls) return;

    elevationClipRef.current.constant = 500;
    setActiveElevation(null);
    controls.object = perspCam;
    controls.enableRotate = true;
    controls.enabled = true;
    setCameraMode('orbit');

    const target = new THREE.Vector3(pt[0] * MM_TO_M, zMm * MM_TO_M, pt[1] * MM_TO_M);
    camAnimRef.current = {
      active: true,
      endPos: new THREE.Vector3(target.x + 2.5, Math.max(1.9, target.y + 1.5), target.z + 2.7),
      endTarget: target,
    };
  }, []);

  const handleLockCameraToRender = useCallback(() => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const perspCam = perspCamRef.current;
    const controls = controlsRef.current;
    const build = buildRef.current;
    if (!renderer || !scene || !perspCam || !controls || !build) {
      onNotify?.('3D 视口尚未就绪，请稍后重试');
      return;
    }

    const activeCam = cameraModeRef.current === 'elevation' ? orthoCamRef.current || perspCam : perspCam;
    const camPos = activeCam.position.clone();
    let camTarget = controls.target.clone();
    if (cameraModeRef.current === 'walk') {
      const ws = walkStateRef.current;
      camTarget = new THREE.Vector3(
        camPos.x - Math.sin(ws.yaw) * Math.cos(ws.pitch) * 3.0,
        camPos.y + Math.sin(ws.pitch) * 3.0,
        camPos.z - Math.cos(ws.yaw) * Math.cos(ws.pitch) * 3.0
      );
    }

    // Temporarily render a clean clay white-model frame (without red clash boxes or MEP icons)
    const prevClashesVisible = build.layerGroups.clashes.visible;
    const prevMepVisible = build.layerGroups.mep.visible;
    const prevCeilingVisible = build.layerGroups.ceiling.visible;
    const prevPreset = preset;

    let clayDataUrl = '';
    try {
      build.layerGroups.clashes.visible = false;
      build.layerGroups.mep.visible = false;
      // In 1.65m eye-level walk mode, ensure ceiling/soffits are visible so interior renders aren't roofless
      if (cameraModeRef.current === 'walk') {
        build.layerGroups.ceiling.visible = true;
      }
      if (prevPreset !== 'clay') {
        build.applyPreset('clay');
      }
      renderer.render(scene, activeCam);

      // Normalize to crisp 16:9 HD (1280x720) PNG with Architectural Studio backdrop
      const srcCanvas = renderer.domElement;
      const outW = 1280;
      const outH = 720;
      const off = window.document.createElement('canvas');
      off.width = outW;
      off.height = outH;
      const ctx2d = off.getContext('2d');
      if (ctx2d && srcCanvas.width > 0 && srcCanvas.height > 0) {
        ctx2d.fillStyle = '#EAE6DF';
        ctx2d.fillRect(0, 0, outW, outH);
        const srcAspect = srcCanvas.width / srcCanvas.height;
        const dstAspect = outW / outH;
        let sx = 0;
        let sy = 0;
        let sw = srcCanvas.width;
        let sh = srcCanvas.height;
        if (srcAspect > dstAspect) {
          sw = srcCanvas.height * dstAspect;
          sx = (srcCanvas.width - sw) / 2;
        } else {
          sh = srcCanvas.width / dstAspect;
          sy = (srcCanvas.height - sh) / 2;
        }
        ctx2d.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
        clayDataUrl = off.toDataURL('image/png');
      } else {
        clayDataUrl = srcCanvas.toDataURL('image/png');
      }
    } finally {
      build.layerGroups.clashes.visible = prevClashesVisible;
      build.layerGroups.mep.visible = prevMepVisible;
      build.layerGroups.ceiling.visible = prevCeilingVisible;
      if (prevPreset !== 'clay') {
        build.applyPreset(prevPreset);
      }
      renderer.render(scene, activeCam);
    }

    const targetPt2d: Point2D = [Math.round(camTarget.x * 1000), Math.round(camTarget.z * 1000)];
    const camPt2d: Point2D = [Math.round(camPos.x * 1000), Math.round(camPos.z * 1000)];
    const matchedRoom =
      roomsList.find((r) => pointInPolygon2D(targetPt2d, r.polygon)) ||
      roomsList.find((r) => pointInPolygon2D(camPt2d, r.polygon)) ||
      roomsList[0];
    const roomLabel = activeElevation?.roomLabel || matchedRoom?.label || '全屋视角';
    customCamSeqRef.current = Math.max(
      customCamSeqRef.current + 1,
      useRenderStore.getState().customCameraQueue.length + 1
    );
    const camSeq = customCamSeqRef.current;
    const modeTag =
      cameraModeRef.current === 'walk'
        ? '漫游视角'
        : cameraModeRef.current === 'elevation'
          ? '正交立面'
          : '自由机位';

    const job: CustomRenderCameraJob = {
      id: `custom_cam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      proposalId: finalizedProposal?.proposal_id,
      label: `${roomLabel} · ${modeTag} #${camSeq}`,
      roomLabel,
      clayDataUrl,
      cameraPositionMm: [
        Math.round(camPos.x * 1000),
        Math.round(camPos.z * 1000),
        Math.round(camPos.y * 1000),
      ],
      cameraTargetMm: [
        Math.round(camTarget.x * 1000),
        Math.round(camTarget.z * 1000),
        Math.round(camTarget.y * 1000),
      ],
      fovDeg: Math.round(perspCam.fov),
      createdAt: Date.now(),
    };

    useRenderStore.getState().enqueueCustomCamera(job);
    onNotify?.(`已锁定 3D 机位「${job.label}」，正在进入效果图工作台...`);
    onGoToRenderStage?.();
  }, [preset, roomsList, activeElevation, finalizedProposal?.proposal_id, onNotify, onGoToRenderStage]);

  const focusClash = useCallback((clash: SpatialClash3D) => {
    setHighlightedClashId(clash.id);
    if (clash.entity) setSelectedEntity(clash.entity);
    setLayerVisible((prev) => ({ ...prev, clashes: true }));
    const perspCam = perspCamRef.current;
    const controls = controlsRef.current;
    if (!perspCam || !controls) return;

    elevationClipRef.current.constant = 500;
    setActiveElevation(null);
    controls.object = perspCam;
    controls.enableRotate = true;
    controls.enabled = true;
    setCameraMode('orbit');

    const [fx, fy, fz] = clash.focusPointMm;
    const target = new THREE.Vector3(fx * MM_TO_M, fz * MM_TO_M, fy * MM_TO_M);
    camAnimRef.current = {
      active: true,
      endPos: new THREE.Vector3(target.x + 2.4, Math.max(1.8, target.y + 1.4), target.z + 2.6),
      endTarget: target,
    };
  }, []);

  // Register exporters for App.tsx header split-button
  const sanitizeExportSegment = (raw: string) =>
    raw.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '');
  const sourceSegment = finalizedProposal
    ? sanitizeExportSegment(finalizedProposal.proposal_name || finalizedProposal.proposal_id) ||
      finalizedProposal.proposal_id
    : '定案方案';
  const projectBaseName = `${sanitizeExportSegment(document.meta.project_name || 'floorplan') || 'floorplan'}_${sourceSegment}`;

  const exportActions = useMemo<Model3dExportActions>(
    () => ({
      exportGlb: async () => {
        const build = buildRef.current;
        if (!build) return;
        await exportBim3dToGlb(build.exportGroup, projectBaseName);
        onNotify?.(`已导出 1:1 BIM 模型 (${projectBaseName}.glb)`);
      },
      exportObj: () => {
        const build = buildRef.current;
        if (!build) return;
        exportBim3dToObj(build.exportGroup, projectBaseName);
        onNotify?.(`已导出分层 OBJ 模型 (${projectBaseName}.obj)`);
      },
      exportSketchUpDae: () => {
        const build = buildRef.current;
        if (!build) return;
        exportBim3dToSketchUpDae(build.exportGroup, projectBaseName);
        onNotify?.(`已导出 SketchUp 毫米级模型 (${projectBaseName}_SketchUp.dae)`);
      },
      exportSketchUpRuby: () => {
        downloadSketchUpHelperRuby(projectBaseName);
        onNotify?.(`已下载 SketchUp 自动建图层(Tag)与审图场景脚本 (${projectBaseName}_SketchUp_Tags.rb)`);
      },
      capturePng: () => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const activeCam =
          cameraModeRef.current === 'elevation' ? orthoCamRef.current : perspCamRef.current;
        if (!renderer || !scene || !activeCam) return;
        renderer.render(scene, activeCam);
        captureViewportPng(renderer.domElement, projectBaseName);
        onNotify?.('已保存当前视角 3D 白模 PNG（可直接用于 AI 渲染控图）');
      },
    }),
    [projectBaseName, document.meta.project_name, onNotify]
  );

  useEffect(() => {
    if (!hasFloorplan || !finalizedProposal) {
      onRegisterExporters?.(null);
      return;
    }
    onRegisterExporters?.(exportActions);
    return () => onRegisterExporters?.(null);
  }, [hasFloorplan, finalizedProposal, exportActions, onRegisterExporters]);

  // Resolve selected entity data for vertical parameter micro-tuning
  const selectedOpening = useMemo(() => {
    if (!selectedEntity) return null;
    if (selectedEntity.kind === 'opening') {
      const op = document.base_structure.openings.find((o) => o.id === selectedEntity.id);
      return op ? { op, isNew: false as const, index: -1 } : null;
    }
    if (selectedEntity.kind === 'new_opening' && finalizedProposal) {
      const op = finalizedProposal.new_openings[selectedEntity.index];
      return op ? { op, isNew: true as const, index: selectedEntity.index } : null;
    }
    return null;
  }, [selectedEntity, document.base_structure.openings, finalizedProposal]);

  const selectedBeam = useMemo(() => {
    if (selectedEntity?.kind !== 'beam') return null;
    return document.base_structure.beams.find((b) => b.id === selectedEntity.id) || null;
  }, [selectedEntity, document.base_structure.beams]);

  const selectedMepPoint = useMemo(() => {
    if (selectedEntity?.kind !== 'mep_point' || !finalizedProposal?.mep_points) return null;
    const mp = finalizedProposal.mep_points[selectedEntity.index];
    return mp ? { mp, index: selectedEntity.index } : null;
  }, [selectedEntity, finalizedProposal]);

  const selectedFurniture = useMemo(() => {
    if (selectedEntity?.kind !== 'furniture' || !finalizedProposal) return null;
    return finalizedProposal.furniture_blocks[selectedEntity.index] || null;
  }, [selectedEntity, finalizedProposal]);

  if (!hasFloorplan || !finalizedProposal) {
    return (
      <main className="flex-1 min-w-0 h-full overflow-y-auto bg-[#EEF1F5] flex items-center justify-center p-8">
        <div className="max-w-sm w-full bg-white border border-slate-200/80 rounded-lg p-6 text-center space-y-4 shadow-xs">
          <div className="w-10 h-10 mx-auto rounded-md bg-slate-100 text-slate-700 flex items-center justify-center">
            <Box className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900">
              {!hasFloorplan ? '暂无 3D 白模数据' : '尚未生成空间方案'}
            </h2>
            <p className="text-xs text-slate-500">
              {!hasFloorplan
                ? '请先在「1. 户型底图」导入或绘制户型结构，并在「2. AI 方案」中生成方案'
                : '请先在「2. AI 方案」中生成方案，3D 白模将同步展示当前方案'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={!hasFloorplan ? onGoToBaseStage : onGoToDesignStage}
              className="h-8 px-3 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              {!hasFloorplan ? '前往 1. 户型底图' : '前往 2. AI 方案'}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <div
      className="relative flex-1 flex min-w-0 h-full overflow-hidden select-none"
      style={{
        background: 'var(--studio-3d-bg)',
      }}
    >
      {/* Left Collapsible Drafting Drawer */}
      <aside
        className={`shrink-0 h-full bg-white/92 backdrop-blur-md border-r border-slate-300/60 flex flex-col transition-all duration-200 z-20 ${
          leftOpen ? 'w-64' : 'w-0 overflow-hidden border-r-0'
        }`}
      >
        <div className="h-10 px-3 border-b border-slate-200/80 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
            <Layers className="w-3.5 h-3.5 text-blue-600" />
            <span>白模图层与立面</span>
          </div>
          <button
            type="button"
            onClick={() => setLeftOpen(false)}
            className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            title="收起左侧面板"
          >
            <PanelLeftClose className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
          {/* Finalized Proposal (read-only) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-slate-500">定案模型</span>
              <button
                type="button"
                onClick={onGoToDesignStage}
                className="text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
              >
                平面图
              </button>
            </div>
            <div className="h-8 px-2.5 rounded-md border border-emerald-600/40 bg-emerald-50/40 text-[11px] font-medium flex items-center justify-between gap-1.5">
              <span className="text-slate-900 truncate">{finalizedProposal.proposal_name}</span>
              <span className="px-1 py-px text-[9px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-600/50 rounded-xs shrink-0">
                定案
              </span>
            </div>
          </div>

          {/* Material Preset */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-slate-500">白模材质预设</div>
            <div className="grid grid-cols-3 p-0.5 rounded-md bg-slate-100 border border-slate-200/80">
              {(
                [
                  { id: 'clay', label: '素白模' },
                  { id: 'semantic', label: 'BIM 色' },
                  { id: 'xray', label: '透视防撞' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setPreset(item.id)}
                  className={`h-7 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                    preset === item.id
                      ? 'bg-white text-blue-600 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Layer Visibility */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-slate-500">BIM 构件图层</div>
            <div className="space-y-1">
              {LAYER_META.map((layer) => {
                const on = layerVisible[layer.key];
                return (
                  <button
                    key={layer.key}
                    type="button"
                    onClick={() =>
                      setLayerVisible((prev) => ({ ...prev, [layer.key]: !prev[layer.key] }))
                    }
                    className={`w-full h-7 px-2 rounded-md border flex items-center justify-between text-[11px] transition-colors cursor-pointer ${
                      on
                        ? 'bg-white border-slate-200 text-slate-800'
                        : 'bg-slate-50/70 border-transparent text-slate-400'
                    }`}
                  >
                    <span>{layer.label}</span>
                    {on ? (
                      <Eye className="w-3.5 h-3.5 text-blue-600" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5 text-slate-400" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Room 4-Way Elevation Navigator */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
              <span>房间与 4 向正交立面</span>
              <span className="font-mono text-[10px] text-slate-400">{roomsList.length} 空间</span>
            </div>
            <div className="space-y-1.5">
              {roomsList.map((room) => {
                const isRoomElev = activeElevation?.roomId === room.id;
                return (
                  <div
                    key={room.id}
                    className={`p-2 rounded-md border transition-colors ${
                      isRoomElev
                        ? 'bg-blue-50/70 border-blue-200'
                        : 'bg-white border-slate-200/80'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <button
                        type="button"
                        onClick={() => focusRoom(room.id, room.polygon)}
                        className="text-[11px] font-medium text-slate-800 hover:text-blue-600 truncate cursor-pointer"
                        title="点击聚焦该房间"
                      >
                        {room.label}
                      </button>
                      <span className="text-[10px] text-slate-400 font-mono">立面</span>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {(['north', 'south', 'east', 'west'] as ElevationFacing[]).map((dir) => {
                        const activeDir = isRoomElev && activeElevation?.facing === dir;
                        return (
                          <button
                            key={dir}
                            type="button"
                            onClick={() => enterRoomElevation(room.id, room.label, room.polygon, dir)}
                            className={`h-6 rounded text-[10px] font-medium border transition-colors cursor-pointer ${
                              activeDir
                                ? 'bg-blue-600 border-blue-600 text-white'
                                : 'bg-slate-50 border-slate-200/80 text-slate-600 hover:bg-blue-50 hover:text-blue-700'
                            }`}
                          >
                            {FACING_LABELS[dir]}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </aside>

      {/* Main WebGL Viewport */}
      <div className="relative flex-1 min-w-0 h-full overflow-hidden">
        <div ref={containerRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

        {/* 4D Construction Phase Timeline Bar (7-stage visibility-only playback) */}
        <Timeline4dBar
          activePhase={activePhase4d}
          onlyCurrentPhase={onlyCurrentPhase4d}
          issues={unifiedAudit.issues}
          onChangePhase={setActivePhase4d}
          onToggleOnlyCurrent={setOnlyCurrentPhase4d}
        />

        {/* Collapsed Drawer Restore Buttons */}
        {!leftOpen && (
          <button
            type="button"
            onClick={() => setLeftOpen(true)}
            className="absolute top-3 left-3 z-20 h-8 px-2.5 rounded-md bg-white/92 backdrop-blur border border-slate-300/70 shadow-xs text-xs font-medium text-slate-700 hover:text-slate-900 flex items-center gap-1.5 cursor-pointer"
          >
            <PanelLeftOpen className="w-3.5 h-3.5 text-blue-600" />
            图层与立面
          </button>
        )}
        {!rightOpen && (
          <button
            type="button"
            onClick={() => setRightOpen(true)}
            className="absolute top-3 right-14 z-20 h-8 px-2.5 rounded-md bg-white/92 backdrop-blur border border-slate-300/70 shadow-xs text-xs font-medium text-slate-700 hover:text-slate-900 flex items-center gap-1.5 cursor-pointer"
          >
            <PanelRightOpen className="w-3.5 h-3.5 text-blue-600" />
            防踩坑 ({failCount + warnCount})
          </button>
        )}

        {/* Top-Left HUD Badge */}
        <div className="hidden xl:flex absolute top-3 left-3 pointer-events-none z-10 items-center gap-2" style={{ marginLeft: leftOpen ? 0 : 108 }}>
          <div className="px-2.5 py-1 rounded-md bg-white/90 backdrop-blur border border-slate-300/60 shadow-2xs flex items-center gap-2 text-[11px] text-slate-700">
            <span className="font-mono font-semibold text-slate-900">1:1 BIM</span>
            <span className="h-3 w-px bg-slate-200" />
            <span className="font-mono tabular-nums">层高 {slabHeightMm}mm</span>
            <span className="h-3 w-px bg-slate-200" />
            <span className="font-mono tabular-nums">净高 {netHeightMm}mm</span>
            {activeElevation && (
              <>
                <span className="h-3 w-px bg-slate-200" />
                <span className="text-blue-600 font-medium">
                  {activeElevation.roomLabel} · {FACING_LABELS[activeElevation.facing]}向正交立面
                </span>
              </>
            )}
          </div>
        </div>

        {/* Left Orthographic Elevation Scale Bar (shown in elevation mode) */}
        {cameraMode === 'elevation' && (
          <div className="absolute left-3 top-14 bottom-16 w-14 pointer-events-none z-10 flex flex-col justify-between py-2 px-1.5 rounded-md bg-white/85 backdrop-blur border border-slate-300/60 font-mono text-[10px] text-slate-600 tabular-nums">
            <div className="flex items-center justify-between border-b border-slate-300 pb-0.5">
              <span>+{netHeightMm}</span>
              <span className="text-[9px] text-slate-400">顶</span>
            </div>
            <div className="flex items-center justify-between text-purple-700">
              <span>+{lowestBeamBottomMm}</span>
              <span className="text-[9px]">梁</span>
            </div>
            <div className="flex items-center justify-between">
              <span>+2100</span>
              <span className="text-[9px] text-slate-400">门</span>
            </div>
            <div className="flex items-center justify-between">
              <span>+1130</span>
              <span className="text-[9px] text-slate-400">龙头</span>
            </div>
            <div className="flex items-center justify-between border-t border-slate-400 pt-0.5 font-semibold text-slate-900">
              <span>±0.000</span>
              <span className="text-[9px] text-slate-400">地</span>
            </div>
          </div>
        )}

        {/* Differentiation Anchor: Elevation Section Rail (right edge of 3D viewport) */}
        <div className="absolute right-3 top-14 bottom-16 w-11 z-10 flex flex-col items-center py-2 px-1 rounded-lg bg-white/90 backdrop-blur-md border border-slate-300/70 shadow-xs">
          <button
            type="button"
            onClick={() => {
              const next = !sectionEnabled;
              setSectionEnabled(next);
              if (next && sectionHeightMm > netHeightMm) {
                setSectionHeightMm(Math.round(netHeightMm * 0.65));
              }
            }}
            title={sectionEnabled ? '关闭水平高程剖切' : '开启水平高程剖切尺'}
            className={`w-8 h-7 rounded flex items-center justify-center transition-colors cursor-pointer mb-1.5 ${
              sectionEnabled
                ? 'bg-blue-600 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Scissors className="w-3.5 h-3.5" />
          </button>

          <div className="font-mono text-[9px] font-semibold text-slate-700 tabular-nums mb-1">
            {sectionEnabled ? `${sectionHeightMm}` : '全高'}
          </div>

          <div className="relative flex-1 w-full flex items-center justify-center my-1">
            {/* Reference elevation ticks */}
            <div className="absolute inset-y-1 left-1 w-2 flex flex-col justify-between pointer-events-none">
              {[0, 0.25, 0.5, 0.75, 1].map((t) => (
                <span key={t} className="block w-full h-px bg-slate-300" />
              ))}
            </div>
            <input
              type="range"
              min={300}
              max={slabHeightMm}
              step={50}
              value={Math.min(slabHeightMm, sectionHeightMm)}
              onChange={(e) => {
                setSectionEnabled(true);
                setSectionHeightMm(Number(e.target.value));
              }}
              aria-label="高程水平剖切标高"
              className="h-full accent-blue-600 cursor-ns-resize"
              style={{
                writingMode: 'vertical-lr',
                direction: 'rtl',
                width: '18px',
              }}
            />
          </div>

          <div className="font-mono text-[9px] text-slate-400 tabular-nums mt-0.5">mm</div>
        </div>

        {/* Bottom Floating Control Pill */}
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-white/92 backdrop-blur-md border border-slate-300/70 shadow-md">
          <div className="flex items-center p-0.5 rounded-md bg-slate-100 border border-slate-200/80 text-[11px]">
            <button
              type="button"
              onClick={() => switchCameraMode('orbit')}
              className={`h-7 px-2.5 rounded flex items-center gap-1 font-medium transition-colors cursor-pointer ${
                cameraMode === 'orbit'
                  ? 'bg-white text-blue-600 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Orbit className="w-3.5 h-3.5" />
              鸟瞰
            </button>
            <button
              type="button"
              onClick={() => switchCameraMode('walk')}
              className={`h-7 px-2.5 rounded flex items-center gap-1 font-medium transition-colors cursor-pointer ${
                cameraMode === 'walk'
                  ? 'bg-white text-blue-600 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Footprints className="w-3.5 h-3.5" />
              1.65m 漫游
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeElevation) {
                  switchCameraMode('elevation');
                } else if (roomsList[0]) {
                  enterRoomElevation(roomsList[0].id, roomsList[0].label, roomsList[0].polygon, 'north');
                }
              }}
              className={`h-7 px-2.5 rounded flex items-center gap-1 font-medium transition-colors cursor-pointer ${
                cameraMode === 'elevation'
                  ? 'bg-white text-blue-600 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Compass className="w-3.5 h-3.5" />
              正交立面
            </button>
          </div>

          <span className="h-4 w-px bg-slate-200" />

          <button
            type="button"
            onClick={() =>
              setLayerVisible((prev) => ({ ...prev, ceiling: !prev.ceiling }))
            }
            className={`h-7 px-2.5 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
              layerVisible.ceiling
                ? 'bg-amber-50 border-amber-300 text-amber-800'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {layerVisible.ceiling ? '隐藏吊顶' : '显示吊顶'}
          </button>

          <button
            type="button"
            onClick={resetOrbitCamera}
            title="重置默认鸟瞰镜头"
            className="h-7 px-2 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            复位
          </button>

          <button
            type="button"
            onClick={exportActions.capturePng}
            title="保存当前视角白模 PNG（用于外部 AI 渲染控图）"
            className="h-7 px-2 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
            存 PNG
          </button>

          <button
            type="button"
            onClick={handleLockCameraToRender}
            title="锁定当前 3D 自由相机位姿与高清白模，直连渲染不跑偏效果图"
            className="h-7 px-3 rounded-md text-white text-[11px] font-semibold flex items-center gap-1.5 shadow-xs transition-all cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: 'var(--card-blue, #1E4D5C)',
            }}
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            锁定当前机位 → 生成不跑偏效果图
          </button>
        </div>

        {/* Orbit / Walk mode hint pill */}
        {cameraMode === 'walk' && (
          <div className="absolute bottom-14 left-1/2 -translate-x-1/2 z-10 px-3 py-1 rounded-full bg-slate-900/80 text-white text-[11px] pointer-events-none">
            WASD / 方向键行走 · 鼠标拖拽环顾 · 左侧点击房间名可瞬移
          </div>
        )}
        {cameraMode === 'orbit' && (!activePhase4d || isSpacePanning) && (
          <div
            className={`absolute bottom-14 left-1/2 -translate-x-1/2 z-10 px-2.5 py-1 rounded-full border text-[11px] backdrop-blur-sm pointer-events-none select-none transition-colors whitespace-nowrap ${
              isSpacePanning
                ? 'bg-blue-600/90 border-blue-500 text-white shadow-xs'
                : 'bg-white/82 border-slate-300/60 text-slate-600'
            }`}
          >
            {isSpacePanning
              ? '平移模式：按住左键拖动平移模型'
              : '左键旋转 · 空格+左键 / 右键 / 中键平移 · 滚轮缩放 · F 聚焦'}
          </div>
        )}
      </div>

      {/* Right Collapsible Inspector Drawer: Clashes + Vertical Params */}
      <aside
        className={`shrink-0 h-full bg-white/92 backdrop-blur-md border-l border-slate-300/60 flex flex-col transition-all duration-200 z-20 ${
          rightOpen ? 'w-76' : 'w-0 overflow-hidden border-l-0'
        }`}
      >
        <div className="h-10 px-3 border-b border-slate-200/80 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setRightTab('clashes')}
              className={`h-7 px-2 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                rightTab === 'clashes'
                  ? 'bg-slate-100 text-slate-900 font-semibold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <AlertTriangle
                className={`w-3.5 h-3.5 ${
                  failCount > 0 ? 'text-red-600' : warnCount > 0 ? 'text-amber-600' : 'text-emerald-600'
                }`}
              />
              防踩坑检测
              <span
                className={`px-1.5 py-0.2 rounded-full font-mono text-[10px] ${
                  failCount > 0
                    ? 'bg-red-100 text-red-700'
                    : warnCount > 0
                      ? 'bg-amber-100 text-amber-700'
                      : 'bg-emerald-100 text-emerald-700'
                }`}
              >
                {failCount + warnCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setRightTab('params')}
              className={`h-7 px-2 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                rightTab === 'params'
                  ? 'bg-slate-100 text-slate-900 font-semibold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <Sliders className="w-3.5 h-3.5 text-blue-600" />
              竖向微调
            </button>
          </div>

          <button
            type="button"
            onClick={() => setRightOpen(false)}
            className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            title="收起右侧面板"
          >
            <PanelRightClose className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
          {rightTab === 'clashes' ? (
            <div className="space-y-3">
              {/* Tri-Color Filter Strip */}
              <div className="grid grid-cols-4 gap-1 p-0.5 rounded-md bg-slate-100 border border-slate-200/80 text-[10px]">
                <button
                  type="button"
                  onClick={() => setClashFilter('all')}
                  className={`h-6 rounded font-medium cursor-pointer transition-colors ${
                    clashFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  全部 {failCount + warnCount + blueCount}
                </button>
                <button
                  type="button"
                  onClick={() => setClashFilter('red')}
                  className={`h-6 rounded font-medium cursor-pointer transition-colors ${
                    clashFilter === 'red'
                      ? 'bg-[#FCF0ED] text-[#C84B31] font-semibold shadow-2xs'
                      : 'text-[#C84B31]/80 hover:text-[#C84B31]'
                  }`}
                >
                  红 {failCount}
                </button>
                <button
                  type="button"
                  onClick={() => setClashFilter('yellow')}
                  className={`h-6 rounded font-medium cursor-pointer transition-colors ${
                    clashFilter === 'yellow'
                      ? 'bg-[#FDF6EB] text-[#C57B27] font-semibold shadow-2xs'
                      : 'text-[#C57B27]/80 hover:text-[#C57B27]'
                  }`}
                >
                  黄 {warnCount}
                </button>
                <button
                  type="button"
                  onClick={() => setClashFilter('blue')}
                  className={`h-6 rounded font-medium cursor-pointer transition-colors ${
                    clashFilter === 'blue'
                      ? 'bg-[#EDF3F5] text-[#1E4D5C] font-semibold shadow-2xs'
                      : 'text-[#1E4D5C]/80 hover:text-[#1E4D5C]'
                  }`}
                >
                  蓝 {blueCount}
                </button>
              </div>

              <div className="px-2 py-1.5 rounded border border-slate-200/80 bg-slate-50/70 text-[10px] text-slate-500 leading-relaxed">
                3D 视口仅高亮<span className="font-semibold text-[#C84B31]">红牌</span>与
                <span className="font-semibold text-[#C57B27]">黄牌</span>三维碰撞盒；
                <span className="font-semibold text-[#1E4D5C]">蓝牌</span>仅作清单展示与点击聚焦，保持白模清爽。
              </div>

              {/* Red & Yellow 3D Bounded Clashes */}
              {(clashFilter === 'all' || clashFilter === 'red' || clashFilter === 'yellow') && (
                <>
                  {(() => {
                    const visibleClashes =
                      clashFilter === 'red'
                        ? redClashes
                        : clashFilter === 'yellow'
                          ? yellowClashes
                          : clashes;
                    if (visibleClashes.length === 0) {
                      return (
                        <div className="p-4 rounded-lg border border-emerald-200 bg-emerald-50/70 text-emerald-800 space-y-1.5 text-center">
                          <CheckCircle2 className="w-6 h-6 mx-auto text-emerald-600" />
                          <div className="font-semibold">
                            {clashFilter === 'red'
                              ? '红牌确定性硬冲突已清零'
                              : clashFilter === 'yellow'
                                ? '暂无黄牌默认值预警'
                                : '3D 立体净空校验全部通过'}
                          </div>
                          <p className="text-[11px] text-emerald-700 leading-relaxed">
                            未发现梁底撞头、通顶柜撞梁/挡窗、卫浴龙头打架或洞口撞吊顶冲突。
                          </p>
                        </div>
                      );
                    }
                    return (
                      <div className="space-y-2">
                        {visibleClashes.map((clash) => {
                          const active = highlightedClashId === clash.id;
                          const isRed = clash.triColorSeverity
                            ? clash.triColorSeverity === 'red'
                            : clash.severity === 'fail';
                          return (
                            <button
                              key={clash.id}
                              type="button"
                              onClick={() => focusClash(clash)}
                              className={`w-full text-left p-2.5 rounded-lg border transition-all cursor-pointer space-y-1.5 ${
                                active
                                  ? isRed
                                    ? 'bg-[#FCF0ED] border-[#C84B31] ring-1 ring-[#C84B31]/30'
                                    : 'bg-[#FDF6EB] border-[#C57B27] ring-1 ring-[#C57B27]/30'
                                  : 'bg-white border-slate-200/90 hover:border-slate-300'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="font-semibold text-slate-900 leading-snug">
                                  {clash.title}
                                </span>
                                <span
                                  className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold ${
                                    isRed
                                      ? 'bg-[#FCF0ED] text-[#C84B31] border border-[#C84B31]/30'
                                      : 'bg-[#FDF6EB] text-[#C57B27] border border-[#C57B27]/30'
                                  }`}
                                >
                                  {isRed ? '红牌' : '黄牌'}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-600 leading-relaxed">{clash.detail}</p>
                              <div className="flex items-center justify-between pt-1 border-t border-slate-100 font-mono text-[10px] text-slate-500">
                                <span>实测 {clash.measuredMm}mm</span>
                                <span>基准 {clash.requiredMm}mm</span>
                              </div>
                              <div className="text-[11px] text-[#1E4D5C] bg-[#EDF3F5]/80 rounded px-2 py-1 leading-relaxed">
                                建议：{clash.suggestion}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })()}
                </>
              )}

              {/* Blue Site-Checklist Items (List-only with 3D camera focus, zero 3D boxes) */}
              {(clashFilter === 'all' || clashFilter === 'blue') && blueIssues.length > 0 && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-[#1E4D5C]">
                    <span className="inline-flex items-center gap-1">
                      <ClipboardCheck className="w-3.5 h-3.5" />
                      蓝牌现场核对项（仅清单定位）
                    </span>
                    <span className="font-mono text-[10px]">{blueIssues.length} 项</span>
                  </div>
                  {blueIssues.map((issue) => (
                    <button
                      key={issue.id}
                      type="button"
                      onClick={() => {
                        if (issue.focusPoint) {
                          focusPoint3D(issue.focusPoint, 1100);
                        } else if (roomsList[0]) {
                          focusRoom(roomsList[0].id, roomsList[0].polygon);
                        }
                      }}
                      className="w-full text-left p-2.5 rounded-lg border border-[#1E4D5C]/20 bg-[#EDF3F5]/55 hover:bg-[#EDF3F5] transition-colors cursor-pointer space-y-1"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-semibold text-slate-900 leading-snug">
                          {issue.title}
                        </span>
                        <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-white text-[#1E4D5C] border border-[#1E4D5C]/25">
                          {issue.ruleCode}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 leading-relaxed">{issue.detail}</p>
                    </button>
                  ))}
                </div>
              )}
              {clashFilter === 'blue' && blueIssues.length === 0 && (
                <div className="p-4 rounded-lg border border-emerald-200 bg-emerald-50/70 text-emerald-800 space-y-1.5 text-center">
                  <CheckCircle2 className="w-6 h-6 mx-auto text-emerald-600" />
                  <div className="font-semibold">当前暂无待核对的现场蓝牌项</div>
                  <p className="text-[11px] text-emerald-700 leading-relaxed">
                    所有隐蔽工程定位与标高均已核实完成。
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Global Vertical Elevation Controls */}
              <div className="p-2.5 rounded-lg border border-slate-200/80 bg-slate-50/70 space-y-2.5">
                <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                  <Ruler className="w-3.5 h-3.5 text-blue-600" />
                  <span>全局层高与地坪</span>
                </div>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-slate-600">
                    <span>结构层高 (板底)</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {slabHeightMm} mm
                    </span>
                  </div>
                  <input
                    type="range"
                    min={2400}
                    max={3600}
                    step={20}
                    value={slabHeightMm}
                    onChange={(e) =>
                      onUpdateMeta({
                        slab_height_mm: Number(e.target.value),
                        slab_height_source: 'verified',
                      })
                    }
                    className="w-full accent-blue-600"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-slate-600">
                    <span>地面找平/地暖厚度</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {floorBuildupMm} mm
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={150}
                    step={10}
                    value={floorBuildupMm}
                    onChange={(e) =>
                      onUpdateMeta({
                        floor_buildup_mm: Number(e.target.value),
                        floor_buildup_source: 'verified',
                      })
                    }
                    className="w-full accent-blue-600"
                  />
                </label>

                <div className="pt-1.5 border-t border-slate-200/70 flex justify-between text-[11px]">
                  <span className="text-slate-500">毛坯室内净高</span>
                  <span className="font-mono font-semibold text-blue-700">{netHeightMm} mm</span>
                </div>
              </div>

              {/* Selected 3D Component Editor */}
              {selectedOpening ? (
                <div className="p-2.5 rounded-lg border border-blue-200 bg-blue-50/40 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">
                      洞口 {selectedOpening.op.id}
                    </span>
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                      {selectedOpening.op.type}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[11px] text-slate-600">窗离地 LD (mm)</span>
                      <input
                        type="number"
                        min={0}
                        max={2200}
                        step={50}
                        value={selectedOpening.op.sill_height_ld}
                        onChange={(e) => {
                          const next = {
                            ...selectedOpening.op,
                            sill_height_ld: Math.max(0, Number(e.target.value) || 0),
                            source: 'verified' as const,
                          };
                          if (selectedOpening.isNew) {
                            onUpdateNewOpening(selectedOpening.index, next);
                          } else {
                            onUpdateOpening(next);
                          }
                        }}
                        className="w-full h-7 px-2 rounded border border-slate-300 bg-white font-mono text-xs"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-slate-600">洞口高度 CH/MH</span>
                      <input
                        type="number"
                        min={400}
                        max={2800}
                        step={50}
                        value={selectedOpening.op.height}
                        onChange={(e) => {
                          const next = {
                            ...selectedOpening.op,
                            height: Math.max(400, Number(e.target.value) || 400),
                            source: 'verified' as const,
                          };
                          if (selectedOpening.isNew) {
                            onUpdateNewOpening(selectedOpening.index, next);
                          } else {
                            onUpdateOpening(next);
                          }
                        }}
                        className="w-full h-7 px-2 rounded border border-slate-300 bg-white font-mono text-xs"
                      />
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-600">洞口宽度 CK/MK (mm)</span>
                    <input
                      type="number"
                      min={300}
                      max={4500}
                      step={50}
                      value={selectedOpening.op.width}
                      onChange={(e) => {
                        const next = {
                          ...selectedOpening.op,
                          width: Math.max(300, Number(e.target.value) || 300),
                          source: 'verified' as const,
                        };
                        if (selectedOpening.isNew) {
                          onUpdateNewOpening(selectedOpening.index, next);
                        } else {
                          onUpdateOpening(next);
                        }
                      }}
                      className="w-full h-7 px-2 rounded border border-slate-300 bg-white font-mono text-xs"
                    />
                  </label>
                </div>
              ) : selectedBeam ? (
                <div className="p-2.5 rounded-lg border border-purple-200 bg-purple-50/40 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">结构梁 {selectedBeam.id}</span>
                    <span className="font-mono text-[10px] text-purple-700">
                      梁底 +{netHeightMm - selectedBeam.height_lg}mm
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[11px] text-slate-600">梁高 LG (mm)</span>
                      <input
                        type="number"
                        min={150}
                        max={1200}
                        step={20}
                        value={selectedBeam.height_lg}
                        onChange={(e) =>
                          onUpdateBeam({
                            ...selectedBeam,
                            height_lg: Math.max(150, Number(e.target.value) || 150),
                            source: 'verified',
                          })
                        }
                        className="w-full h-7 px-2 rounded border border-slate-300 bg-white font-mono text-xs"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-slate-600">梁宽 LK (mm)</span>
                      <input
                        type="number"
                        min={100}
                        max={600}
                        step={20}
                        value={selectedBeam.width_lk}
                        onChange={(e) =>
                          onUpdateBeam({
                            ...selectedBeam,
                            width_lk: Math.max(100, Number(e.target.value) || 100),
                            source: 'verified',
                          })
                        }
                        className="w-full h-7 px-2 rounded border border-slate-300 bg-white font-mono text-xs"
                      />
                    </label>
                  </div>
                </div>
              ) : selectedMepPoint ? (
                <div className="p-2.5 rounded-lg border border-orange-200 bg-orange-50/40 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">
                      {selectedMepPoint.mp.label}
                    </span>
                    <span className="font-mono text-[10px] text-orange-700">
                      {selectedMepPoint.mp.id}
                    </span>
                  </div>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-600">安装高度 H+ (mm)</span>
                    <input
                      type="number"
                      min={0}
                      max={2600}
                      step={50}
                      value={selectedMepPoint.mp.elevation_mm}
                      onChange={(e) =>
                        onUpdateMepPoint(selectedMepPoint.index, {
                          ...selectedMepPoint.mp,
                          elevation_mm: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="w-full h-7 px-2 rounded border border-slate-300 bg-white font-mono text-xs"
                    />
                  </label>
                </div>
              ) : selectedFurniture ? (
                <div className="p-2.5 rounded-lg border border-slate-200 bg-white space-y-2">
                  <div className="font-semibold text-slate-900">{selectedFurniture.block_name}</div>
                  <div className="font-mono text-[11px] text-slate-600">
                    平面尺寸 {selectedFurniture.width} × {selectedFurniture.depth} mm
                  </div>
                  <button
                    type="button"
                    onClick={onGoToDesignStage}
                    className="w-full h-7 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                  >
                    去 2D 平面调整位置/尺寸
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              ) : (
                <div className="p-3 rounded-lg border border-dashed border-slate-300 text-center text-[11px] text-slate-500">
                  在 3D 视口中点击任意门窗、结构梁或水电点位，即可在此直接微调其标高与竖向尺寸并实时重算碰撞。
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};

export default Model3dWorkspace;
