import React, { useState } from 'react';
import { Check, Copy, Download, X } from 'lucide-react';
import type { BimDocument } from '../shared/bimSchema';
import { PYTHON_DXF_EXPORTER_PY, PYTHON_SCHEMA_PY } from '../lib/pythonReferenceExport';

interface CodeExportModalProps {
  open: boolean;
  onClose: () => void;
  document: BimDocument;
}

type ArtifactTab = 'json' | 'schema_py' | 'dxf_exporter_py';

export const CodeExportModal: React.FC<CodeExportModalProps> = ({ open, onClose, document }) => {
  const [tab, setTab] = useState<ArtifactTab>('json');
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const contentMap: Record<ArtifactTab, { filename: string; code: string }> = {
    json: {
      filename: `${document.meta.project_name || 'floorplan'}_bim.json`,
      code: JSON.stringify(document, null, 2),
    },
    schema_py: {
      filename: 'schema.py',
      code: PYTHON_SCHEMA_PY,
    },
    dxf_exporter_py: {
      filename: 'dxf_exporter.py',
      code: PYTHON_DXF_EXPORTER_PY,
    },
  };

  const active = contentMap[tab];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(active.code);
    } catch {
      const ta = window.document.createElement('textarea');
      ta.value = active.code;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      window.document.body.appendChild(ta);
      ta.select();
      window.document.execCommand('copy');
      window.document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    const blob = new Blob([active.code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement('a');
    a.href = url;
    a.download = active.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[2px] flex items-center justify-center p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[78vh] bg-white rounded-lg border border-slate-200/90 shadow-xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-11 px-4 border-b border-slate-200/80 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-xs font-semibold text-slate-900 whitespace-nowrap">数据与脚本</span>
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md">
              {(
                [
                  { id: 'json', label: 'BIM JSON' },
                  { id: 'schema_py', label: 'schema.py' },
                  { id: 'dxf_exporter_py', label: 'dxf_exporter.py' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    tab === item.id
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              title="复制代码"
              className="h-7 px-2.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? '已复制' : '复制'}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              title={`下载 ${active.filename}`}
              className="h-7 px-2.5 text-[11px] font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              下载
            </button>
            <button
              type="button"
              onClick={onClose}
              title="关闭"
              aria-label="关闭"
              className="w-7 h-7 flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <pre className="flex-1 overflow-auto p-4 bg-[#111317] text-slate-200 text-xs font-mono leading-relaxed">
          {active.code}
        </pre>
      </div>
    </div>
  );
};
