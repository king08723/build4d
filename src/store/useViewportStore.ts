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
  | 'calibrate_scale';

export const INITIAL_LAYER_VISIBILITY: Record<CadLayerId, boolean> = CAD_LAYERS.reduce(
  (acc, l) => {
    acc[l.id] = true;
    return acc;
  },
  {} as Record<CadLayerId, boolean>
);

export interface ViewportStoreState {
  visibleLayers: Record<CadLayerId, boolean>;
  selectedEntity: SelectedEntity;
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

  toggleLayer: (id: CadLayerId) => void;
  setVisibleLayers: (layers: Record<CadLayerId, boolean>) => void;
  setSelectedEntity: (entity: SelectedEntity) => void;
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
}

export const useViewportStore = create<ViewportStoreState>((set) => ({
  visibleLayers: INITIAL_LAYER_VISIBILITY,
  selectedEntity: null,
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

  toggleLayer: (id) =>
    set((state) => ({
      visibleLayers: { ...state.visibleLayers, [id]: !state.visibleLayers[id] },
    })),
  setVisibleLayers: (visibleLayers) => set({ visibleLayers }),
  setSelectedEntity: (selectedEntity) => set({ selectedEntity }),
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
}));
