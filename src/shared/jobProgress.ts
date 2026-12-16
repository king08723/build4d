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
