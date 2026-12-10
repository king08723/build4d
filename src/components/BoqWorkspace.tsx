import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import {
  BOQ_CATEGORIES,
  type BoqCategoryId,
  type BoqReport,
} from '../lib/boqCalculator';

interface BoqWorkspaceProps {
  hasFloorplan: boolean;
  hasFinalizedProposal: boolean;
  report: BoqReport;
  unitPriceOverrides: Record<string, number>;
  isConstructionStale?: boolean;
  hasDeepConstructionPlans: boolean;
  paramsOpen?: boolean;
  onToggleParams?: () => void;
  onUpdateUnitPrice: (itemId: string, price: number | null) => void;
  onSyncConstructionPlans: () => void;
  onDownloadCsv: () => void;
  onGoToBaseStage: () => void;
  onGoToDesignStage: () => void;
  onLoadSample88?: () => void;
}

type BoqTab = 'boq' | 'rooms';

const CATEGORY_COLORS: Record<BoqCategoryId, string> = {
  demolition_masonry: '#2563EB',
  wall_ceiling_finish: '#0F766E',
  floor_waterproof: '#4F46E5',
  custom_millwork: '#D97706',
  mep_lighting: '#64748B',
};

const FLOOR_KIND_LABELS: Record<'public_tile' | 'wood_floor' | 'wet_tile', string> = {
  public_tile: '公区瓷砖',
  wood_floor: '卧室地板',
  wet_tile: '厨卫防滑砖',
};

function formatCurrency(val: number): string {
  return `¥${Math.round(val).toLocaleString('zh-CN')}`;
}

function formatQty(val: number, unit: string): string {
  if (unit === '樘' || unit === '套' || unit === '位' || unit === '盏' || unit === '块') {
    return String(Math.round(val));
  }
  return val.toFixed(2);
}

export const BoqWorkspace: React.FC<BoqWorkspaceProps> = ({
  hasFloorplan,
  hasFinalizedProposal,
  report,
  unitPriceOverrides,
  isConstructionStale,
  hasDeepConstructionPlans,
  paramsOpen = false,
  onToggleParams,
  onUpdateUnitPrice,
  onSyncConstructionPlans,
  onDownloadCsv,
  onGoToBaseStage,
  onGoToDesignStage,
  onLoadSample88,
}) => {
  const [activeTab, setActiveTab] = useState<BoqTab>('boq');
  const [categoryFilter, setCategoryFilter] = useState<BoqCategoryId | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showWallDetails, setShowWallDetails] = useState(true);
  const [showCabinetDetails, setShowCabinetDetails] = useState(true);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return report.items.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.spec.toLowerCase().includes(q) ||
        item.formula.toLowerCase().includes(q) ||
        item.sourceTag.toLowerCase().includes(q)
      );
    });
  }, [report.items, categoryFilter, searchQuery]);

  const groupedItems = useMemo(() => {
    return BOQ_CATEGORIES.map((cat) => {
      const rows = filteredItems.filter((it) => it.category === cat.id);
      const subtotal = rows.reduce((s, r) => s + r.subtotal, 0);
      return { meta: cat, rows, subtotal };
    }).filter((g) => g.rows.length > 0);
  }, [filteredItems]);

  if (!hasFloorplan || !hasFinalizedProposal) {
    return (
      <main className="flex-1 min-w-0 h-full overflow-y-auto bg-[#F8F9FB] flex items-center justify-center p-8">
        <div className="max-w-sm w-full bg-white border border-slate-200/80 rounded-lg p-6 text-center space-y-4">
          <div className="w-9 h-9 mx-auto rounded-md bg-slate-100 text-slate-600 flex items-center justify-center">
            <FileSpreadsheet className="w-4 h-4" />
          </div>
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900">
              {!hasFloorplan ? '暂无户型模型' : '尚未确定定案方案'}
            </h2>
            <p className="text-xs text-slate-500">
              {!hasFloorplan ? '导入户型并生成方案后自动算量' : '请先在「2. AI 方案」中设为定案'}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={!hasFloorplan ? onGoToBaseStage : onGoToDesignStage}
              className="h-8 px-3.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {!hasFloorplan ? '前往底图' : '前往方案'}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            {!hasFloorplan && onLoadSample88 && (
              <button
                type="button"
                onClick={onLoadSample88}
                className="h-8 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap cursor-pointer"
              >
                载入样板
              </button>
            )}
          </div>
        </div>
      </main>
    );
  }

  const { metrics } = report;

  return (
    <main className="flex-1 min-w-0 h-full overflow-y-auto bg-[#F8F9FB]">
      <div className="max-w-[1360px] mx-auto px-6 py-4 space-y-4">
        {/* Compact Context & Scheme Ribbon */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200/80">
          <div className="flex flex-wrap items-center gap-2 min-w-0 text-xs">
            {onToggleParams && (
              <button
                type="button"
                onClick={onToggleParams}
                title="算量参数 ([)"
                className={`h-7 px-2.5 rounded-md border flex items-center gap-1.5 text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                  paramsOpen
                    ? 'bg-blue-600 border-blue-600 text-white'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                参数
              </button>
            )}

            <div className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-white border border-slate-200/80">
              <span className="px-1 py-px text-[9px] font-semibold tracking-wider text-emerald-800 bg-emerald-50 border border-emerald-600/50 rounded-xs shrink-0">
                已定案
              </span>
              <span className="font-semibold text-slate-900 truncate max-w-[200px]">
                {report.proposalName}
              </span>
            </div>

            <span className="font-mono tabular-nums text-[11px] text-slate-500 whitespace-nowrap">
              {metrics.usableAreaM2.toFixed(2)} m² · 净高 {metrics.netWallHeightM.toFixed(2)} m
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {report.proposalId && (!hasDeepConstructionPlans || isConstructionStale) && (
              <button
                type="button"
                onClick={onSyncConstructionPlans}
                className="h-7 px-2.5 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200/80 hover:bg-amber-100 rounded-md transition-colors flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                同步深化
              </button>
            )}
            <button
              type="button"
              onClick={onDownloadCsv}
              className="h-7 px-2.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors flex items-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <FileText className="w-3 h-3 text-slate-500" />
              导出 CSV
            </button>
          </div>
        </div>

        {/* Flat Hairline KPI Strip */}
        <section className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200/80 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200/80">
          <div className="px-4 py-3 space-y-0.5">
            <div className="text-[11px] text-slate-500">预估总造价</div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
              {formatCurrency(report.grandTotal)}
            </div>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums">
              ¥{report.costPerM2.toLocaleString('zh-CN')}/m² · 直接 {formatCurrency(report.directCost)}
            </div>
          </div>

          <div className="px-4 py-3 space-y-0.5">
            <div className="text-[11px] text-slate-500">拆改净量</div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
              {metrics.demolishWallAreaM2.toFixed(1)}
              <span className="text-xs font-normal text-slate-400 mx-1">/</span>
              {metrics.newWallNetAreaM2.toFixed(1)}
              <span className="text-xs font-normal text-slate-500 ml-1">m²</span>
            </div>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums">
              拆 {metrics.demolishWallLengthM.toFixed(1)}m · 扣洞 {metrics.newWallDeductedOpeningAreaM2.toFixed(1)}m²
            </div>
          </div>

          <div className="px-4 py-3 space-y-0.5">
            <div className="text-[11px] text-slate-500">乳胶漆 / 铺贴</div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
              {metrics.wallPaintNetAreaM2.toFixed(1)}
              <span className="text-xs font-normal text-slate-500 ml-1">m²</span>
            </div>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums">
              砖 {metrics.publicTileAreaM2.toFixed(1)} · 木 {metrics.bedroomWoodAreaM2.toFixed(1)} · 防水{' '}
              {metrics.waterproofTotalAreaM2.toFixed(1)}m²
            </div>
          </div>

          <div className="px-4 py-3 space-y-0.5">
            <div className="text-[11px] text-slate-500">定制与踢脚线</div>
            <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
              {metrics.kitchenCabinetLinearM.toFixed(1)}
              <span className="text-xs font-normal text-slate-400 ml-0.5 mr-2">m</span>
              {metrics.wardrobeProjectionAreaM2.toFixed(1)}
              <span className="text-xs font-normal text-slate-400 ml-0.5">m²</span>
            </div>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums">
              踢脚线 {metrics.skirtingTotalLengthM.toFixed(1)}m · 其他 {metrics.otherCustomCabinetAreaM2.toFixed(1)}m²
            </div>
          </div>
        </section>

        {/* Minimal Cost Distribution Bar */}
        {report.categoryTotals.length > 0 && report.directCost > 0 && (
          <div className="space-y-1.5">
            <div className="h-1.5 w-full rounded-full overflow-hidden flex bg-slate-200/70">
              {report.categoryTotals.map((ct) => (
                <div
                  key={ct.category}
                  style={{
                    width: `${Math.max(1.5, ct.sharePercent)}%`,
                    backgroundColor: CATEGORY_COLORS[ct.category],
                  }}
                  title={`${ct.label}: ${formatCurrency(ct.subtotal)} (${ct.sharePercent}%)`}
                />
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
              {report.categoryTotals.map((ct) => (
                <div key={ct.category} className="flex items-center gap-1.5 font-mono tabular-nums">
                  <span
                    className="w-2 h-2 rounded-xs shrink-0"
                    style={{ backgroundColor: CATEGORY_COLORS[ct.category] }}
                  />
                  <span className="font-sans text-slate-600">{ct.label}</span>
                  <span className="text-slate-900 font-medium">{formatCurrency(ct.subtotal)}</span>
                  <span className="text-slate-400">{ct.sharePercent.toFixed(0)}%</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* View Switcher & Filter Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="inline-flex items-center gap-0.5 p-0.5 bg-slate-200/70 rounded-md">
            <button
              type="button"
              onClick={() => setActiveTab('boq')}
              className={`h-7 px-3 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'boq'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              预算底表 ({report.items.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('rooms')}
              className={`h-7 px-3 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'rooms'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              房间明细 ({report.roomBreakdowns.length})
            </button>
          </div>

          {activeTab === 'boq' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-0.5 bg-white border border-slate-200/80 rounded-md p-0.5">
                <button
                  type="button"
                  onClick={() => setCategoryFilter('all')}
                  className={`h-6 px-2 text-[11px] rounded transition-colors whitespace-nowrap cursor-pointer ${
                    categoryFilter === 'all'
                      ? 'bg-blue-600 text-white font-medium'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  全部
                </button>
                {BOQ_CATEGORIES.map((cat) => {
                  const hasItems = report.items.some((i) => i.category === cat.id);
                  if (!hasItems) return null;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setCategoryFilter(cat.id)}
                      className={`h-6 px-2 text-[11px] rounded transition-colors whitespace-nowrap cursor-pointer ${
                        categoryFilter === cat.id
                          ? 'bg-blue-600 text-white font-medium'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {cat.shortLabel}
                    </button>
                  );
                })}
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="筛选项目..."
                  className="h-7 pl-7 pr-2.5 text-xs bg-white border border-slate-200/80 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 w-44"
                />
              </div>
            </div>
          )}
        </div>

        {/* TAB 1: BOQ Table */}
        {activeTab === 'boq' && (
          <section className="bg-white border border-slate-200/80 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200/80 text-[11px] font-medium text-slate-500">
                    <th className="py-2 px-3 w-12">序号</th>
                    <th className="py-2 px-3 min-w-[280px]">工程项目与计算式</th>
                    <th className="py-2 px-3 text-right whitespace-nowrap">净量</th>
                    <th className="py-2 px-3 text-right whitespace-nowrap">损耗</th>
                    <th className="py-2 px-3 text-right whitespace-nowrap">结算量</th>
                    <th className="py-2 px-2 text-center whitespace-nowrap">单位</th>
                    <th className="py-2 px-3 text-right whitespace-nowrap w-28">单价 (¥)</th>
                    <th className="py-2 px-4 text-right whitespace-nowrap w-28">合价 (¥)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {groupedItems.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400">
                        无匹配项目
                      </td>
                    </tr>
                  ) : (
                    groupedItems.map((group) => (
                      <React.Fragment key={group.meta.id}>
                        <tr className="bg-slate-50/60 border-t border-slate-200/80">
                          <td className="py-1.5 px-3 font-mono font-semibold text-slate-500">
                            {group.meta.code}
                          </td>
                          <td colSpan={5} className="py-1.5 px-3 font-semibold text-slate-900">
                            {group.meta.label}
                          </td>
                          <td className="py-1.5 px-3 text-right text-[11px] text-slate-400">小计</td>
                          <td className="py-1.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                            {formatCurrency(group.subtotal)}
                          </td>
                        </tr>

                        {group.rows.map((item) => {
                          const isCustomPrice = unitPriceOverrides[item.id] !== undefined;
                          return (
                            <tr
                              key={item.id}
                              className="hover:bg-slate-50/70 transition-colors align-top"
                            >
                              <td className="py-2 px-3 font-mono tabular-nums text-slate-400">
                                {item.code}
                              </td>
                              <td className="py-2 px-3 space-y-0.5">
                                <div className="flex items-baseline gap-1.5">
                                  <span className="font-medium text-slate-900">{item.name}</span>
                                  <span className="text-[10px] text-slate-400">· {item.sourceTag}</span>
                                </div>
                                <div className="text-[11px] font-mono tabular-nums text-slate-500">
                                  {item.formula}
                                </div>
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                {formatQty(item.netQuantity, item.unit)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                                {item.wastePercent > 0 ? `+${item.wastePercent.toFixed(1)}%` : '—'}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                                {formatQty(item.billedQuantity, item.unit)}
                              </td>
                              <td className="py-2 px-2 text-center text-slate-500 whitespace-nowrap">
                                {item.unit}
                              </td>
                              <td className="py-1.5 px-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-1">
                                  {isCustomPrice && (
                                    <button
                                      type="button"
                                      onClick={() => onUpdateUnitPrice(item.id, null)}
                                      title={`恢复默认 ¥${item.defaultUnitPrice}`}
                                      className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                                    >
                                      <RotateCcw className="w-3 h-3" />
                                    </button>
                                  )}
                                  <input
                                    type="number"
                                    min={0}
                                    step={5}
                                    value={item.unitPrice}
                                    onChange={(e) => {
                                      const parsed = Number(e.target.value);
                                      if (Number.isFinite(parsed) && parsed >= 0) {
                                        onUpdateUnitPrice(item.id, parsed);
                                      }
                                    }}
                                    aria-label={`${item.name} 单价`}
                                    className={`w-20 h-6 px-2 text-right font-mono tabular-nums text-xs rounded border focus:outline-none focus:border-blue-600 ${
                                      isCustomPrice
                                        ? 'border-blue-300 bg-blue-50/40 text-blue-700 font-medium'
                                        : 'border-slate-200 bg-white text-slate-800'
                                    }`}
                                  />
                                </div>
                              </td>
                              <td className="py-2 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                                {formatCurrency(item.subtotal)}
                              </td>
                            </tr>
                          );
                        })}
                      </React.Fragment>
                    ))
                  )}
                </tbody>
                <tfoot className="bg-slate-50/80 border-t border-slate-200/80 text-xs">
                  <tr>
                    <td colSpan={6} className="py-2 px-4 text-right text-slate-500">
                      直接工程费
                    </td>
                    <td colSpan={2} className="py-2 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {formatCurrency(report.directCost)}
                    </td>
                  </tr>
                  <tr className="border-t border-slate-100">
                    <td colSpan={6} className="py-1.5 px-4 text-right text-slate-500">
                      管理费 ({report.settings.managementFeePercent}%)
                    </td>
                    <td colSpan={2} className="py-1.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {formatCurrency(report.managementFee)}
                    </td>
                  </tr>
                  <tr className="border-t border-slate-200/80 bg-slate-100/60">
                    <td colSpan={6} className="py-2.5 px-4 text-right font-semibold text-slate-900">
                      预估总造价（¥{report.costPerM2.toLocaleString('zh-CN')}/m²）
                    </td>
                    <td colSpan={2} className="py-2.5 px-4 text-right font-mono tabular-nums text-sm font-bold text-blue-600">
                      {formatCurrency(report.grandTotal)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        )}

        {/* TAB 2: Room / Wall / Cabinet Breakdowns */}
        {activeTab === 'rooms' && (
          <div className="space-y-4">
            <section className="bg-white border border-slate-200/80 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-200/80 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-900">逐房间算量</span>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {report.roomBreakdowns.length} 室 · {metrics.usableAreaM2.toFixed(2)} m²
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50/80 border-b border-slate-200/80 text-[11px] font-medium text-slate-500">
                      <th className="py-2 px-3">房间</th>
                      <th className="py-2 px-3 text-right">面积(m²)</th>
                      <th className="py-2 px-3 text-right">周长(m)</th>
                      <th className="py-2 px-3 text-right">扣门窗(m²)</th>
                      <th className="py-2 px-3 text-right">乳胶漆(m²)</th>
                      <th className="py-2 px-3 text-right">墙砖(m²)</th>
                      <th className="py-2 px-3">地面</th>
                      <th className="py-2 px-3 text-right">防水(m²)</th>
                      <th className="py-2 px-3 text-right">踢脚线(m)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {report.roomBreakdowns.map((r) => (
                      <tr key={r.roomId} className="hover:bg-slate-50/70">
                        <td className="py-2 px-3 font-sans">
                          <span className="font-medium text-slate-900">{r.roomLabel}</span>
                          <span className="text-[10px] text-slate-400 ml-1.5">
                            {r.isWetZone ? '湿' : '干'} · {r.wallHeightM.toFixed(2)}m
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right text-slate-900 font-medium">
                          {r.areaM2.toFixed(2)}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-600">{r.perimeterM.toFixed(2)}</td>
                        <td className="py-2 px-3 text-right text-slate-400">
                          {r.deductedOpeningAreaM2 > 0 ? `-${r.deductedOpeningAreaM2.toFixed(2)}` : '—'}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-900">
                          {r.netWallPaintAreaM2 > 0 ? r.netWallPaintAreaM2.toFixed(2) : '—'}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-900">
                          {r.netWallTileAreaM2 > 0 ? r.netWallTileAreaM2.toFixed(2) : '—'}
                        </td>
                        <td className="py-2 px-3 font-sans text-slate-700">
                          {FLOOR_KIND_LABELS[r.floorCategory]}
                          <span className="text-[10px] font-mono text-slate-400 ml-1">
                            +{r.floorWastePercent.toFixed(0)}%
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right text-slate-900">
                          {r.waterproofAreaM2 > 0 ? r.waterproofAreaM2.toFixed(2) : '—'}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-900">
                          {r.skirtingLengthM > 0 ? r.skirtingLengthM.toFixed(2) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Collapsible Wall Changes */}
            <section className="bg-white border border-slate-200/80 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setShowWallDetails((v) => !v)}
                className="w-full px-4 py-2.5 border-b border-slate-200/80 flex items-center justify-between text-left hover:bg-slate-50/70 cursor-pointer"
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  {showWallDetails ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  墙体拆改明细 (A-02 / A-03)
                </span>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {report.wallChanges.length} 段
                </span>
              </button>
              {showWallDetails && (
                <div className="overflow-x-auto">
                  {report.wallChanges.length === 0 ? (
                    <div className="py-5 text-center text-xs text-slate-400">无拆改记录</div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50/80 border-b border-slate-200/80 text-[11px] font-medium text-slate-500">
                          <th className="py-2 px-3">类型</th>
                          <th className="py-2 px-3">编号</th>
                          <th className="py-2 px-3">构造</th>
                          <th className="py-2 px-3 text-right">长(m)</th>
                          <th className="py-2 px-3 text-right">厚(mm)</th>
                          <th className="py-2 px-3 text-right">高(m)</th>
                          <th className="py-2 px-3 text-right">毛面积</th>
                          <th className="py-2 px-3 text-right">扣洞</th>
                          <th className="py-2 px-3 text-right">净面积(m²)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                        {report.wallChanges.map((w, idx) => (
                          <tr key={`${w.kind}_${w.id}_${idx}`} className="hover:bg-slate-50/70">
                            <td className="py-2 px-3 font-sans font-medium">
                              <span className={w.kind === 'demolish' ? 'text-amber-700' : 'text-red-600'}>
                                {w.kind === 'demolish' ? '拆除' : '新建'}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-slate-400">{w.id}</td>
                            <td className="py-2 px-3 font-sans text-slate-700">{w.materialLabel}</td>
                            <td className="py-2 px-3 text-right text-slate-800">{w.lengthM.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right text-slate-500">{w.thicknessMm}</td>
                            <td className="py-2 px-3 text-right text-slate-500">{w.heightM.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right text-slate-600">{w.grossAreaM2.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right text-slate-400">
                              {w.deductedOpeningAreaM2 > 0 ? `-${w.deductedOpeningAreaM2.toFixed(2)}` : '—'}
                            </td>
                            <td className="py-2 px-3 text-right font-semibold text-slate-900">
                              {w.netAreaM2.toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </section>

            {/* Collapsible Custom Cabinets */}
            <section className="bg-white border border-slate-200/80 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setShowCabinetDetails((v) => !v)}
                className="w-full px-4 py-2.5 border-b border-slate-200/80 flex items-center justify-between text-left hover:bg-slate-50/70 cursor-pointer"
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  {showCabinetDetails ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  全屋定制清册 (A-04)
                </span>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {report.customCabinets.length} 组
                </span>
              </button>
              {showCabinetDetails && (
                <div className="overflow-x-auto">
                  {report.customCabinets.length === 0 ? (
                    <div className="py-5 text-center text-xs text-slate-400">无定制柜体</div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50/80 border-b border-slate-200/80 text-[11px] font-medium text-slate-500">
                          <th className="py-2 px-3">分类</th>
                          <th className="py-2 px-3">房间</th>
                          <th className="py-2 px-3">图块</th>
                          <th className="py-2 px-3 text-right">尺寸 (mm)</th>
                          <th className="py-2 px-3 text-right">延米 (m)</th>
                          <th className="py-2 px-3 text-right">投影 (m²)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                        {report.customCabinets.map((c) => (
                          <tr key={c.id} className="hover:bg-slate-50/70">
                            <td className="py-2 px-3 font-sans font-medium text-slate-800">
                              {c.categoryLabel}
                            </td>
                            <td className="py-2 px-3 font-sans text-slate-500">{c.roomLabel}</td>
                            <td className="py-2 px-3 font-sans text-slate-700">{c.label}</td>
                            <td className="py-2 px-3 text-right text-slate-500">
                              {c.widthMm}×{c.depthMm}×{c.heightMm}
                            </td>
                            <td className="py-2 px-3 text-right text-slate-900">
                              {c.linearMeters.toFixed(2)}
                            </td>
                            <td className="py-2 px-3 text-right font-semibold text-slate-900">
                              {c.projectionAreaM2.toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </main>
  );
};
