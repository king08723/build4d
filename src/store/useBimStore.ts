import { create } from 'zustand';
import {
  CURRENT_BIM_SCHEMA_VERSION,
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BimDocument,
  type DesignProposal,
} from '../shared/bimSchema';
import { normalizeBimDocument } from '../shared/bimNormalizer';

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
    schema_version: CURRENT_BIM_SCHEMA_VERSION,
    measurement_mode: 'estimated',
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

export interface HistoryEntry {
  doc: BimDocument;
  label?: string;
}

export interface BimStoreState {
  past: HistoryEntry[];
  doc: BimDocument;
  future: HistoryEntry[];
  dragSnapshotPending: boolean;
  dragCommittedInSession: boolean;
  dragPendingLabel?: string;
  debounceGroup: { key: string; expiresAt: number } | null;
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
  commitDoc: (updater: (prev: BimDocument) => BimDocument, label?: string) => void;
  commitDebounced: (
    groupKey: string,
    updater: (prev: BimDocument) => BimDocument,
    windowMs?: number,
    label?: string
  ) => void;
  beginDragHistory: (label?: string) => void;
  updateDocDuringDrag: (updater: (prev: BimDocument) => BimDocument) => void;
  endDragHistory: () => void;
  cancelDragHistory: () => void;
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
  dragCommittedInSession: false,
  debounceGroup: null,
  aiOriginalProposals: {},
  activeProposalId: null,
  finalizedProposalId: null,

  resetDocument: (nextDoc, opts) => {
    const normalizedDoc = normalizeBimDocument(nextDoc);
    set({
      past: [],
      doc: normalizedDoc,
      future: [],
      dragSnapshotPending: false,
      dragCommittedInSession: false,
      debounceGroup: null,
      aiOriginalProposals: opts?.originalsMap ?? buildOriginalsMap(normalizedDoc.design_proposals || []),
      ...(opts?.activeProposalId !== undefined ? { activeProposalId: opts.activeProposalId } : {}),
      ...(opts?.finalizedProposalId !== undefined
        ? { finalizedProposalId: opts.finalizedProposalId }
        : {}),
    });
  },

  commitDoc: (updater, label) =>
    set((state) => {
      const next = updater(state.doc);
      if (next === state.doc) {
        return state.dragSnapshotPending || state.dragCommittedInSession || state.debounceGroup
          ? { dragSnapshotPending: false, dragCommittedInSession: false, debounceGroup: null }
          : state;
      }
      return {
        dragSnapshotPending: false,
        dragCommittedInSession: false,
        dragPendingLabel: undefined,
        debounceGroup: null,
        past: [...state.past.slice(-(MAX_HISTORY - 1)), { doc: state.doc, label }],
        doc: next,
        future: [],
      };
    }),

  commitDebounced: (groupKey, updater, windowMs = 400, label) =>
    set((state) => {
      const next = updater(state.doc);
      if (next === state.doc) return state;
      const now = Date.now();
      const canMerge =
        state.debounceGroup !== null &&
        state.debounceGroup.key === groupKey &&
        now < state.debounceGroup.expiresAt;
      if (canMerge) {
        return {
          dragSnapshotPending: false,
          dragCommittedInSession: false,
          debounceGroup: { key: groupKey, expiresAt: now + windowMs },
          doc: next,
        };
      }
      return {
        dragSnapshotPending: false,
        dragCommittedInSession: false,
        debounceGroup: { key: groupKey, expiresAt: now + windowMs },
        past: [...state.past.slice(-(MAX_HISTORY - 1)), { doc: state.doc, label }],
        doc: next,
        future: [],
      };
    }),

  beginDragHistory: (label) =>
    set({
      dragSnapshotPending: true,
      dragCommittedInSession: false,
      dragPendingLabel: label,
      debounceGroup: null,
    }),

  updateDocDuringDrag: (updater) =>
    set((state) => {
      const next = updater(state.doc);
      if (next === state.doc) return state;
      if (state.dragSnapshotPending) {
        return {
          dragSnapshotPending: false,
          dragCommittedInSession: true,
          debounceGroup: null,
          past: [
            ...state.past.slice(-(MAX_HISTORY - 1)),
            { doc: state.doc, label: state.dragPendingLabel || '拖拽调整图元' },
          ],
          doc: next,
          future: [],
        };
      }
      return { doc: next };
    }),

  endDragHistory: () =>
    set((state) =>
      state.dragSnapshotPending || state.dragCommittedInSession
        ? { dragSnapshotPending: false, dragCommittedInSession: false, dragPendingLabel: undefined }
        : state
    ),

  cancelDragHistory: () =>
    set((state) => {
      if (state.dragCommittedInSession && state.past.length > 0) {
        const preDragEntry = state.past[state.past.length - 1];
        return {
          dragSnapshotPending: false,
          dragCommittedInSession: false,
          dragPendingLabel: undefined,
          debounceGroup: null,
          past: state.past.slice(0, -1),
          doc: preDragEntry.doc,
        };
      }
      return state.dragSnapshotPending || state.dragCommittedInSession
        ? { dragSnapshotPending: false, dragCommittedInSession: false, dragPendingLabel: undefined }
        : state;
    }),

  setDocNoHistory: (updater) =>
    set((state) => {
      const next = updater(state.doc);
      return next === state.doc ? state : { doc: next };
    }),

  undo: () =>
    set((state) => {
      if (state.past.length === 0) {
        return state.dragSnapshotPending || state.dragCommittedInSession || state.debounceGroup
          ? { dragSnapshotPending: false, dragCommittedInSession: false, debounceGroup: null }
          : state;
      }
      const previous = state.past[state.past.length - 1];
      return {
        dragSnapshotPending: false,
        dragCommittedInSession: false,
        dragPendingLabel: undefined,
        debounceGroup: null,
        past: state.past.slice(0, -1),
        doc: previous.doc,
        future: [{ doc: state.doc, label: previous.label }, ...state.future.slice(0, MAX_HISTORY - 1)],
      };
    }),

  redo: () =>
    set((state) => {
      if (state.future.length === 0) {
        return state.dragSnapshotPending || state.dragCommittedInSession || state.debounceGroup
          ? { dragSnapshotPending: false, dragCommittedInSession: false, debounceGroup: null }
          : state;
      }
      const next = state.future[0];
      return {
        dragSnapshotPending: false,
        dragCommittedInSession: false,
        dragPendingLabel: undefined,
        debounceGroup: null,
        past: [...state.past.slice(-(MAX_HISTORY - 1)), { doc: state.doc, label: next.label }],
        doc: next.doc,
        future: state.future.slice(1),
      };
    }),

  setAiOriginalProposals: (map) => set({ aiOriginalProposals: map }),
  setActiveProposalId: (id) => set({ activeProposalId: id }),
  setFinalizedProposalId: (id) => set({ finalizedProposalId: id }),
}));
