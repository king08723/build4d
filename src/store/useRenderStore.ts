import { create } from 'zustand';
import type { GeneratedRenderItem, RenderStyleId } from '../lib/renderPromptBuilder';

export interface RenderSlotSyncState {
  status: 'saving' | 'saved' | 'error';
  error?: string;
}

export interface CustomRenderCameraJob {
  id: string;
  proposalId?: string;
  label: string;
  roomLabel: string;
  clayDataUrl: string;
  cameraPositionMm: [number, number, number];
  cameraTargetMm: [number, number, number];
  fovDeg: number;
  createdAt: number;
}

export interface RenderStoreState {
  renderGallery: GeneratedRenderItem[];
  renderStyleId: RenderStyleId;
  renderSyncStates: Record<string, RenderSlotSyncState | undefined>;
  customCameraQueue: CustomRenderCameraJob[];
  focusedCustomCameraId: string | null;

  setRenderGallery: (
    next:
      | GeneratedRenderItem[]
      | ((prev: GeneratedRenderItem[]) => GeneratedRenderItem[])
  ) => void;
  setRenderStyleId: (styleId: RenderStyleId) => void;
  setRenderSyncStates: (
    next:
      | Record<string, RenderSlotSyncState | undefined>
      | ((
          prev: Record<string, RenderSlotSyncState | undefined>
        ) => Record<string, RenderSlotSyncState | undefined>)
  ) => void;
  enqueueCustomCamera: (job: CustomRenderCameraJob) => void;
  removeCustomCamera: (id: string) => void;
  setFocusedCustomCameraId: (id: string | null) => void;
  clearCustomCameraQueue: () => void;
  resetRenderState: () => void;
}

export const useRenderStore = create<RenderStoreState>((set) => ({
  renderGallery: [],
  renderStyleId: 'modern_minimal',
  renderSyncStates: {},
  customCameraQueue: [],
  focusedCustomCameraId: null,

  setRenderGallery: (next) =>
    set((s) => ({
      renderGallery: typeof next === 'function' ? next(s.renderGallery) : next,
    })),
  setRenderStyleId: (renderStyleId) => set({ renderStyleId }),
  setRenderSyncStates: (next) =>
    set((s) => ({
      renderSyncStates: typeof next === 'function' ? next(s.renderSyncStates) : next,
    })),
  enqueueCustomCamera: (job) =>
    set((s) => ({
      customCameraQueue: [job, ...s.customCameraQueue],
      focusedCustomCameraId: job.id,
    })),
  removeCustomCamera: (id) =>
    set((s) => ({
      customCameraQueue: s.customCameraQueue.filter((c) => c.id !== id),
      focusedCustomCameraId: s.focusedCustomCameraId === id ? null : s.focusedCustomCameraId,
    })),
  setFocusedCustomCameraId: (focusedCustomCameraId) => set({ focusedCustomCameraId }),
  clearCustomCameraQueue: () => set({ customCameraQueue: [], focusedCustomCameraId: null }),
  resetRenderState: () =>
    set({
      renderGallery: [],
      renderSyncStates: {},
      customCameraQueue: [],
      focusedCustomCameraId: null,
    }),
}));
