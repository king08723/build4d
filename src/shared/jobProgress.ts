export type JobStageStatus = 'pending' | 'running' | 'completed' | 'skipped' | 'failed';

export interface JobStageSnapshot {
  id: string;
  label: string;
  status: JobStageStatus;
  detail?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  /** Lightweight <=640px preview data URL for intermediate pipeline artifacts */
  previewDataUrl?: string;
  previewLabel?: string;
}

export interface FloorplanQaRedlineResult {
  passed: boolean;
  issues: string[];
}

export interface FloorplanQaReport {
  attemptIndex: number;
  pixelCheck: {
    wallRecall: number;
    outlineDrift: number;
    tiltSymmetryScore: number;
    passed: boolean;
    reason?: string;
  };
  visionQa?: {
    overallScore: number;
    redlines: {
      structuralIntegrity: FloorplanQaRedlineResult;
      orthographic2d: FloorplanQaRedlineResult;
      ergonomicCommonSense: FloorplanQaRedlineResult;
      visualCleanliness: FloorplanQaRedlineResult;
    };
    correctionDirectivesEn: string[];
  };
  finalScore: number;
  passed: boolean;
  degradationApplied?: string[];
  durationMs: number;
}
