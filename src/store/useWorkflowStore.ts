import { create } from 'zustand';
import type { WorkflowStage } from '../shared/bimSchema';
import type { CvPreAnalysisResult } from '../lib/cvPreAnalyzer';
import type { RectificationStats } from '../lib/floorplanRectifier';

export type LeftDrawerTab = 'import' | 'ai' | 'audit' | 'layers';

function readInitialTheme(): 'light' | 'dark' {
  try {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('build4d_theme_v1');
      if (saved === 'dark' || saved === 'light') return saved;
    }
  } catch {
    // Ignore restricted storage
  }
  return 'light';
}

export interface WorkflowStoreState {
  stage: WorkflowStage;
  leftPanelOpen: boolean;
  rightPanelOpen: boolean;
  leftDrawerTab: LeftDrawerTab;
  appTheme: 'light' | 'dark';
  toastMessage: string | null;

  // Stage 1: Vision & Auto-preprocess state
  cvResult: CvPreAnalysisResult | null;
  rectifiedOverlayUrl: string | null;
  targetWidthMm: string;
  isParsing: boolean;
  parseProgress: string | null;
  parseError: string | null;
  rectificationStats: RectificationStats | null;

  // Stage 2: AI Spatial Planning state
  clientBrief: string;
  isGeneratingProposals: boolean;
  designProgress: string | null;
  designError: string | null;

  setStage: (stage: WorkflowStage) => void;
  setLeftPanelOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  setRightPanelOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  setLeftDrawerTab: (tab: LeftDrawerTab) => void;
  setAppTheme: (theme: 'light' | 'dark' | ((prev: 'light' | 'dark') => 'light' | 'dark')) => void;
  setToastMessage: (msg: string | null | ((prev: string | null) => string | null)) => void;

  setCvResult: (res: CvPreAnalysisResult | null) => void;
  setRectifiedOverlayUrl: (url: string | null) => void;
  setTargetWidthMm: (val: string) => void;
  setIsParsing: (v: boolean) => void;
  setParseProgress: (v: string | null) => void;
  setParseError: (v: string | null) => void;
  setRectificationStats: (stats: RectificationStats | null) => void;

  setClientBrief: (brief: string) => void;
  setIsGeneratingProposals: (v: boolean) => void;
  setDesignProgress: (v: string | null) => void;
  setDesignError: (v: string | null) => void;
}

export const useWorkflowStore = create<WorkflowStoreState>((set) => ({
  stage: 'base',
  leftPanelOpen: true,
  rightPanelOpen: false,
  leftDrawerTab: 'import',
  appTheme: readInitialTheme(),
  toastMessage: null,

  cvResult: null,
  rectifiedOverlayUrl: null,
  targetWidthMm: '',
  isParsing: false,
  parseProgress: null,
  parseError: null,
  rectificationStats: null,

  clientBrief:
    '三口之家改善居住，希望扩大客餐厅采光通透感，保留独立书房兼客卧，卫生间尽量实现干湿分离，并增加入户与卧室通顶收纳。',
  isGeneratingProposals: false,
  designProgress: null,
  designError: null,

  setStage: (stage) => set({ stage }),
  setLeftPanelOpen: (open) =>
    set((s) => ({ leftPanelOpen: typeof open === 'function' ? open(s.leftPanelOpen) : open })),
  setRightPanelOpen: (open) =>
    set((s) => ({ rightPanelOpen: typeof open === 'function' ? open(s.rightPanelOpen) : open })),
  setLeftDrawerTab: (leftDrawerTab) => set({ leftDrawerTab }),
  setAppTheme: (theme) =>
    set((s) => ({ appTheme: typeof theme === 'function' ? theme(s.appTheme) : theme })),
  setToastMessage: (msg) =>
    set((s) => ({ toastMessage: typeof msg === 'function' ? msg(s.toastMessage) : msg })),

  setCvResult: (cvResult) => set({ cvResult }),
  setRectifiedOverlayUrl: (rectifiedOverlayUrl) => set({ rectifiedOverlayUrl }),
  setTargetWidthMm: (targetWidthMm) => set({ targetWidthMm }),
  setIsParsing: (isParsing) => set({ isParsing }),
  setParseProgress: (parseProgress) => set({ parseProgress }),
  setParseError: (parseError) => set({ parseError }),
  setRectificationStats: (rectificationStats) => set({ rectificationStats }),

  setClientBrief: (clientBrief) => set({ clientBrief }),
  setIsGeneratingProposals: (isGeneratingProposals) => set({ isGeneratingProposals }),
  setDesignProgress: (designProgress) => set({ designProgress }),
  setDesignError: (designError) => set({ designError }),
}));
