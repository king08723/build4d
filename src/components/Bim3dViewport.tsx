import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  AlertTriangle,
  Box,
  Layers,
  Maximize2,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import type {
  BimDocument,
  DesignProposal,
  Point2D,
  SelectedEntity,
} from '../shared/bimSchema';
import {
  type Bim3dBuildResult,
  type LayerKey3D,
  type MaterialPreset3D,
  buildBim3dScene,
} from '../lib/bim3dBuilder';
import { selectUnifiedAudit } from '../store/useAuditStore';
import { isSameSelectedEntity, useViewportStore } from '../store/useViewportStore';
import { useBimStore } from '../store/useBimStore';
import { Tooltip } from './ui/Tooltip';

const MM_TO_M = 0.001;

export interface Bim3dViewportProps {
  document: BimDocument;
  proposal: DesignProposal | null;
  wardrobeHeightMm: number;
  selectedEntity: SelectedEntity;
  onSelectEntity: (entity: SelectedEntity) => void;
  onFocusPoint?: (pt: Point2D) => void;
  isDragging2D: boolean;
  onOpenFull3d?: () => void;
  darkCanvas?: boolean;
}

export const Bim3dViewport: React.FC<Bim3dViewportProps> = ({
  document,
  proposal,
  wardrobeHeightMm,
  selectedEntity,
  onSelectEntity,
  onFocusPoint,
  isDragging2D,
  onOpenFull3d,
  darkCanvas = false,
}) => {
  const hasFloorplan = document.base_structure.walls.length > 0;
  const [preset, setPreset] = useState<MaterialPreset3D>('clay');
  const [showCeiling, setShowCeiling] = useState(false);
  const [showClashes, setShowClashes] = useState(true);
  const [gizmoMode, setGizmoMode] = useState<'translate' | 'rotate'>('translate');
  const [isSpacePanning, setIsSpacePanning] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const transformControlsRef = useRef<TransformControls | null>(null);
  const gizmoProxyRef = useRef<THREE.Object3D | null>(null);
  const buildRef = useRef<Bim3dBuildResult | null>(null);
  const hasInitializedCameraRef = useRef(false);
  const proposalRef = useRef(proposal);
  proposalRef.current = proposal;
  const gizmoModeRef = useRef(gizmoMode);
  gizmoModeRef.current = gizmoMode;
  const isSpacePanningRef = useRef(false);
  const camAnimRef = useRef<{
    active: boolean;
    endPos: THREE.Vector3;
    endTarget: THREE.Vector3;
  } | null>(null);

  const onSelectEntityRef = useRef(onSelectEntity);
  onSelectEntityRef.current = onSelectEntity;
  const onFocusPointRef = useRef(onFocusPoint);
  onFocusPointRef.current = onFocusPoint;
  const selectedEntityRef = useRef(selectedEntity);
  selectedEntityRef.current = selectedEntity;

  // Snapshot the latest inputs while dragging so we only rebuild ONCE after pointerup
  const unifiedAudit = useMemo(
    () =>
      selectUnifiedAudit(document, proposal, {
        mode: proposal ? 'proposal' : 'base',
        wardrobeHeightMm,
      }),
    [document, proposal, wardrobeHeightMm]
  );

  const clashes = useMemo(
    () => unifiedAudit.clashes3d.filter((c) => c.triColorSeverity !== 'blue'),
    [unifiedAudit.clashes3d]
  );

  const redCount = unifiedAudit.redCount;
  const yellowCount = unifiedAudit.yellowCount;

  const applyCameraPreset = useCallback((kind: 'iso' | 'top') => {
    const build = buildRef.current;
    const cam = cameraRef.current;
    const controls = controlsRef.current;
    if (!build || !cam || !controls) return;
    const { minX, maxX, minY, maxY, maxZ } = build.boundsMm;
    const cx = ((minX + maxX) / 2) * MM_TO_M;
    const cz = ((minY + maxY) / 2) * MM_TO_M;
    const span = Math.max(maxX - minX, maxY - minY, 6000) * MM_TO_M;
    if (kind === 'top') {
      camAnimRef.current = {
        active: true,
        endPos: new THREE.Vector3(cx, maxZ * MM_TO_M + span * 1.25, cz + 0.08),
        endTarget: new THREE.Vector3(cx, 0, cz),
      };
    } else {
      camAnimRef.current = {
        active: true,
        endPos: new THREE.Vector3(cx + span * 0.72, maxZ * MM_TO_M + span * 0.68, cz + span * 0.78),
        endTarget: new THREE.Vector3(cx, maxZ * MM_TO_M * 0.35, cz),
      };
    }
  }, []);

  const resetCamera = useCallback(() => {
    applyCameraPreset('iso');
  }, [applyCameraPreset]);

  const focusSelectedIn3d = useCallback(() => {
    const build = buildRef.current;
    const sel = selectedEntityRef.current;
    if (!build || !sel) return;
    const box = new THREE.Box3();
    let matched = false;
    for (const obj of build.pickables) {
      if (obj.userData?.entity && isSameSelectedEntity(obj.userData.entity, sel)) {
        box.expandByObject(obj);
        matched = true;
      }
    }
    if (!matched || box.isEmpty()) return;
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const radius = Math.max(size.length() * 0.85, 2.2);
    camAnimRef.current = {
      active: true,
      endPos: new THREE.Vector3(center.x + radius, center.y + radius * 0.85, center.z + radius),
      endTarget: center,
    };
  }, []);

  // Initialize Three.js WebGL context & render loop
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !hasFloorplan) return;

    setWebglError(null);
    setContextLost(false);

    const width = container.clientWidth || 640;
    const height = container.clientHeight || 480;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: false,
      });
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : 'WebGL 上下文初始化失败');
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    // Studio three-point lighting
    const hemi = new THREE.HemisphereLight(0xf8fafc, 0xcbd5e1, 0.92);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xfffbeb, 0.88);
    dir.position.set(12, 18, 10);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    scene.add(dir);
    const fill = new THREE.DirectionalLight(0xe0f2fe, 0.35);
    fill.position.set(-10, 8, -8);
    scene.add(fill);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 120);
    camera.position.set(10, 9, 10);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.minDistance = 1.2;
    controls.maxDistance = 42;
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };
    controlsRef.current = controls;

    // P2-3: Persist 3D camera pose when user finishes orbiting/panning
    const saveCameraPose = () => {
      useViewportStore.getState().setCamera3dPose({
        pos: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
      });
    };
    controls.addEventListener('end', saveCameraPose);

    // P2-1: 3D TransformControls Spatial Gizmo (Translate XZ / Y-height & Rotate Y 15° snap)
    const gizmoProxy = new THREE.Object3D();
    scene.add(gizmoProxy);
    gizmoProxyRef.current = gizmoProxy;

    const tc = new TransformControls(camera, renderer.domElement);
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
      controls.enabled = !dragging;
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
      } else if (gizmoStart && gizmoStart.entity && proposalRef.current) {
        const dxMm = Math.round((gizmoProxy.position.x - gizmoStart.pos.x) / MM_TO_M);
        const dzMm = Math.round((gizmoProxy.position.z - gizmoStart.pos.z) / MM_TO_M);
        const dyMm = Math.round((gizmoProxy.position.y - gizmoStart.pos.y) / MM_TO_M);
        const dRotDeg = Math.round(THREE.MathUtils.radToDeg(-(gizmoProxy.rotation.y - gizmoStart.rotY)));
        const sel = gizmoStart.entity;
        const propId = proposalRef.current.proposal_id;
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

    // WebGL Context Lost boundary
    const dom = renderer.domElement;
    const onContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const onContextRestored = () => {
      setContextLost(false);
      setRetryToken((v) => v + 1);
    };
    dom.addEventListener('webglcontextlost', onContextLost);
    dom.addEventListener('webglcontextrestored', onContextRestored);

    // Click-to-select raycasting (synced back to 2D)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const setSpacePanMode = (active: boolean) => {
      if (isSpacePanningRef.current === active) return;
      isSpacePanningRef.current = active;
      setIsSpacePanning(active);
      controls.mouseButtons.LEFT = active ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
      dom.style.cursor = 'grab';
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      e.preventDefault();
      setSpacePanMode(true);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePanMode(false);
      }
    };

    const onWindowBlur = () => {
      setSpacePanMode(false);
    };

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
      camAnimRef.current = null;
      if (isSpacePanningRef.current || e.button === 1 || e.button === 2) {
        dom.style.cursor = 'grabbing';
      }
    };

    let lastHoverTs = 0;
    const onPointerMove = (e: PointerEvent) => {
      if (isSpacePanningRef.current) {
        dom.style.cursor = e.buttons & 1 ? 'grabbing' : 'grab';
        return;
      }
      const now = performance.now();
      if (now - lastHoverTs < 60) return;
      lastHoverTs = now;
      const build = buildRef.current;
      if (!build) return;
      const rect = dom.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(build.pickables, false);
      dom.style.cursor = hits.length > 0 ? 'pointer' : 'grab';
    };

    const onPointerUp = (e: PointerEvent) => {
      if (isSpacePanningRef.current) {
        dom.style.cursor = 'grab';
        return;
      }
      if (e.button !== 0) {
        dom.style.cursor = 'grab';
        return;
      }
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
      const build = buildRef.current;
      if (!build) return;

      const rect = dom.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const hits = raycaster.intersectObjects(build.root.children, true);
      for (const hit of hits) {
        let cur: THREE.Object3D | null = hit.object;
        while (cur) {
          if (cur.userData?.entity) {
            const entity = cur.userData.entity as SelectedEntity;
            onSelectEntityRef.current(entity);
            const wp: Point2D = [Math.round(hit.point.x / MM_TO_M), Math.round(hit.point.z / MM_TO_M)];
            onFocusPointRef.current?.(wp);
            return;
          }
          cur = cur.parent;
        }
      }
      // P0-6: Clicking empty space in 3D clears selection
      onSelectEntityRef.current(null);
    };

    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);

    const resizeObs = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObs.observe(container);

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      if (camAnimRef.current?.active) {
        const anim = camAnimRef.current;
        camera.position.lerp(anim.endPos, 0.16);
        controls.target.lerp(anim.endTarget, 0.16);
        if (
          camera.position.distanceTo(anim.endPos) < 0.03 &&
          controls.target.distanceTo(anim.endTarget) < 0.03
        ) {
          camera.position.copy(anim.endPos);
          controls.target.copy(anim.endTarget);
          anim.active = false;
        }
      }
      controls.update();
      renderer.render(scene, camera);
    };
    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObs.disconnect();
      dom.removeEventListener('webglcontextlost', onContextLost);
      dom.removeEventListener('webglcontextrestored', onContextRestored);
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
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
      cameraRef.current = null;
      controlsRef.current = null;
      hasInitializedCameraRef.current = false;
    };
  }, [hasFloorplan, retryToken]);

  // Rebuild 3D scene when document/proposal/selection changes, PAUSED while isDragging2D is true
  useEffect(() => {
    if (isDragging2D) return;
    const scene = sceneRef.current;
    if (!scene || !hasFloorplan) return;

    if (buildRef.current) {
      scene.remove(buildRef.current.root);
      buildRef.current.dispose();
    }

    const nextBuild = buildBim3dScene(document, proposal, clashes, {
      mode: proposal ? 'proposal' : 'base',
      wardrobeHeightMm,
      clippingPlanes: [],
      preset,
      selectedEntity: selectedEntityRef.current,
    });

    const visibility: Record<LayerKey3D, boolean> = {
      walls: true,
      openings: true,
      beams: true,
      floor: true,
      ceiling: showCeiling,
      furniture: true,
      mep: true,
      envelopes: false,
      clashes: showClashes,
    };
    (Object.keys(visibility) as LayerKey3D[]).forEach((k) => {
      nextBuild.layerGroups[k].visible = visibility[k];
    });

    scene.add(nextBuild.root);
    buildRef.current = nextBuild;

    // Only initialize camera on first build; restore persisted 3D pose if available (P2-3)
    if (!hasInitializedCameraRef.current) {
      hasInitializedCameraRef.current = true;
      const savedPose = useViewportStore.getState().camera3dPose;
      if (savedPose && cameraRef.current && controlsRef.current) {
        cameraRef.current.position.set(...savedPose.pos);
        controlsRef.current.target.set(...savedPose.target);
        controlsRef.current.update();
      } else {
        const { minX, maxX, minY, maxY, maxZ } = nextBuild.boundsMm;
        const cx = ((minX + maxX) / 2) * MM_TO_M;
        const cz = ((minY + maxY) / 2) * MM_TO_M;
        const span = Math.max(maxX - minX, maxY - minY, 6000) * MM_TO_M;
        if (cameraRef.current && controlsRef.current) {
          cameraRef.current.position.set(
            cx + span * 0.72,
            maxZ * MM_TO_M + span * 0.68,
            cz + span * 0.78
          );
          controlsRef.current.target.set(cx, maxZ * MM_TO_M * 0.35, cz);
          controlsRef.current.update();
        }
      }
    }
  }, [
    isDragging2D,
    document,
    proposal,
    clashes,
    wardrobeHeightMm,
    hasFloorplan,
    retryToken,
  ]);

  // P0-6 + P2-1: Fast selection highlight update & attach 3D TransformControls Gizmo without geometry rebuild
  useEffect(() => {
    const build = buildRef.current;
    build?.setSelectedEntity(selectedEntity);

    const tc = transformControlsRef.current;
    const proxy = gizmoProxyRef.current;
    if (!tc || !proxy) return;

    if (
      build &&
      proposal &&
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
  }, [selectedEntity, gizmoMode, proposal, document]);

  // Fast preset switch without rebuilding geometry
  useEffect(() => {
    buildRef.current?.applyPreset(preset);
  }, [preset]);

  // Fast layer visibility switch without rebuilding geometry
  useEffect(() => {
    const build = buildRef.current;
    if (!build) return;
    build.layerGroups.ceiling.visible = showCeiling;
    build.layerGroups.clashes.visible = showClashes;
  }, [showCeiling, showClashes]);

  if (!hasFloorplan) {
    return (
      <div
        className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-center"
        style={{
          backgroundColor: darkCanvas ? '#121210' : '#F3F1EC',
          color: 'var(--ink-secondary)',
        }}
      >
        <Box className="w-7 h-7 opacity-40" />
        <p className="text-xs font-medium">3D 实时分屏待就绪</p>
        <p className="text-[11px] opacity-75">导入户型图或绘制第一面墙后将自动生成 3D 空间模型</p>
      </div>
    );
  }

  return (
    <div
      className="relative flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
      style={{
        background: darkCanvas
          ? 'radial-gradient(circle at 50% 35%, #1E2024 0%, #121210 100%)'
          : 'radial-gradient(circle at 50% 35%, #FAF8F4 0%, #ECE9E2 100%)',
      }}
    >
      {/* Compact Operate Header Bar */}
      <div
        className="h-9 shrink-0 px-2.5 border-b flex items-center justify-between gap-2 text-[11px]"
        style={{
          backgroundColor: 'var(--surface-card)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--ink-secondary)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="font-semibold flex items-center gap-1 whitespace-nowrap"
            style={{ color: 'var(--ink-primary)' }}
          >
            <Box className="w-3.5 h-3.5 text-blue-600" />
            3D 联动视口
          </span>
          <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 whitespace-nowrap">
            {proposal ? proposal.proposal_name : '毛坯原结构'}
          </span>
          {(redCount > 0 || yellowCount > 0) && (
            <span className="hidden sm:inline-flex items-center gap-1.5 font-mono tabular-nums text-[10px]">
              {redCount > 0 && <span className="text-rose-600 font-semibold">红 {redCount}</span>}
              {yellowCount > 0 && <span className="text-amber-600 font-semibold">黄 {yellowCount}</span>}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setPreset((p) => (p === 'clay' ? 'semantic' : 'clay'))}
            title="切换白模 / 语义着色"
            className="h-6 px-2 rounded border text-[11px] transition-colors cursor-pointer"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--surface-paper)',
              color: 'var(--ink-primary)',
            }}
          >
            {preset === 'clay' ? '白模' : '语义'}
          </button>
          <button
            type="button"
            onClick={() => setShowCeiling((v) => !v)}
            title="显隐天花吊顶"
            className={`h-6 px-2 rounded border text-[11px] transition-colors cursor-pointer ${
              showCeiling ? 'border-blue-500 text-blue-600 bg-blue-50/70' : ''
            }`}
            style={
              showCeiling
                ? undefined
                : {
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--surface-paper)',
                    color: 'var(--ink-secondary)',
                  }
            }
          >
            <span className="inline-flex items-center gap-1">
              <Layers className="w-3 h-3" />
              吊顶
            </span>
          </button>
          <button
            type="button"
            onClick={() => setShowClashes((v) => !v)}
            title="显隐防踩坑红框"
            className={`h-6 px-2 rounded border text-[11px] transition-colors cursor-pointer ${
              showClashes ? 'border-rose-400 text-rose-600 bg-rose-50/70' : ''
            }`}
            style={
              showClashes
                ? undefined
                : {
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--surface-paper)',
                    color: 'var(--ink-secondary)',
                  }
            }
          >
            红框
          </button>
          <Tooltip content="顶视鸟瞰" side="bottom">
            <button
              type="button"
              onClick={() => applyCameraPreset('top')}
              className="h-6 px-1.5 rounded border text-[11px] transition-colors cursor-pointer"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--surface-paper)',
                color: 'var(--ink-secondary)',
              }}
            >
              顶视
            </button>
          </Tooltip>
          {selectedEntity &&
            (selectedEntity.kind === 'furniture' || selectedEntity.kind === 'mep_point') && (
              <Tooltip
                content={gizmoMode === 'translate' ? '3D 移动模式（点切旋转）' : '3D 旋转模式（点切移动）'}
                side="bottom"
              >
                <button
                  type="button"
                  onClick={() =>
                    setGizmoMode((m) =>
                      selectedEntity.kind === 'mep_point'
                        ? 'translate'
                        : m === 'translate'
                          ? 'rotate'
                          : 'translate'
                    )
                  }
                  className="h-6 px-1.5 rounded border border-emerald-400 bg-emerald-50/70 text-emerald-700 text-[11px] font-medium transition-colors cursor-pointer"
                >
                  {selectedEntity.kind === 'mep_point'
                    ? '3D 移位'
                    : gizmoMode === 'translate'
                      ? '3D 移动'
                      : '3D 旋转'}
                </button>
              </Tooltip>
            )}
          {selectedEntity && (
            <Tooltip content="聚焦选中图元" side="bottom">
              <button
                type="button"
                onClick={focusSelectedIn3d}
                className="h-6 px-1.5 rounded border border-blue-400 bg-blue-50/70 text-blue-600 text-[11px] transition-colors cursor-pointer"
              >
                聚焦
              </button>
            </Tooltip>
          )}
          <Tooltip content="重置轴测视角" side="bottom">
            <button
              type="button"
              onClick={resetCamera}
              className="h-6 w-6 rounded border flex items-center justify-center transition-colors cursor-pointer"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--surface-paper)',
                color: 'var(--ink-secondary)',
              }}
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          </Tooltip>
          {onOpenFull3d && (
            <button
              type="button"
              onClick={onOpenFull3d}
              title="展开完整 3D 白模工作台"
              className="h-6 w-6 rounded border flex items-center justify-center transition-colors cursor-pointer"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--surface-paper)',
                color: 'var(--ink-secondary)',
              }}
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Three.js Canvas Mount */}
      <div ref={containerRef} className="relative flex-1 min-h-0 w-full" />

      {/* Bottom-left subtle 3D navigation hint */}
      <div
        className="pointer-events-none absolute bottom-2.5 left-2.5 z-10 px-2 py-1 rounded-md border text-[10px] backdrop-blur-sm transition-colors select-none"
        style={
          isSpacePanning
            ? {
                backgroundColor: 'rgba(37, 99, 235, 0.9)',
                borderColor: 'rgba(59, 130, 246, 0.9)',
                color: '#FFFFFF',
              }
            : darkCanvas
              ? {
                  backgroundColor: 'rgba(24, 24, 27, 0.72)',
                  borderColor: 'rgba(255, 255, 255, 0.12)',
                  color: 'rgba(228, 228, 231, 0.85)',
                }
              : {
                  backgroundColor: 'rgba(255, 255, 255, 0.82)',
                  borderColor: 'rgba(148, 163, 184, 0.35)',
                  color: 'rgba(71, 85, 105, 0.9)',
                }
        }
      >
        {isSpacePanning
          ? '平移模式：按住左键拖动平移模型'
          : '左键旋转 · 空格+左键 / 右键 / 中键平移 · 滚轮缩放'}
      </div>

      {/* Non-blocking corner micro-indicator during active 2D drag */}
      {isDragging2D && (
        <div
          className="pointer-events-none absolute top-11 right-3 z-20 px-2.5 py-1 rounded-full border text-[11px] font-medium shadow-sm flex items-center gap-1.5 transition-opacity duration-150"
          style={{
            backgroundColor: 'var(--surface-card)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-secondary)',
          }}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
          等待落位同步...
        </div>
      )}

      {/* WebGL Error / Context Lost Recovery Boundary */}
      {(webglError || contextLost) && (
        <div className="absolute inset-0 top-9 z-30 flex flex-col items-center justify-center gap-2.5 bg-slate-950/75 text-white p-4 text-center">
          <AlertTriangle className="w-6 h-6 text-amber-400" />
          <p className="text-xs font-medium">
            {contextLost ? '3D WebGL 渲染上下文已暂时中断' : '3D 视口初始化受限'}
          </p>
          {webglError && <p className="text-[11px] text-slate-300 max-w-xs">{webglError}</p>}
          <button
            type="button"
            onClick={() => setRetryToken((v) => v + 1)}
            className="h-7 px-3 rounded bg-blue-600 hover:bg-blue-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            恢复 3D 视口
          </button>
        </div>
      )}
    </div>
  );
};

export default Bim3dViewport;
