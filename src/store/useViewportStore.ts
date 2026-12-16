import { create } from 'zustand';
import {
  CAD_LAYERS,
  type CadLayerId,
  type ExportSheetId,
  type HvacVentKind,
  type LuminaireKind,
  type OpeningType,
  type Point2D,
  type ProposalMepPointKind,
  type SelectedEntity,
} from '../shared/bimSchema';

export type WorkspaceViewMode = '2d' | 'split_2d_3d' | 'elevation' | '3d';

export type ProofingTool =
  | 'select'
  | 'toggle_load'
  | 'draw_wall'
  | 'add_opening'
  | 'draw_beam'
  | 'add_mep'
  | 'add_room'
  | 'toggle_demolish'
  | 'draw_new_wall'
  | 'place_furniture'
  | 'add_door'
  | 'place_mep_point'
  | 'place_hvac_vent'
  | 'place_luminaire'
  | 'calibrate_scale'
  | 'calibrate_wall';

export const INITIAL_LAYER_VISIBILITY: Record<CadLayerId, boolean> = CAD_LAYERS.reduce(
  (acc, l) => {
    acc[l.id] = true;
    return acc;
  },
  {} as Record<CadLayerId, boolean>
);

export type NonNullSelectedEntity = Exclude<SelectedEntity, null>;

export function isSameSelectedEntity(a: SelectedEntity, b: SelectedEntity): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if ('id' in a && 'id' in b) return a.id === b.id;
  if ('index' in a && 'index' in b) return a.index === b.index;
  return false;
}

export interface Camera3dPose {
  pos: [number, number, number];
  target: [number, number, number];
}

export interface ViewportStoreState {
  visibleLayers: Record<CadLayerId, boolean>;
  selectedEntity: SelectedEntity;
  selectedEntities: NonNullSelectedEntity[];
  activeTool: ProofingTool;
  focusPoint: Point2D | null;
  designSheet: ExportSheetId;
  showQuadPreview: boolean;
  showRenovationOverlay: boolean;
  showMepOverlay: boolean;
  linkFurnitureMove: boolean;
  pendingFurnitureBlock: string;
  pendingFurnitureRotation: number;
  pendingMepKind: ProposalMepPointKind;
  pendingHvacKind: HvacVentKind;
  pendingLuminaireKind: LuminaireKind;
  pendingOpeningType: OpeningType;
  newDoorType: 'door' | 'sliding_door';

  // Milestone 2a/2b: Multi-view layout & real-time 2D/3D split sync
  viewMode: WorkspaceViewMode;
  splitRatio: number;
  isDragging2D: boolean;
  activeElevationWallId: string | null;
  activeElevationFace: 'front' | 'back';
  // P2-3: Persist 3D camera pose across 2D / Split / Elevation / Full 3D switches
  camera3dPose: Camera3dPose | null;

  toggleLayer: (id: CadLayerId) => void;
  setVisibleLayers: (layers: Record<CadLayerId, boolean>) => void;
  setSelectedEntity: (entity: SelectedEntity) => void;
  setSelectedEntities: (entities: NonNullSelectedEntity[]) => void;
  toggleSelectedEntity: (entity: NonNullSelectedEntity) => void;
  setActiveTool: (tool: ProofingTool) => void;
  setFocusPoint: (pt: Point2D | null) => void;
  setDesignSheet: (sheet: ExportSheetId) => void;
  setShowQuadPreview: (show: boolean) => void;
  setShowRenovationOverlay: (show: boolean) => void;
  setShowMepOverlay: (show: boolean) => void;
  setLinkFurnitureMove: (link: boolean) => void;
  setPendingFurnitureBlock: (blockName: string) => void;
  setPendingFurnitureRotation: (deg: number | ((prev: number) => number)) => void;
  setPendingMepKind: (kind: ProposalMepPointKind) => void;
  setPendingHvacKind: (kind: HvacVentKind) => void;
  setPendingLuminaireKind: (kind: LuminaireKind) => void;
  setPendingOpeningType: (t: OpeningType) => void;
  setNewDoorType: (t: 'door' | 'sliding_door') => void;
  setViewMode: (mode: WorkspaceViewMode) => void;
  setSplitRatio: (ratio: number) => void;
  setIsDragging2D: (dragging: boolean) => void;
  setActiveElevationWall: (wallId: string | null, face?: 'front' | 'back') => void;
  setCamera3dPose: (pose: Camera3dPose | null) => void;
}

export const useViewportStore = create<ViewportStoreState>((set) => ({
  visibleLayers: INITIAL_LAYER_VISIBILITY,
  selectedEntity: null,
  selectedEntities: [],
  activeTool: 'select',
  focusPoint: null,
  designSheet: 'layout',
  showQuadPreview: false,
  showRenovationOverlay: true,
  showMepOverlay: false,
  linkFurnitureMove: true,
  pendingFurnitureBlock: 'SOFA_3SEAT_2400',
  pendingFurnitureRotation: 0,
  pendingMepKind: 'socket_5hole',
  pendingHvacKind: 'supply_return',
  pendingLuminaireKind: 'downlight',
  pendingOpeningType: 'window',
  newDoorType: 'door',

  viewMode: '2d',
  splitRatio: 0.58,
  isDragging2D: false,
  activeElevationWallId: null,
  activeElevationFace: 'front',
  camera3dPose: null,

  toggleLayer: (id) =>
    set((state) => ({
      visibleLayers: { ...state.visibleLayers, [id]: !state.visibleLayers[id] },
    })),
  setVisibleLayers: (visibleLayers) => set({ visibleLayers }),
  setSelectedEntity: (selectedEntity) =>
    set({
      selectedEntity,
      selectedEntities: selectedEntity ? [selectedEntity] : [],
    }),
  setSelectedEntities: (entities) => {
    const deduped: NonNullSelectedEntity[] = [];
    for (const ent of entities) {
      if (!deduped.some((x) => isSameSelectedEntity(x, ent))) {
        deduped.push(ent);
      }
    }
    set({
      selectedEntities: deduped,
      selectedEntity: deduped.length > 0 ? deduped[deduped.length - 1] : null,
    });
  },
  toggleSelectedEntity: (entity) =>
    set((state) => {
      const exists = state.selectedEntities.some((x) => isSameSelectedEntity(x, entity));
      const next = exists
        ? state.selectedEntities.filter((x) => !isSameSelectedEntity(x, entity))
        : [...state.selectedEntities, entity];
      return {
        selectedEntities: next,
        selectedEntity: next.length > 0 ? next[next.length - 1] : null,
      };
    }),
  setActiveTool: (activeTool) => set({ activeTool }),
  setFocusPoint: (focusPoint) => set({ focusPoint }),
  setDesignSheet: (designSheet) => set({ designSheet }),
  setShowQuadPreview: (showQuadPreview) => set({ showQuadPreview }),
  setShowRenovationOverlay: (showRenovationOverlay) => set({ showRenovationOverlay }),
  setShowMepOverlay: (showMepOverlay) => set({ showMepOverlay }),
  setLinkFurnitureMove: (linkFurnitureMove) => set({ linkFurnitureMove }),
  setPendingFurnitureBlock: (pendingFurnitureBlock) => set({ pendingFurnitureBlock }),
  setPendingFurnitureRotation: (deg) =>
    set((state) => ({
      pendingFurnitureRotation:
        typeof deg === 'function' ? deg(state.pendingFurnitureRotation) : deg,
    })),
  setPendingMepKind: (pendingMepKind) => set({ pendingMepKind }),
  setPendingHvacKind: (pendingHvacKind) => set({ pendingHvacKind }),
  setPendingLuminaireKind: (pendingLuminaireKind) => set({ pendingLuminaireKind }),
  setPendingOpeningType: (pendingOpeningType) => set({ pendingOpeningType }),
  setNewDoorType: (newDoorType) => set({ newDoorType }),
  setViewMode: (viewMode) => set({ viewMode }),
  setSplitRatio: (ratio) =>
    set({ splitRatio: Math.min(0.75, Math.max(0.35, Number.isFinite(ratio) ? ratio : 0.58)) }),
  setIsDragging2D: (isDragging2D) => set({ isDragging2D }),
  setActiveElevationWall: (wallId, face) =>
    set((state) => ({
      activeElevationWallId: wallId,
      activeElevationFace: face ?? state.activeElevationFace,
    })),
  setCamera3dPose: (camera3dPose) => set({ camera3dPose }),
}));
