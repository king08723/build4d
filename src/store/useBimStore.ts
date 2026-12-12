import { create } from 'zustand';
import {
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BimDocument,
  type DesignProposal,
} from '../shared/bimSchema';

export const MAX_HISTORY = 50;

export const EMPTY_BIM_DOCUMENT: BimDocument = {
  meta: {
    unit: 'mm',
    north_angle_deg: 0,
    usable_area_m2: 0,
    scale_mm_per_px: 12.45,
    project_name: '未命名户型工程',
    baseline_locked: false,
    slab_height_mm: DEFAULT_SLAB_HEIGHT_MM,
    slab_height_source: 'estimated',
    floor_buildup_mm: DEFAULT_FLOOR_BUILDUP_MM,
    floor_buildup_source: 'estimated',
  },
  base_structure: {
    walls: [],
    openings: [],
    beams: [],
    mep_nodes: [],
    rooms: [],
  },
  design_proposals: [],
};

function buildOriginalsMap(proposals: DesignProposal[]): Record<string, DesignProposal> {
  const map: Record<string, DesignProposal> = {};
  for (const p of proposals) {
    map[p.proposal_id] = JSON.parse(JSON.stringify(p));
  }
  return map;
}

export interface BimStoreState {
  past: BimDocument[];
  doc: BimDocument;
  future: BimDocument[];
  dragSnapshotPending: boolean;
  aiOriginalProposals: Record<string, DesignProposal>;
  activeProposalId: string | null;
  finalizedProposalId: string | null;

  resetDocument: (
    nextDoc: BimDocument,
    opts?: {
      originalsMap?: Record<string, DesignProposal>;
      activeProposalId?: string | null;
      finalizedProposalId?: string | null;
    }
  ) => void;
  commitDoc: (updater: (prev: BimDocument) => BimDocument) => void;
  beginDragHistory: () => void;
  updateDocDuringDrag: (updater: (prev: BimDocument) => BimDocument) => void;
  setDocNoHistory: (updater: (prev: BimDocument) => BimDocument) => void;
  undo: () => void;
  redo: () => void;
  setAiOriginalProposals: (map: Record<string, DesignProposal>) => void;
  setActiveProposalId: (id: string | null) => void;
  setFinalizedProposalId: (id: string | null) => void;
}

export const useBimStore = create<BimStoreState>((set) => ({
  past: [],
  doc: EMPTY_BIM_DOCUMENT,
  future: [],
  dragSnapshotPending: false,
  aiOriginalProposals: {},
  activeProposalId: null,
  finalizedProposalId: null,

  resetDocument: (nextDoc, opts) =>
    set({
      past: [],
      doc: nextDoc,
      future: [],
      dragSnapshotPending: false,
      aiOriginalProposals: opts?.originalsMap ?? buildOriginalsMap(nextDoc.design_proposals || []),
      ...(opts?.activeProposalId !== undefined ? { activeProposalId: opts.activeProposalId } : {}),
      ...(opts?.finalizedProposalId !== undefined
        ? { finalizedProposalId: opts.finalizedProposalId }
        : {}),
    }),

  commitDoc: (updater) =>
    set((state) => {
      const next = updater(state.doc);
      if (next === state.doc) {
        return state.dragSnapshotPending ? { dragSnapshotPending: false } : state;
      }
      return {
        dragSnapshotPending: false,
        past: [...state.past.slice(-(MAX_HISTORY - 1)), state.doc],
        doc: next,
        future: [],
      };
    }),

  beginDragHistory: () => set({ dragSnapshotPending: true }),

  updateDocDuringDrag: (updater) =>
    set((state) => {
      const next = updater(state.doc);
      if (next === state.doc) return state;
      if (state.dragSnapshotPending) {
        return {
          dragSnapshotPending: false,
          past: [...state.past.slice(-(MAX_HISTORY - 1)), state.doc],
          doc: next,
          future: [],
        };
      }
      return { doc: next };
    }),

  setDocNoHistory: (updater) =>
    set((state) => {
      const next = updater(state.doc);
      return next === state.doc ? state : { doc: next };
    }),

  undo: () =>
    set((state) => {
      if (state.past.length === 0) {
        return state.dragSnapshotPending ? { dragSnapshotPending: false } : state;
      }
      const previous = state.past[state.past.length - 1];
      return {
        dragSnapshotPending: false,
        past: state.past.slice(0, -1),
        doc: previous,
        future: [state.doc, ...state.future.slice(0, MAX_HISTORY - 1)],
      };
    }),

  redo: () =>
    set((state) => {
      if (state.future.length === 0) {
        return state.dragSnapshotPending ? { dragSnapshotPending: false } : state;
      }
      const next = state.future[0];
      return {
        dragSnapshotPending: false,
        past: [...state.past.slice(-(MAX_HISTORY - 1)), state.doc],
        doc: next,
        future: state.future.slice(1),
      };
    }),

  setAiOriginalProposals: (map) => set({ aiOriginalProposals: map }),
  setActiveProposalId: (id) => set({ activeProposalId: id }),
  setFinalizedProposalId: (id) => set({ finalizedProposalId: id }),
}));
