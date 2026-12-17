import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Crosshair,
  Gauge,
  ShieldAlert,
  Sparkles,
  Wrench,
} from 'lucide-react';
import {
  polygonCentroid,
  type AutonomousAuditEntry,
  type BimDocument,
  type DesignProposal,
  type Point2D,
  type SelectedEntity,
  type SiteChecklistItem,
} from '../shared/bimSchema';
import type { BimIssue, BimQuickFix, BimVerifyAction } from '../lib/rules';
import { mergeSiteChecklistItems, readCurrentVerifyValue } from '../lib/triColorAuditActions';

export interface TriColorAuditPanelProps {
  document: BimDocument;
  proposal: DesignProposal | null;
  issues: BimIssue[];
  ruleChecklist: SiteChecklistItem[];
  onFocusIssue: (pt?: Point2D, entity?: SelectedEntity) => void;
  onExecuteQuickFix: (quickFix: BimQuickFix) => void;
  onVerifyMeasurement: (verifyAction: BimVerifyAction, measuredValue: number) => void;
  onToggleChecklistItem: (
    allRuleItems: SiteChecklistItem[],
    itemId: string,
    patch: { checked?: boolean; verifiedNote?: string }
  ) => void;
  onWaiveIssue?: (issue: BimIssue, reason: string) => void;
  onUnwaiveIssue?: (issueId: string) => void;
}

type AuditTab = 'red' | 'yellow' | 'blue';
type V2AuditBucket = 'hard_conflict' | 'tight_warning' | 'practical_compromise';

const V2_SCORE_AXES: Array<{
  key: 'feasibility' | 'ergonomics' | 'circulation' | 'storage_efficiency' | 'daylight_sightline';
  label: string;
}> = [
  { key: 'feasibility', label: '可行性' },
  { key: 'ergonomics', label: '人体工学' },
  { key: 'circulation', label: '动线连通' },
  { key: 'storage_efficiency', label: '收纳效率' },
  { key: 'daylight_sightline', label: '采光视线' },
];

export const TriColorAuditPanel: React.FC<TriColorAuditPanelProps> = ({
  document,
  proposal,
  issues,
  ruleChecklist,
  onFocusIssue,
  onExecuteQuickFix,
  onVerifyMeasurement,
  onToggleChecklistItem,
  onWaiveIssue,
  onUnwaiveIssue,
}) => {
  const redIssues = useMemo(() => issues.filter((i) => i.severity === 'red'), [issues]);
  const yellowIssues = useMemo(
    () => issues.filter((i) => i.severity === 'yellow' && !i.waived),
    [issues]
  );
  const waivedYellowIssues = useMemo(
    () => issues.filter((i) => i.severity === 'yellow' && i.waived),
    [issues]
  );
  const mergedChecklist = useMemo(
    () => mergeSiteChecklistItems(ruleChecklist, proposal?.site_checklist || []),
    [ruleChecklist, proposal?.site_checklist]
  );

  const uncheckedBlueCount = useMemo(
    () => mergedChecklist.filter((c) => !c.checked).length,
    [mergedChecklist]
  );

  const [activeTab, setActiveTab] = useState<AuditTab>(() =>
    redIssues.length > 0 ? 'red' : yellowIssues.length > 0 ? 'yellow' : 'blue'
  );
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [waiveTargetId, setWaiveTargetId] = useState<string | null>(null);
  const [waiveReasonDraft, setWaiveReasonDraft] = useState<string>('');
  const [v2Bucket, setV2Bucket] = useState<V2AuditBucket>('practical_compromise');

  const auditReport = proposal?.audit_report;

  // Clear stale inline draft inputs whenever active proposal changes
  useEffect(() => {
    setDraftValues({});
    setNoteDrafts({});
    setWaiveTargetId(null);
    setWaiveReasonDraft('');
    if (proposal?.audit_report) {
      if (proposal.audit_report.hard_conflicts.length > 0) {
        setV2Bucket('hard_conflict');
      } else if (proposal.audit_report.tight_warnings.length > 0) {
        setV2Bucket('tight_warning');
      } else {
        setV2Bucket('practical_compromise');
      }
    }
  }, [proposal?.proposal_id, proposal?.audit_report]);

  const activeV2Entries: AutonomousAuditEntry[] = useMemo(() => {
    if (!auditReport) return [];
    if (v2Bucket === 'hard_conflict') return auditReport.hard_conflicts;
    if (v2Bucket === 'tight_warning') return auditReport.tight_warnings;
    return auditReport.practical_compromises;
  }, [auditReport, v2Bucket]);

  const focusChecklistItem = (item: SiteChecklistItem) => {
    if (item.relatedEntityId) {
      const postRoom = proposal?.post_rooms?.find((r) => r.id === item.relatedEntityId);
      if (postRoom && postRoom.polygon.length >= 3) {
        onFocusIssue(polygonCentroid(postRoom.polygon));
        return;
      }
      const baseRoom = document.base_structure.rooms.find((r) => r.id === item.relatedEntityId);
      if (baseRoom && baseRoom.polygon.length >= 3) {
        onFocusIssue(polygonCentroid(baseRoom.polygon), { kind: 'room', id: baseRoom.id });
        return;
      }
      const beam = document.base_structure.beams.find((b) => b.id === item.relatedEntityId);
      if (beam) {
        onFocusIssue(
          [(beam.start[0] + beam.end[0]) / 2, (beam.start[1] + beam.end[1]) / 2],
          { kind: 'beam', id: beam.id }
        );
        return;
      }
      const mep = document.base_structure.mep_nodes.find((m) => m.id === item.relatedEntityId);
      if (mep) {
        onFocusIssue(mep.center, { kind: 'mep', id: mep.id });
        return;
      }
    }
    if (item.roomName) {
      const matchedRoom =
        proposal?.post_rooms?.find((r) => r.label.includes(item.roomName!)) ||
        document.base_structure.rooms.find((r) => r.original_label.includes(item.roomName!));
      if (matchedRoom && matchedRoom.polygon.length >= 3) {
        onFocusIssue(polygonCentroid(matchedRoom.polygon));
      }
    }
  };

  const getDraftValue = (issueId: string, action: BimVerifyAction): string => {
    if (draftValues[issueId] !== undefined) return draftValues[issueId];
    return String(readCurrentVerifyValue(document, proposal, action));
  };

  return (
    <div className="space-y-2.5">
      {/* V2 Neuro-Symbolic 5-Axis Self-Score & 3-Tier Autonomous Solver Audit */}
      {auditReport && (
        <div
          className="rounded-md border p-2.5 space-y-2"
          style={{
            backgroundColor: 'var(--surface-card)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Gauge className="w-3.5 h-3.5 text-blue-600 shrink-0" />
              <span
                className="text-[11px] font-semibold truncate"
                style={{ color: 'var(--ink-primary)' }}
              >
                V2 神经符号自评
              </span>
              <span className="px-1 py-0.5 rounded bg-slate-100 font-mono text-[9px] text-slate-500">
                {auditReport.solver_elapsed_ms}ms
              </span>
            </div>
            <div className="flex items-baseline gap-0.5 shrink-0">
              <span
                className={`font-mono text-sm font-bold tabular-nums ${
                  auditReport.scores.overall >= 85
                    ? 'text-emerald-600'
                    : auditReport.scores.overall >= 70
                      ? 'text-amber-600'
                      : 'text-red-600'
                }`}
              >
                {auditReport.scores.overall}
              </span>
              <span className="text-[10px] font-mono text-slate-400">/100</span>
            </div>
          </div>

          {/* 5-Axis Compact Score Bars */}
          <div className="grid grid-cols-5 gap-1">
            {V2_SCORE_AXES.map((axis) => {
              const val = auditReport.scores[axis.key];
              const barColor =
                val >= 85 ? 'bg-emerald-500' : val >= 70 ? 'bg-amber-500' : 'bg-red-500';
              return (
                <div
                  key={axis.key}
                  className="rounded px-1 py-1 text-center"
                  style={{ backgroundColor: 'var(--surface-subtle)' }}
                >
                  <div className="text-[9px] text-slate-500 truncate">{axis.label}</div>
                  <div className="font-mono text-[10px] font-semibold tabular-nums text-slate-800">
                    {Math.round(val)}
                  </div>
                  <div className="mt-0.5 h-1 w-full rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${barColor}`}
                      style={{ width: `${Math.max(4, Math.min(100, val))}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* 3-Tier Solver Audit Bucket Switcher */}
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              onClick={() => setV2Bucket('hard_conflict')}
              className={`h-6 px-1 rounded text-[10px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                v2Bucket === 'hard_conflict'
                  ? 'bg-red-50 text-red-700 ring-1 ring-red-300'
                  : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
              }`}
            >
              <span>残余冲突</span>
              <span className="font-mono tabular-nums">{auditReport.hard_conflicts.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setV2Bucket('tight_warning')}
              className={`h-6 px-1 rounded text-[10px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                v2Bucket === 'tight_warning'
                  ? 'bg-amber-50 text-amber-700 ring-1 ring-amber-300'
                  : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
              }`}
            >
              <span>紧凑预警</span>
              <span className="font-mono tabular-nums">{auditReport.tight_warnings.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setV2Bucket('practical_compromise')}
              className={`h-6 px-1 rounded text-[10px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                v2Bucket === 'practical_compromise'
                  ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300'
                  : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Sparkles className="w-2.5 h-2.5 shrink-0" />
              <span>实用妥协</span>
              <span className="font-mono tabular-nums">
                {auditReport.practical_compromises.length}
              </span>
            </button>
          </div>

          {/* Active V2 Bucket Cards (Click to Focus Canvas) */}
          {activeV2Entries.length === 0 ? (
            <div className="py-1.5 px-2 rounded bg-slate-50 text-[10px] text-slate-500 text-center">
              {v2Bucket === 'hard_conflict'
                ? '四轨求解已实现零残余硬冲突'
                : v2Bucket === 'tight_warning'
                  ? '暂无紧凑通道预警'
                  : '全屋均以 Track A 舒适标准落位，无需实用妥协'}
            </div>
          ) : (
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
              {activeV2Entries.map((entry) => {
                const badgeClass =
                  entry.level === 'hard_conflict'
                    ? 'bg-red-100 text-red-700'
                    : entry.level === 'tight_warning'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-blue-100 text-blue-700';
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => onFocusIssue(entry.focus_point)}
                    className="w-full text-left p-2 rounded border hover:bg-slate-50 transition-colors cursor-pointer space-y-1"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="text-[10px] font-semibold text-slate-800 truncate">
                          {entry.room_label || entry.room_id}
                        </span>
                        <span
                          className={`px-1 py-0.5 rounded font-mono text-[9px] font-semibold ${badgeClass}`}
                        >
                          Track {entry.winning_track}
                        </span>
                      </div>
                      <span className="font-mono text-[9px] text-slate-400 shrink-0 flex items-center gap-0.5">
                        <Crosshair className="w-2.5 h-2.5" />
                        {entry.rule_code}
                      </span>
                    </div>
                    <p className="text-[10px] leading-relaxed text-slate-600">{entry.summary_zh}</p>
                    {entry.actual_mm !== undefined && entry.standard_mm !== undefined && (
                      <div className="flex items-center justify-between font-mono text-[9px] tabular-nums text-slate-500">
                        <span>实测 {entry.actual_mm}mm</span>
                        <span>基准 {entry.standard_mm}mm</span>
                      </div>
                    )}
                    {entry.suggested_manual_fix_zh && (
                      <div className="text-[9px] text-slate-500 italic">
                        建议：{entry.suggested_manual_fix_zh}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Architectural Studio Tri-Color Segmented Tabs */}
      <div
        className="grid grid-cols-3 gap-1 p-1 rounded-md border"
        style={{
          backgroundColor: 'var(--surface-subtle)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <button
          type="button"
          onClick={() => setActiveTab('red')}
          className="h-8 px-1.5 rounded text-[11px] font-semibold flex items-center justify-center gap-1 transition-all cursor-pointer"
          style={{
            backgroundColor: activeTab === 'red' ? 'var(--card-red-bg)' : 'transparent',
            color: activeTab === 'red' ? 'var(--card-red)' : 'var(--ink-secondary)',
            boxShadow: activeTab === 'red' ? 'inset 0 0 0 1px var(--card-red)' : 'none',
          }}
        >
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
          <span>红牌</span>
          <span className="font-mono tabular-nums text-[10px]">({redIssues.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('yellow')}
          className="h-8 px-1.5 rounded text-[11px] font-semibold flex items-center justify-center gap-1 transition-all cursor-pointer"
          style={{
            backgroundColor: activeTab === 'yellow' ? 'var(--card-yellow-bg)' : 'transparent',
            color: activeTab === 'yellow' ? 'var(--card-yellow)' : 'var(--ink-secondary)',
            boxShadow: activeTab === 'yellow' ? 'inset 0 0 0 1px var(--card-yellow)' : 'none',
          }}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>黄牌</span>
          <span className="font-mono tabular-nums text-[10px]">({yellowIssues.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('blue')}
          className="h-8 px-1.5 rounded text-[11px] font-semibold flex items-center justify-center gap-1 transition-all cursor-pointer"
          style={{
            backgroundColor: activeTab === 'blue' ? 'var(--card-blue-bg)' : 'transparent',
            color: activeTab === 'blue' ? 'var(--card-blue)' : 'var(--ink-secondary)',
            boxShadow: activeTab === 'blue' ? 'inset 0 0 0 1px var(--card-blue)' : 'none',
          }}
        >
          <ClipboardCheck className="w-3.5 h-3.5 shrink-0" />
          <span>蓝牌</span>
          <span className="font-mono tabular-nums text-[10px]">
            ({uncheckedBlueCount}/{mergedChecklist.length})
          </span>
        </button>
      </div>

      {/* RED CARDS: Confirmed Hard Clashes */}
      {activeTab === 'red' && (
        <div className="space-y-2">
          {redIssues.length === 0 ? (
            <div
              className="p-3.5 rounded-md border text-center space-y-1"
              style={{
                backgroundColor: 'var(--status-pass-bg)',
                borderColor: 'var(--status-pass)',
                color: 'var(--status-pass)',
              }}
            >
              <CheckCircle2 className="w-5 h-5 mx-auto" />
              <div className="text-xs font-semibold">红牌确定性硬冲突已清零</div>
              <p className="text-[11px] opacity-85 leading-relaxed">
                承重红线、门扇开启、门套线、背板插座与高差卡门校验均已通过。
              </p>
            </div>
          ) : (
            redIssues.map((issue) => {
              const altAction =
                issue.quickFix?.payload &&
                typeof issue.quickFix.payload.alternativeAction === 'string'
                  ? issue.quickFix.payload.alternativeAction
                  : null;
              return (
                <div
                  key={issue.id}
                  className="rounded-md border overflow-hidden transition-colors"
                  style={{
                    backgroundColor: 'var(--surface-card)',
                    borderColor: 'rgba(200, 75, 49, 0.38)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onFocusIssue(issue.focusPoint, issue.entity)}
                    className="w-full text-left p-2.5 space-y-1 cursor-pointer hover:opacity-90"
                    style={{ backgroundColor: 'var(--card-red-bg)' }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className="text-xs font-semibold leading-snug"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {issue.title}
                      </span>
                      <span
                        className="shrink-0 px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold"
                        style={{
                          backgroundColor: 'var(--card-red)',
                          color: '#FFFFFF',
                        }}
                      >
                        {issue.ruleCode}
                      </span>
                    </div>
                    <p
                      className="text-[11px] leading-relaxed"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {issue.detail}
                    </p>
                    {issue.dimensionLine && (
                      <div
                        className="flex items-center justify-between pt-1 font-mono text-[10px] tabular-nums"
                        style={{ color: 'var(--card-red)' }}
                      >
                        <span>实测 {issue.dimensionLine.actualMm}mm</span>
                        <span>规范基准 {issue.dimensionLine.requiredMm}mm</span>
                      </div>
                    )}
                    {issue.waiverInvalidatedReason === 'escalated_to_red' && (
                      <div
                        className="mt-1 px-2 py-1 rounded text-[10px] font-medium"
                        style={{
                          backgroundColor: 'rgba(200, 75, 49, 0.14)',
                          color: 'var(--card-red)',
                        }}
                      >
                        原黄牌豁免因后续变更升级为红牌硬冲突已自动失效
                      </div>
                    )}
                  </button>

                  <div
                    className="px-2.5 py-2 border-t flex flex-wrap items-center gap-1.5"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    {issue.focusPoint && (
                      <button
                        type="button"
                        onClick={() => onFocusIssue(issue.focusPoint, issue.entity)}
                        className="h-6 px-2 rounded border text-[10px] font-medium inline-flex items-center gap-1 cursor-pointer"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        <Crosshair className="w-3 h-3" />
                        定位
                      </button>
                    )}
                    {issue.quickFix && (
                      <button
                        type="button"
                        onClick={() => onExecuteQuickFix(issue.quickFix!)}
                        className="h-6 px-2.5 rounded text-[10px] font-semibold inline-flex items-center gap-1 text-white cursor-pointer hover:opacity-90"
                        style={{ backgroundColor: 'var(--card-red)' }}
                      >
                        <Wrench className="w-3 h-3" />
                        {issue.quickFix.label}
                      </button>
                    )}
                    {altAction === 'flip_opening_swing' && issue.quickFix && (
                      <button
                        type="button"
                        onClick={() =>
                          onExecuteQuickFix({
                            label: '反转开门方向',
                            actionType: 'flip_opening_swing',
                            payload: issue.quickFix!.payload,
                          })
                        }
                        className="h-6 px-2 rounded border text-[10px] font-medium cursor-pointer"
                        style={{
                          borderColor: 'var(--card-red)',
                          color: 'var(--card-red)',
                        }}
                      >
                        仅反转开门
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* YELLOW CARDS: Default-Value Warnings with Inline Measured-Value Verification */}
      {activeTab === 'yellow' && (
        <div className="space-y-2">
          {yellowIssues.length === 0 && waivedYellowIssues.length === 0 ? (
            <div
              className="p-3.5 rounded-md border text-center space-y-1"
              style={{
                backgroundColor: 'var(--status-pass-bg)',
                borderColor: 'var(--status-pass)',
                color: 'var(--status-pass)',
              }}
            >
              <CheckCircle2 className="w-5 h-5 mx-auto" />
              <div className="text-xs font-semibold">暂无黄牌默认值预警</div>
              <p className="text-[11px] opacity-85">所有涉及国标默认值的竖向与净距边界均安全。</p>
            </div>
          ) : (
            <>
              {yellowIssues.length === 0 && waivedYellowIssues.length > 0 && (
                <div
                  className="p-2.5 rounded-md border text-center text-[11px] font-medium"
                  style={{
                    backgroundColor: 'var(--status-pass-bg)',
                    borderColor: 'var(--status-pass)',
                    color: 'var(--status-pass)',
                  }}
                >
                  当前活跃黄牌已清零（已豁免 {waivedYellowIssues.length} 项）
                </div>
              )}
              {yellowIssues.map((issue) => (
                <div
                  key={issue.id}
                  className="rounded-md border overflow-hidden"
                  style={{
                    backgroundColor: 'var(--surface-card)',
                    borderColor: 'rgba(197, 123, 39, 0.42)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onFocusIssue(issue.focusPoint, issue.entity)}
                    className="w-full text-left p-2.5 space-y-1 cursor-pointer"
                    style={{ backgroundColor: 'var(--card-yellow-bg)' }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className="text-xs font-semibold leading-snug"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {issue.title}
                      </span>
                      <span
                        className="shrink-0 px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold"
                        style={{ backgroundColor: 'var(--card-yellow)', color: '#FFFFFF' }}
                      >
                        {issue.ruleCode}
                      </span>
                    </div>
                    <p
                      className="text-[11px] leading-relaxed"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {issue.detail}
                    </p>
                    {issue.waiverInvalidatedReason === 'metric_worsened' && (
                      <div
                        className="mt-1 px-2 py-1 rounded text-[10px] font-medium"
                        style={{
                          backgroundColor: 'rgba(200, 75, 49, 0.14)',
                          color: 'var(--card-red)',
                        }}
                      >
                        原豁免记录因后续编辑导致冲突数值恶化已自动失效，请重新核实
                      </div>
                    )}
                  </button>

                  {/* Inline Measured-Value Verification Bar */}
                  {issue.verifyAction && (
                    <div
                      className="px-2.5 py-2 border-t space-y-1.5"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <div
                        className="text-[10px] font-medium flex items-center justify-between"
                        style={{ color: 'var(--card-yellow)' }}
                      >
                        <span>{issue.verifyAction.label}</span>
                        <span className="font-mono">estimated → verified</span>
                      </div>
                      {issue.verifyAction.targetType === 'mep_node' ? (
                        <div className="flex items-center justify-end">
                          <button
                            type="button"
                            onClick={() => onVerifyMeasurement(issue.verifyAction!, 0)}
                            className="h-7 px-2.5 rounded text-[11px] font-semibold text-white shrink-0 cursor-pointer hover:opacity-90"
                            style={{ backgroundColor: 'var(--card-yellow)' }}
                          >
                            确认现场位置已核实并重算
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            value={getDraftValue(issue.id, issue.verifyAction)}
                            onChange={(e) =>
                              setDraftValues((prev) => ({ ...prev, [issue.id]: e.target.value }))
                            }
                            aria-label={issue.verifyAction.label}
                            className="flex-1 min-w-0 h-7 px-2 rounded border font-mono text-xs tabular-nums focus:outline-none"
                            style={{
                              backgroundColor: 'var(--surface-paper)',
                              borderColor: 'var(--border-hairline)',
                              color: 'var(--ink-primary)',
                            }}
                          />
                          <span className="text-[10px] font-mono text-slate-400">mm</span>
                          <button
                            type="button"
                            onClick={() => {
                              const rawStr = getDraftValue(issue.id, issue.verifyAction!).trim();
                              if (!rawStr) return;
                              const raw = Number(rawStr);
                              if (Number.isFinite(raw)) {
                                onVerifyMeasurement(issue.verifyAction!, raw);
                                setDraftValues((prev) => {
                                  if (!(issue.id in prev)) return prev;
                                  const next = { ...prev };
                                  delete next[issue.id];
                                  return next;
                                });
                              }
                            }}
                            className="h-7 px-2.5 rounded text-[11px] font-semibold text-white shrink-0 cursor-pointer hover:opacity-90"
                            style={{ backgroundColor: 'var(--card-yellow)' }}
                          >
                            确认并重算
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* QuickFix + Hardened Yellow Waiver Row */}
                  {(issue.quickFix || onWaiveIssue) && (
                    <div
                      className="px-2.5 py-1.5 border-t space-y-1.5"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <div className="flex items-center justify-end gap-1.5">
                        {issue.quickFix && (
                          <button
                            type="button"
                            onClick={() => onExecuteQuickFix(issue.quickFix!)}
                            className="h-6 px-2.5 rounded border text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            style={{
                              borderColor: 'var(--card-yellow)',
                              color: 'var(--card-yellow)',
                              backgroundColor: 'var(--card-yellow-bg)',
                            }}
                          >
                            <Wrench className="w-3 h-3" />
                            {issue.quickFix.label}
                          </button>
                        )}
                        {onWaiveIssue && waiveTargetId !== issue.id && (
                          <button
                            type="button"
                            onClick={() => {
                              setWaiveTargetId(issue.id);
                              setWaiveReasonDraft('');
                            }}
                            className="h-6 px-2 rounded border text-[10px] font-medium cursor-pointer hover:opacity-85"
                            style={{
                              borderColor: 'var(--border-hairline)',
                              color: 'var(--ink-secondary)',
                              backgroundColor: 'var(--surface-paper)',
                            }}
                          >
                            豁免警告
                          </button>
                        )}
                      </div>

                      {onWaiveIssue && waiveTargetId === issue.id && (
                        <div className="flex items-center gap-1.5 pt-0.5">
                          <input
                            type="text"
                            value={waiveReasonDraft}
                            onChange={(e) => setWaiveReasonDraft(e.target.value)}
                            placeholder="填写豁免原因（选填，恶化或升红自动失效）"
                            className="flex-1 min-w-0 h-7 px-2 rounded border text-[11px] focus:outline-none"
                            style={{
                              backgroundColor: 'var(--surface-paper)',
                              borderColor: 'var(--border-hairline)',
                              color: 'var(--ink-primary)',
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              onWaiveIssue(issue, waiveReasonDraft);
                              setWaiveTargetId(null);
                              setWaiveReasonDraft('');
                            }}
                            className="h-7 px-2 rounded text-[11px] font-semibold text-white shrink-0 cursor-pointer"
                            style={{ backgroundColor: 'var(--card-yellow)' }}
                          >
                            确认豁免
                          </button>
                          <button
                            type="button"
                            onClick={() => setWaiveTargetId(null)}
                            className="h-7 px-2 rounded border text-[11px] shrink-0 cursor-pointer"
                            style={{
                              borderColor: 'var(--border-hairline)',
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {waivedYellowIssues.length > 0 && (
                <div className="pt-1 space-y-1.5">
                  <div
                    className="text-[10px] font-semibold uppercase tracking-wide"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    已豁免黄牌 ({waivedYellowIssues.length})
                  </div>
                  {waivedYellowIssues.map((issue) => (
                    <div
                      key={issue.id}
                      className="rounded-md border px-2.5 py-2 flex items-start justify-between gap-2 opacity-80"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => onFocusIssue(issue.focusPoint, issue.entity)}
                        className="flex-1 text-left space-y-0.5 cursor-pointer"
                      >
                        <div className="text-[11px] font-medium line-through" style={{ color: 'var(--ink-secondary)' }}>
                          {issue.title}
                        </div>
                        {issue.waiveReason && (
                          <div className="text-[10px]" style={{ color: 'var(--ink-secondary)' }}>
                            豁免说明：{issue.waiveReason}
                          </div>
                        )}
                      </button>
                      {onUnwaiveIssue && (
                        <button
                          type="button"
                          onClick={() => onUnwaiveIssue(issue.id)}
                          className="h-6 px-2 rounded border text-[10px] shrink-0 cursor-pointer hover:opacity-85"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--ink-primary)',
                            backgroundColor: 'var(--surface-card)',
                          }}
                        >
                          撤销豁免
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* BLUE CARDS: Interactive On-Site Pre-Construction Checklist */}
      {activeTab === 'blue' && (
        <div className="space-y-2">
          <div
            className="px-2.5 py-2 rounded-md border text-[11px] leading-relaxed"
            style={{
              backgroundColor: 'var(--card-blue-bg)',
              borderColor: 'rgba(30, 77, 92, 0.25)',
              color: 'var(--card-blue)',
            }}
          >
            当前共有 <strong>{uncheckedBlueCount}</strong> 项待复核的现场隐蔽项，请在开工放线前逐项核实并勾选确认。
          </div>

          {mergedChecklist.length === 0 ? (
            <div className="p-3 rounded-md border text-center text-xs text-slate-500">
              当前暂无待核对的现场隐蔽项
            </div>
          ) : (
            mergedChecklist.map((item) => {
              const noteVal =
                noteDrafts[item.id] !== undefined ? noteDrafts[item.id] : item.verifiedNote || '';
              return (
                <div
                  key={item.id}
                  className="p-2.5 rounded-md border space-y-1.5 transition-colors"
                  style={{
                    backgroundColor: item.checked ? 'var(--surface-subtle)' : 'var(--surface-card)',
                    borderColor: item.checked
                      ? 'var(--border-hairline)'
                      : 'rgba(30, 77, 92, 0.3)',
                  }}
                >
                  <div className="flex items-start gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onToggleChecklistItem(ruleChecklist, item.id, {
                          checked: !item.checked,
                          verifiedNote: noteVal.trim() || undefined,
                        })
                      }
                      aria-label={`标记核对项：${item.title}`}
                      className="mt-0.5 w-4 h-4 rounded-xs border flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                      style={{
                        backgroundColor: item.checked ? 'var(--status-pass)' : 'var(--surface-card)',
                        borderColor: item.checked ? 'var(--status-pass)' : 'var(--card-blue)',
                        color: '#FFFFFF',
                      }}
                    >
                      {item.checked && <Check className="w-3 h-3" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => focusChecklistItem(item)}
                      className="min-w-0 flex-1 space-y-0.5 text-left cursor-pointer hover:opacity-85"
                      title="点击定位对应空间"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className={`text-xs font-semibold leading-snug ${
                            item.checked ? 'line-through opacity-60' : ''
                          }`}
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {item.roomName ? `[${item.roomName}] ` : ''}
                          {item.title}
                        </span>
                        <span
                          className="shrink-0 font-mono text-[9.5px] px-1 py-0.5 rounded"
                          style={{
                            backgroundColor: 'var(--card-blue-bg)',
                            color: 'var(--card-blue)',
                          }}
                        >
                          {item.ruleCode}
                        </span>
                      </div>
                      <p
                        className="text-[11px] leading-relaxed"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {item.instruction}
                      </p>
                    </button>
                  </div>

                  {/* Optional Measured Note Input */}
                  <div className="pl-6 flex items-center gap-1.5">
                    <input
                      type="text"
                      value={noteVal}
                      onChange={(e) =>
                        setNoteDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      onBlur={() => {
                        if (noteVal !== (item.verifiedNote || '')) {
                          onToggleChecklistItem(ruleChecklist, item.id, {
                            verifiedNote: noteVal.trim() || undefined,
                          });
                        }
                      }}
                      placeholder="选填现场实测备注（如：东墙距门800mm）"
                      className="flex-1 min-w-0 h-6 px-2 rounded border text-[11px] focus:outline-none"
                      style={{
                        backgroundColor: 'var(--surface-paper)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-primary)',
                      }}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};

export default TriColorAuditPanel;
