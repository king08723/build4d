import React, { useEffect, useState } from 'react';
import {
  Check,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  Pencil,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type { ProjectSummary } from '../shared/modelConfig';

interface ProjectsModalProps {
  open: boolean;
  projects: ProjectSummary[];
  activeProjectId: string | null;
  hasCurrentWalls: boolean;
  storageUsedBytes: number;
  storageQuotaBytes: number;
  loadingProjectId: string | null;
  onClose: () => void;
  onSelectProject: (projectId: string) => void;
  onCreateBlankProject: () => void;
  onSaveCurrentAsProject: () => void;
  onRenameProject: (projectId: string, nextName: string) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
}

function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const ProjectsModal: React.FC<ProjectsModalProps> = ({
  open,
  projects,
  activeProjectId,
  hasCurrentWalls,
  storageUsedBytes,
  storageQuotaBytes,
  loadingProjectId,
  onClose,
  onSelectProject,
  onCreateBlankProject,
  onSaveCurrentAsProject,
  onRenameProject,
  onDeleteProject,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setEditingId(null);
      setConfirmDeleteId(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const usageRatio = storageQuotaBytes > 0 ? Math.min(1, storageUsedBytes / storageQuotaBytes) : 0;
  const usagePercent = Math.round(usageRatio * 100);

  const commitRename = async (projectId: string) => {
    const trimmed = editingName.trim();
    if (!trimmed) {
      setEditingId(null);
      return;
    }
    setBusyId(projectId);
    try {
      await onRenameProject(projectId, trimmed);
      setEditingId(null);
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async (projectId: string) => {
    setBusyId(projectId);
    try {
      await onDeleteProject(projectId);
      setConfirmDeleteId(null);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/55 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="我的云端工程档案"
        className="w-full max-w-[440px] h-full border-l flex flex-col"
        style={{
          backgroundColor: 'var(--app-surface)',
          borderColor: 'var(--app-border-strong)',
          boxShadow: '-24px 0 60px -20px rgba(15, 23, 42, 0.35)',
        }}
      >
        {/* Drawer Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--app-border)' }}
        >
          <div className="min-w-0">
            <span className="font-mono text-[10px] tracking-[0.16em] uppercase text-blue-600">
              ARCHIVE · 云端工程库
            </span>
            <h2 className="font-editorial text-base font-semibold truncate" style={{ color: 'var(--app-ink)' }}>
              我的项目与 2K 图库
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭项目抽屉"
            className="w-7 h-7 rounded-xs border flex items-center justify-center cursor-pointer hover:bg-slate-100"
            style={{ borderColor: 'var(--app-border)', color: 'var(--app-ink-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Storage Quota Ruler */}
        <div
          className="px-5 py-3.5 border-b shrink-0 space-y-2.5"
          style={{
            borderColor: 'var(--app-border)',
            backgroundColor: 'var(--app-surface-subtle)',
          }}
        >
          <div className="flex items-center justify-between text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--app-ink-secondary)' }}>
              <HardDrive className="w-3.5 h-3.5 text-blue-600" />
              个人云端效果图空间
            </span>
            <span className="font-mono tabular-nums" style={{ color: 'var(--app-ink-muted)' }}>
              {formatMb(storageUsedBytes)} / {formatMb(storageQuotaBytes)} MB ({usagePercent}%)
            </span>
          </div>

          <div
            className="relative h-2 rounded-xs overflow-hidden border"
            style={{
              borderColor: 'var(--app-border)',
              backgroundColor: 'var(--app-surface)',
            }}
          >
            <div
              className={`h-full transition-all duration-300 ${
                usagePercent >= 90 ? 'bg-amber-500' : 'bg-blue-600'
              }`}
              style={{ width: `${usagePercent}%` }}
            />
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                onCreateBlankProject();
                onClose();
              }}
              className="h-8 px-2.5 rounded-xs border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer hover:border-blue-600"
              style={{
                borderColor: 'var(--app-border-strong)',
                backgroundColor: 'var(--app-surface)',
                color: 'var(--app-ink)',
              }}
            >
              <Plus className="w-3.5 h-3.5 text-blue-600" />
              新建空白项目
            </button>

            <button
              type="button"
              disabled={!hasCurrentWalls}
              onClick={onSaveCurrentAsProject}
              title={hasCurrentWalls ? '将当前画布另存为独立云端项目' : '当前画布暂无户型结构'}
              className="h-8 px-2.5 rounded-xs bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {activeProjectId ? <FolderPlus className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
              {activeProjectId ? '另存为新项目' : '保存当前画布'}
            </button>
          </div>
        </div>

        {/* Project List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {projects.length === 0 ? (
            <div
              className="mt-8 p-6 rounded-xs border border-dashed text-center space-y-2"
              style={{ borderColor: 'var(--app-border-strong)' }}
            >
              <FolderOpen className="w-7 h-7 mx-auto" style={{ color: 'var(--app-ink-faint)' }} />
              <div className="text-xs font-medium" style={{ color: 'var(--app-ink-secondary)' }}>
                暂无云端存档项目
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--app-ink-muted)' }}>
                完成户型识别后会自动创建云端项目，或者载入样例后点击上方「保存当前画布」。
              </p>
            </div>
          ) : (
            projects.map((proj, index) => {
              const isActive = proj.id === activeProjectId;
              const isLoading = loadingProjectId === proj.id;
              const isBusy = busyId === proj.id;
              const isEditing = editingId === proj.id;
              const isConfirmDelete = confirmDeleteId === proj.id;

              return (
                <div
                  key={proj.id}
                  className={`p-3.5 rounded-xs border transition-colors ${
                    isActive ? 'border-blue-600 ring-1 ring-blue-600/25' : ''
                  }`}
                  style={{
                    borderColor: isActive ? undefined : 'var(--app-border-strong)',
                    backgroundColor: isActive ? 'var(--app-surface)' : 'var(--app-surface-subtle)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-blue-600">
                          PRJ-{String(index + 1).padStart(2, '0')}
                        </span>
                        {isActive && (
                          <span className="px-1.5 py-0.5 rounded-xs bg-blue-600/12 text-blue-600 font-mono text-[9px] uppercase">
                            当前打开
                          </span>
                        )}
                      </div>

                      {isEditing ? (
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <input
                            type="text"
                            autoFocus
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void commitRename(proj.id);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            className="flex-1 h-7 px-2 text-xs rounded-xs border outline-none focus:border-blue-600"
                            style={{
                              borderColor: 'var(--app-border-strong)',
                              backgroundColor: 'var(--app-surface)',
                              color: 'var(--app-ink)',
                            }}
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void commitRename(proj.id)}
                            className="h-7 px-2 rounded-xs bg-blue-600 text-white text-[11px] flex items-center cursor-pointer"
                          >
                            <Check className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isLoading}
                          onClick={() => onSelectProject(proj.id)}
                          className="mt-1 text-left w-full group cursor-pointer"
                        >
                          <div
                            className="text-sm font-semibold truncate group-hover:text-blue-600 transition-colors"
                            style={{ color: 'var(--app-ink)' }}
                          >
                            {proj.name}
                          </div>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(proj.id);
                          setEditingName(proj.name);
                          setConfirmDeleteId(null);
                        }}
                        title="重命名项目"
                        className="w-7 h-7 rounded-xs border flex items-center justify-center cursor-pointer hover:border-blue-600"
                        style={{
                          borderColor: 'var(--app-border)',
                          color: 'var(--app-ink-muted)',
                        }}
                      >
                        <Pencil className="w-3 h-3" />
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setConfirmDeleteId(isConfirmDelete ? null : proj.id)
                        }
                        title="删除项目"
                        className="w-7 h-7 rounded-xs border flex items-center justify-center cursor-pointer hover:border-red-500 hover:text-red-500"
                        style={{
                          borderColor: 'var(--app-border)',
                          color: 'var(--app-ink-muted)',
                        }}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {/* Specs Strip */}
                  <div
                    className="mt-2.5 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums"
                    style={{ color: 'var(--app-ink-muted)' }}
                  >
                    <span>
                      {proj.usableAreaM2 > 0 ? `${proj.usableAreaM2.toFixed(1)}m²` : '--'} ·{' '}
                      {proj.wallCount}墙 · {proj.proposalCount}方案 · {proj.renderCount}图
                    </span>
                    <span>{formatRelativeTime(proj.updatedAt)}</span>
                  </div>

                  {isConfirmDelete && (
                    <div className="mt-2.5 pt-2.5 border-t border-red-500/30 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-red-500">
                        将同时删除该项目下全部 2K 效果图
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="h-6 px-2 rounded-xs border text-[11px] cursor-pointer"
                          style={{
                            borderColor: 'var(--app-border)',
                            color: 'var(--app-ink-muted)',
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleConfirmDelete(proj.id)}
                          className="h-6 px-2.5 rounded-xs bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium cursor-pointer flex items-center gap-1"
                        >
                          {isBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                          确认删除
                        </button>
                      </div>
                    </div>
                  )}

                  {!isActive && !isConfirmDelete && !isEditing && (
                    <button
                      type="button"
                      disabled={isLoading}
                      onClick={() => onSelectProject(proj.id)}
                      className="mt-2.5 w-full h-7 rounded-xs border text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer hover:border-blue-600 hover:text-blue-600 transition-colors"
                      style={{
                        borderColor: 'var(--app-border-strong)',
                        backgroundColor: 'var(--app-surface)',
                        color: 'var(--app-ink-secondary)',
                      }}
                    >
                      {isLoading ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          载入工程与图库中...
                        </>
                      ) : (
                        '打开此项目'
                      )}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
};
