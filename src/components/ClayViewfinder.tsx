import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import type { BimDocument, DesignProposal, Point2D } from '../shared/bimSchema';
import { type Bim3dBuildResult, buildBim3dScene } from '../lib/bim3dBuilder';
import {
  type FixedSpaceSlot,
  type SemanticCameraCandidate,
  shouldHideWallForCutaway,
} from '../lib/renderCameraSolver';

export interface ClaySnapshotResult {
  dataUrl: string;
  base64: string;
  mimeType: string;
  usedCandidateIndex: number;
  hiddenWallCount: number;
  occludedFallback: boolean;
}

export interface ClayAuxiliaryPose {
  position: [number, number, number];
  target: [number, number, number];
  fov?: number;
}

export interface ClayAuxiliaryMapResult {
  dataUrl: string;
  base64: string;
  mimeType: string;
  legend?: Record<string, string>;
}

export interface ClayViewfinderHandle {
  captureSlotSnapshot: (slot: FixedSpaceSlot) => ClaySnapshotResult | null;
  /** Optional MeshDepthMaterial pass for future ComfyUI ControlNet Depth export (zero overhead unless called). */
  captureDepthMap?: (pose: ClayAuxiliaryPose) => ClayAuxiliaryMapResult | null;
  /** Optional flat-color semantic segmentation pass for future ComfyUI ControlNet Seg export (zero overhead unless called). */
  captureSegmentationMap?: (pose: ClayAuxiliaryPose) => ClayAuxiliaryMapResult | null;
  isReady: () => boolean;
}

interface ClayViewfinderProps {
  document: BimDocument;
  proposal: DesignProposal;
  wardrobeHeightMm: number;
}

const CAPTURE_WIDTH = 1280;
const CAPTURE_HEIGHT = 720; // Strict 16:9 presentation aspect ratio
const M_TO_MM = 1000;

/**
 * Invisible, deterministic Three.js 3D BIM Clay Snapshot Engine.
 * Executes hidden-wall cutaway, 3D Raycaster occlusion checks, window-aligned key lighting,
 * and semantic clay capture (translucent window glass, cabinet door seams, floor paving grid)
 * without exposing manual camera controls.
 */
export const ClayViewfinder = forwardRef<ClayViewfinderHandle, ClayViewfinderProps>(
  ({ document, proposal, wardrobeHeightMm }, ref) => {
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
    const fillLightRef = useRef<THREE.DirectionalLight | null>(null);
    const buildRef = useRef<Bim3dBuildResult | null>(null);
    const readyRef = useRef(false);

    // Initialize offscreen WebGLRenderer & Scene once
    useEffect(() => {
      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: true,
          alpha: false,
          preserveDrawingBuffer: true,
        });
      } catch {
        readyRef.current = false;
        return;
      }

      renderer.setPixelRatio(1);
      renderer.setSize(CAPTURE_WIDTH, CAPTURE_HEIGHT, false);
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;
      rendererRef.current = renderer;

      const scene = new THREE.Scene();
      // Soft luminous daylight sky backdrop so translucent windows clearly read as exterior openings
      scene.background = new THREE.Color(0xdcebfa);
      sceneRef.current = scene;

      // Balanced architectural studio lighting: bright floor bounce + upward fill so stepped ceilings & soffits read cleanly
      const hemi = new THREE.HemisphereLight(0xfffdf8, 0xd8d3ca, 0.78);
      scene.add(hemi);

      const key = new THREE.DirectionalLight(0xfff6e8, 1.48);
      key.position.set(14, 20, 12);
      key.castShadow = true;
      key.shadow.mapSize.set(2048, 2048);
      key.shadow.radius = 4;
      key.shadow.bias = -0.0004;
      scene.add(key);
      scene.add(key.target);
      keyLightRef.current = key;

      const fill = new THREE.DirectionalLight(0xdbeafe, 0.34);
      fill.position.set(-12, 10, -10);
      scene.add(fill);
      fillLightRef.current = fill;

      // Soft upward bounce light so ceiling undersides and stepped soffit risers show crisp depth
      const ceilingBounce = new THREE.DirectionalLight(0xfff7ea, 0.42);
      ceilingBounce.position.set(0, -8, 0);
      scene.add(ceilingBounce);

      const camera = new THREE.PerspectiveCamera(50, CAPTURE_WIDTH / CAPTURE_HEIGHT, 0.08, 120);
      cameraRef.current = camera;
      readyRef.current = true;

      return () => {
        readyRef.current = false;
        if (buildRef.current) {
          scene.remove(buildRef.current.root);
          buildRef.current.dispose();
          buildRef.current = null;
        }
        renderer.dispose();
        rendererRef.current = null;
        sceneRef.current = null;
        cameraRef.current = null;
        keyLightRef.current = null;
        fillLightRef.current = null;
      };
    }, []);

    // Rebuild 3D semantic clay model when finalized proposal or document changes
    useEffect(() => {
      const scene = sceneRef.current;
      if (!scene) return;

      if (buildRef.current) {
        scene.remove(buildRef.current.root);
        buildRef.current.dispose();
        buildRef.current = null;
      }

      const built = buildBim3dScene(document, proposal, [], {
        mode: 'proposal',
        wardrobeHeightMm,
        clippingPlanes: [],
        preset: 'clay',
        // ponytail: keep clay surfaces free of CAD grids & dark ink wireframe outlines so image-edit AI freely redesigns furniture/decor details
        claySemanticDetail: false,
        showEdges: false,
      });

      built.layerGroups.mep.visible = false;
      built.layerGroups.clashes.visible = false;
      built.layerGroups.walls.visible = true;
      built.layerGroups.openings.visible = true;
      built.layerGroups.beams.visible = true;
      built.layerGroups.floor.visible = true;
      built.layerGroups.ceiling.visible = true;
      built.layerGroups.furniture.visible = true;

      scene.add(built.root);
      buildRef.current = built;
    }, [document, proposal, wardrobeHeightMm]);

    useImperativeHandle(
      ref,
      () => ({
        isReady: () => readyRef.current && Boolean(buildRef.current),
        captureSlotSnapshot: (slot: FixedSpaceSlot): ClaySnapshotResult | null => {
          const renderer = rendererRef.current;
          const scene = sceneRef.current;
          const camera = cameraRef.current;
          const build = buildRef.current;
          const keyLight = keyLightRef.current;
          if (!renderer || !scene || !camera || !build) return null;

          // Collect occluder meshes (walls, beams, tall cabinets, hinged door leaves) for raycasting
          const isObjectTreeVisible = (obj: THREE.Object3D): boolean => {
            let cur: THREE.Object3D | null = obj;
            while (cur) {
              if (!cur.visible) return false;
              cur = cur.parent;
            }
            return true;
          };

          const collectVisibleOccluders = (): THREE.Object3D[] => {
            const list: THREE.Object3D[] = [];
            const pushMeshes = (
              group: THREE.Group,
              predicate?: (mesh: THREE.Mesh) => boolean
            ) => {
              group.traverse((obj) => {
                if (!(obj instanceof THREE.Mesh)) return;
                if (!isObjectTreeVisible(obj)) return;
                if (predicate && !predicate(obj)) return;
                list.push(obj);
              });
            };
            pushMeshes(build.layerGroups.walls);
            pushMeshes(build.layerGroups.beams);
            pushMeshes(build.layerGroups.furniture, (m) => Boolean(m.userData.isTallCabinet));
            pushMeshes(build.layerGroups.openings, (m) => Boolean(m.userData.isDoorLeaf));
            return list;
          };

          const applyHiddenWallsForCandidate = (
            cand: SemanticCameraCandidate
          ): THREE.Object3D[] => {
            const hiddenObjects: THREE.Object3D[] = [];
            if (!cand.hiddenWallMode) return hiddenObjects;

            const camMm: Point2D = [cand.position[0] * M_TO_MM, cand.position[2] * M_TO_MM];
            const tgtMm: Point2D = [cand.target[0] * M_TO_MM, cand.target[2] * M_TO_MM];

            // Hide wall spans crossing or immediately framing the exterior cutaway corridor
            for (const child of build.layerGroups.walls.children) {
              const seg = child.userData.wallSegment as
                | { start: Point2D; end: Point2D }
                | undefined;
              if (!seg) continue;
              if (shouldHideWallForCutaway(seg.start, seg.end, camMm, tgtMm, slot.polygon)) {
                if (child.visible) {
                  child.visible = false;
                  hiddenObjects.push(child);
                }
              }
            }

            // Also hide door/opening frames whose own span sits in the cutaway corridor
            for (const child of build.layerGroups.openings.children) {
              const meta = child.userData.openingMeta as
                | {
                    center: Point2D;
                    opStart?: Point2D;
                    opEnd?: Point2D;
                    wallStart: Point2D;
                    wallEnd: Point2D;
                    type: string;
                  }
                | undefined;
              if (!meta) continue;
              const segStart = meta.opStart ?? meta.wallStart;
              const segEnd = meta.opEnd ?? meta.wallEnd;
              if (
                shouldHideWallForCutaway(segStart, segEnd, camMm, tgtMm, slot.polygon)
              ) {
                if (child.visible) {
                  child.visible = false;
                  hiddenObjects.push(child);
                }
              }
            }

            return hiddenObjects;
          };

          const restoreHidden = (objs: THREE.Object3D[]) => {
            for (const obj of objs) obj.visible = true;
          };

          // Raycast occlusion check for a candidate camera pose
          const raycaster = new THREE.Raycaster();
          const evaluateOcclusion = (cand: SemanticCameraCandidate): number => {
            const origin = new THREE.Vector3(...cand.position);
            const target = new THREE.Vector3(...cand.target);
            const toTarget = new THREE.Vector3().subVectors(target, origin);
            const totalDist = toTarget.length();
            if (totalDist < 0.2) return 999;

            const forward = toTarget.clone().normalize();
            const right = new THREE.Vector3()
              .crossVectors(forward, new THREE.Vector3(0, 1, 0))
              .normalize();
            const up = new THREE.Vector3(0, 1, 0);

            const occluders = collectVisibleOccluders();
            const rawCutoff = totalDist * (cand.hiddenWallMode ? 0.65 : 0.72);
            const blockThresholdDist = Math.max(0.35, Math.min(rawCutoff, totalDist - 0.35));
            const testDirs: THREE.Vector3[] = [
              forward,
              forward.clone().addScaledVector(right, 0.14).normalize(),
              forward.clone().addScaledVector(right, -0.14).normalize(),
              forward.clone().addScaledVector(up, 0.1).normalize(),
              forward.clone().addScaledVector(up, -0.1).normalize(),
            ];

            let blockedScore = 0;
            for (let i = 0; i < testDirs.length; i++) {
              raycaster.set(origin, testDirs[i]);
              raycaster.near = 0.08;
              raycaster.far = blockThresholdDist;
              const hits = raycaster.intersectObjects(occluders, false);
              if (hits.length > 0) {
                // Center ray occlusion is weighted heavily
                blockedScore += i === 0 ? 3 : 1;
              }
            }
            return blockedScore;
          };

          // Ensure world matrices are fresh before raycasting
          scene.updateMatrixWorld(true);

          const candidates = slot.cameraPose.candidates;
          let chosenIdx = 0;
          let bestBlockedScore = Infinity;

          // Evaluate every candidate in strict isolation so hidden-wall state never leaks across candidates
          for (let i = 0; i < candidates.length; i++) {
            const cand = candidates[i];
            const hidden = applyHiddenWallsForCandidate(cand);
            let blocked: number;
            try {
              blocked = evaluateOcclusion(cand);
            } finally {
              restoreHidden(hidden);
            }
            if (blocked < bestBlockedScore) {
              bestBlockedScore = blocked;
              chosenIdx = i;
            }
            if (blocked === 0) {
              break;
            }
          }

          const finalCand = candidates[chosenIdx] || slot.cameraPose.primary;
          const finalHidden = applyHiddenWallsForCandidate(finalCand);

          let dataUrl = '';
          const hiddenWallCount = finalHidden.length;
          try {
            // Align directional key light to this room's window direction (or bathroom overhead)
            if (keyLight) {
              const cxM = slot.centroid[0] * 0.001;
              const czM = slot.centroid[1] * 0.001;
              const [sx, sy, sz] = slot.lightingAuto.sunDirection3D;
              keyLight.position.set(cxM + sx, sy, czM + sz);
              keyLight.target.position.set(cxM, 1.0, czM);
              keyLight.target.updateMatrixWorld();
              keyLight.intensity = slot.lightingAuto.mode === 'bathroom_3500k' ? 1.05 : 1.38;
            }

            // Strict equal-height two-point perspective camera setup
            camera.fov = finalCand.fov;
            camera.aspect = CAPTURE_WIDTH / CAPTURE_HEIGHT;
            camera.position.set(
              finalCand.position[0],
              finalCand.position[1],
              finalCand.position[2]
            );
            camera.lookAt(finalCand.target[0], finalCand.target[1], finalCand.target[2]);
            camera.updateProjectionMatrix();

            renderer.render(scene, camera);
            dataUrl = renderer.domElement.toDataURL('image/png');
          } finally {
            restoreHidden(finalHidden);
          }

          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
          if (!base64) return null;

          return {
            dataUrl,
            base64,
            mimeType: 'image/png',
            usedCandidateIndex: chosenIdx,
            hiddenWallCount,
            occludedFallback: bestBlockedScore > 0,
          };
        },
        captureDepthMap: (pose: ClayAuxiliaryPose): ClayAuxiliaryMapResult | null => {
          const renderer = rendererRef.current;
          const scene = sceneRef.current;
          const camera = cameraRef.current;
          const build = buildRef.current;
          if (!renderer || !scene || !camera || !build) return null;

          const prevOverride = scene.overrideMaterial;
          const prevBackground = scene.background;
          const prevNear = camera.near;
          const prevFar = camera.far;
          const prevFov = camera.fov;

          const depthMat = new THREE.MeshDepthMaterial();
          let dataUrl = '';
          try {
            scene.overrideMaterial = depthMat;
            scene.background = new THREE.Color(0x000000);
            camera.fov = pose.fov ?? 50;
            camera.near = 0.25;
            camera.far = 18;
            camera.aspect = CAPTURE_WIDTH / CAPTURE_HEIGHT;
            camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
            camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
            camera.updateProjectionMatrix();
            renderer.render(scene, camera);
            dataUrl = renderer.domElement.toDataURL('image/png');
          } finally {
            scene.overrideMaterial = prevOverride;
            scene.background = prevBackground;
            camera.near = prevNear;
            camera.far = prevFar;
            camera.fov = prevFov;
            camera.updateProjectionMatrix();
            depthMat.dispose();
          }

          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
          if (!base64) return null;
          return { dataUrl, base64, mimeType: 'image/png' };
        },
        captureSegmentationMap: (pose: ClayAuxiliaryPose): ClayAuxiliaryMapResult | null => {
          const renderer = rendererRef.current;
          const scene = sceneRef.current;
          const camera = cameraRef.current;
          const build = buildRef.current;
          if (!renderer || !scene || !camera || !build) return null;

          const SEG_PALETTE: Record<string, string> = {
            walls: '#E63946',
            openings: '#F4A261',
            beams: '#6D597A',
            floor: '#457B9D',
            ceiling: '#A8DADC',
            furniture: '#2A9D8F',
          };

          const savedMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
          const tempMaterials: THREE.MeshBasicMaterial[] = [];
          const prevBackground = scene.background;
          const prevToneMapping = renderer.toneMapping;
          const prevFov = camera.fov;

          let dataUrl = '';
          try {
            (Object.keys(SEG_PALETTE) as Array<keyof typeof SEG_PALETTE>).forEach((layerKey) => {
              const group = build.layerGroups[layerKey as keyof typeof build.layerGroups];
              if (!group) return;
              const flatMat = new THREE.MeshBasicMaterial({
                color: new THREE.Color(SEG_PALETTE[layerKey]),
              });
              tempMaterials.push(flatMat);
              group.traverse((obj) => {
                if (obj instanceof THREE.Mesh) {
                  savedMaterials.set(obj, obj.material);
                  obj.material = flatMat;
                }
              });
            });

            scene.background = new THREE.Color(0x000000);
            renderer.toneMapping = THREE.NoToneMapping;
            camera.fov = pose.fov ?? 50;
            camera.aspect = CAPTURE_WIDTH / CAPTURE_HEIGHT;
            camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
            camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
            camera.updateProjectionMatrix();
            renderer.render(scene, camera);
            dataUrl = renderer.domElement.toDataURL('image/png');
          } finally {
            for (const [mesh, origMat] of savedMaterials.entries()) {
              mesh.material = origMat;
            }
            for (const mat of tempMaterials) {
              mat.dispose();
            }
            scene.background = prevBackground;
            renderer.toneMapping = prevToneMapping;
            camera.fov = prevFov;
            camera.updateProjectionMatrix();
          }

          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
          if (!base64) return null;
          return {
            dataUrl,
            base64,
            mimeType: 'image/png',
            legend: { ...SEG_PALETTE },
          };
        },
      }),
      []
    );

    // Non-visual offscreen engine; no interactive viewfinder DOM needed
    return null;
  }
);

ClayViewfinder.displayName = 'ClayViewfinder';
