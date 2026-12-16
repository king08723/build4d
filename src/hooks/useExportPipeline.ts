import { useCallback, useEffect, useRef, useState } from 'react';
import type { BimDocument, DesignProposal, ExportSheetId } from '../shared/bimSchema';
import { DEFAULT_DXF_OPTIONS, type DxfExportOptions, exportBimToDxf } from '../lib/dxfExporter';
import type { BoqReport } from '../lib/boqCalculator';
import { exportBoqToCsv, exportBoqToExcel } from '../lib/boqExcelExporter';
import type { Model3dExportActions } from '../components/Model3dWorkspace';
import type { RenderExportActions } from '../components/RenderWorkspace';
import type { UnifiedAuditResult } from '../lib/rules/unifiedAuditEngine';
import type { PreflightExportKind } from '../components/ExportPreflightDialog';

export const EXPORT_SHEET_META: { id: ExportSheetId; code: string; label: string }[] = [
  { id: 'original', code: 'A-01', label: '原图' },
  { id: 'demolition', code: 'A-02', label: '拆墙' },
  { id: 'construction', code: 'A-03', label: '新建' },
  { id: 'layout', code: 'A-04', label: '布置' },
  { id: 'mep', code: 'A-05', label: '水电' },
  { id: 'ceiling', code: 'A-06', label: '吊顶' },
  { id: 'lighting', code: 'A-07', label: '灯控' },
  { id: 'paving', code: 'A-08', label: '铺贴' },
];

export interface UseExportPipelineParams {
  doc: BimDocument;
  activeProposal: DesignProposal | null;
  finalizedProposal: DesignProposal | null;
  boqReport: BoqReport;
  unifiedAudit: UnifiedAuditResult;
  showToast: (msg: string) => void;
}

export function useExportPipeline({
  doc,
  activeProposal,
  finalizedProposal,
  boqReport,
  unifiedAudit,
  showToast,
}: UseExportPipelineParams) {
  const [dxfOptions, setDxfOptions] = useState<DxfExportOptions>(DEFAULT_DXF_OPTIONS);
  const [codeModalOpen, setCodeModalOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [preflightKind, setPreflightKind] = useState<PreflightExportKind | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  const model3dExportersRef = useRef<Model3dExportActions | null>(null);
  const handleRegisterModel3dExporters = useCallback((actions: Model3dExportActions | null) => {
    model3dExportersRef.current = actions;
  }, []);

  const renderExportersRef = useRef<RenderExportActions | null>(null);
  const handleRegisterRenderExporters = useCallback((actions: RenderExportActions | null) => {
    renderExportersRef.current = actions;
  }, []);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [exportMenuOpen]);

  const handleToggleDxfSheet = useCallback((sheetId: ExportSheetId) => {
    setDxfOptions((prev) => {
      const exists = prev.sheets.includes(sheetId);
      if (exists && prev.sheets.length <= 1) return prev;
      return {
        ...prev,
        sheets: exists ? prev.sheets.filter((s) => s !== sheetId) : [...prev.sheets, sheetId],
      };
    });
  }, []);

  const executeDownloadDxf = useCallback(() => {
    if (doc.base_structure.walls.length === 0) {
      showToast('请先上传并解析原始户型图（或绘制墙体），再导出 DXF 图纸');
      return;
    }
    const dxfContent = exportBimToDxf(doc, activeProposal, {
      ...dxfOptions,
      auditSummary: {
        redCount: unifiedAudit.redCount,
        yellowActiveCount: unifiedAudit.yellowCount,
        yellowWaivedCount: unifiedAudit.yellowWaivedCount,
      },
    });
    const blob = new Blob([dxfContent], { type: 'application/dxf;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement('a');
    a.href = url;
    a.download = `${doc.meta.project_name || 'floorplan'}_${activeProposal?.proposal_id || 'base'}_施工图.dxf`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${dxfOptions.sheets.length} 张施工级标准 DXF 图纸（已印制状态图签）`);
  }, [doc, activeProposal, dxfOptions, unifiedAudit, showToast]);

  const executeDownloadPdf = useCallback(async () => {
    if (doc.base_structure.walls.length === 0) {
      showToast('请先上传并解析原始户型图（或绘制墙体），再导出 PDF 施工图册');
      return;
    }
    try {
      const { downloadVectorConstructionPdf } = await import('../lib/pdfSheetExporter');
      const res = await downloadVectorConstructionPdf(doc, activeProposal, unifiedAudit, {
        sheets: dxfOptions.sheets,
        includeElevation: true,
        includeAuditChecklist: true,
      });
      showToast(`已导出 ${res.pageCount} 页矢量施工图册 PDF（${res.modeStamp}）`);
    } catch (err) {
      showToast(err instanceof Error ? `PDF 导出失败：${err.message}` : 'PDF 导出失败');
    }
  }, [doc, activeProposal, unifiedAudit, dxfOptions.sheets, showToast]);

  const handleDownloadDxf = useCallback(() => {
    if (doc.base_structure.walls.length === 0) {
      showToast('请先上传并解析原始户型图（或绘制墙体），再导出 DXF 图纸');
      return;
    }
    setPreflightKind('dxf');
  }, [doc.base_structure.walls.length, showToast]);

  const handleDownloadPdf = useCallback(() => {
    if (doc.base_structure.walls.length === 0) {
      showToast('请先上传并解析原始户型图（或绘制墙体），再导出 PDF 施工图册');
      return;
    }
    setPreflightKind('pdf');
  }, [doc.base_structure.walls.length, showToast]);

  const handleConfirmPreflightExport = useCallback(() => {
    if (preflightKind === 'pdf') {
      void executeDownloadPdf();
    } else if (preflightKind === 'dxf') {
      executeDownloadDxf();
    }
  }, [preflightKind, executeDownloadPdf, executeDownloadDxf]);

  const handleDownloadJson = useCallback(() => {
    const blob = new Blob([JSON.stringify(doc, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement('a');
    a.href = url;
    a.download = `${doc.meta.project_name || 'floorplan'}_2.5D_BIM.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('2.5D BIM JSON 数据契约已导出');
  }, [doc, showToast]);

  const handleDownloadBoqExcel = useCallback(() => {
    if (doc.base_structure.walls.length === 0 || !finalizedProposal) {
      showToast('请先在「2. AI 方案」中设为定案，再导出 Excel 工程算量表');
      return;
    }
    exportBoqToExcel(boqReport);
    showToast(`已导出定案方案「${finalizedProposal.proposal_name}」Excel 预算底表 (.xlsx)`);
  }, [doc.base_structure.walls.length, finalizedProposal, boqReport, showToast]);

  const handleDownloadBoqCsv = useCallback(() => {
    if (doc.base_structure.walls.length === 0 || !finalizedProposal) {
      showToast('请先在「2. AI 方案」中设为定案，再导出 CSV 工程量明细');
      return;
    }
    exportBoqToCsv(boqReport);
    showToast(`已导出定案方案「${finalizedProposal.proposal_name}」工程量明细 CSV`);
  }, [doc.base_structure.walls.length, finalizedProposal, boqReport, showToast]);

  return {
    dxfOptions,
    setDxfOptions,
    codeModalOpen,
    setCodeModalOpen,
    exportMenuOpen,
    setExportMenuOpen,
    exportMenuRef,
    model3dExportersRef,
    handleRegisterModel3dExporters,
    renderExportersRef,
    handleRegisterRenderExporters,
    handleToggleDxfSheet,
    handleDownloadDxf,
    handleDownloadPdf,
    preflightKind,
    setPreflightKind,
    handleConfirmPreflightExport,
    handleDownloadJson,
    handleDownloadBoqExcel,
    handleDownloadBoqCsv,
  };
}
