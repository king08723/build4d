import type { BimDocument, WorkflowStage } from '../shared/bimSchema';
import { normalizeBimDocument } from '../shared/bimNormalizer';
import type { BoqCalculationSettings } from './boqCalculator';

const WORKSPACE_CACHE_KEY = 'tugou_cad_dev_workspace_v1';

export interface WorkspaceCacheSnapshot {
  doc: BimDocument;
  stage: WorkflowStage;
  activeProposalId: string | null;
  finalizedProposalId?: string | null;
  boqSettings?: BoqCalculationSettings;
  boqUnitPriceOverrides?: Record<string, number>;
  savedAt: number;
}

export function loadWorkspaceCache(): WorkspaceCacheSnapshot | null {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WorkspaceCacheSnapshot;
    if (!parsed?.doc?.base_structure?.walls || !Array.isArray(parsed.doc.base_structure.walls)) {
      return null;
    }
    return {
      ...parsed,
      doc: normalizeBimDocument(parsed.doc),
    };
  } catch {
    return null;
  }
}

export function saveWorkspaceCache(snapshot: WorkspaceCacheSnapshot): void {
  try {
    window.localStorage.setItem(WORKSPACE_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore quota errors in restricted iframe storage
  }
}

export function clearWorkspaceCache(): void {
  try {
    window.localStorage.removeItem(WORKSPACE_CACHE_KEY);
  } catch {
    // Ignore storage errors
  }
}
