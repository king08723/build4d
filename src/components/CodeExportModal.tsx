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
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-6">
      <div className="w-full max-w-4xl h-[80vh] bg-white rounded-xl border border-slate-200 flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900">2.5D BIM 数据契约与里程碑 1 Python 工程脚本</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-2.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-4">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {(
              [
                { id: 'json', label: '2.5D BIM JSON（实时）' },
                { id: 'schema_py', label: 'schema.py (Pydantic)' },
                { id: 'dxf_exporter_py', label: 'dxf_exporter.py (ezdxf)' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  tab === item.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md flex items-center gap-1.5 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? '已复制' : '复制代码'}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              下载 {active.filename}
            </button>
          </div>
        </div>

        <pre className="flex-1 overflow-auto p-5 bg-[#0F172A] text-slate-200 text-xs font-mono leading-relaxed">
          {active.code}
        </pre>
      </div>
    </div>
  );
};
