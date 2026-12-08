import React, { useMemo, useState } from 'react';
import {
  FileSpreadsheet,
  FileText,
  RefreshCw,
  RotateCcw,
  Search,
  ArrowRight,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import {
  BOQ_CATEGORIES,
  type BoqCategoryId,
  type BoqReport,
} from '../lib/boqCalculator';

interface BoqWorkspaceProps {
  hasFloorplan: boolean;
  report: BoqReport;
  allProposalReports: BoqReport[];
  activeProposalId: string | null;
  unitPriceOverrides: Record<string, number>;
  isConstructionStale?: boolean;
  hasDeepConstructionPlans: boolean;
  onSelectProposal: (proposalId: string) => void;
  onUpdateUnitPrice: (itemId: string, price: number | null) => void;
  onSyncConstructionPlans: () => void;
  onDownloadExcel: () => void;
  onDownloadCsv: () => void;
  onGoToBaseStage: () => void;
  onLoadSample88?: () => void;
}

type BoqTab = 'boq' | 'rooms' | 'compare';

const CATEGORY_COLORS: Record<BoqCategoryId, string> = {
  demolition_masonry: '#2563EB', // blue-600
  wall_ceiling_finish: '#0F766E', // teal-700
  floor_waterproof: '#4F46E5', // indigo-600
  custom_millwork: '#D97706', // amber-600
  mep_lighting: '#64748B', // slate-500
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
  report,
  allProposalReports,
  activeProposalId,
  unitPriceOverrides,
  isConstructionStale,
  hasDeepConstructionPlans,
  onSelectProposal,
  onUpdateUnitPrice,
  onSyncConstructionPlans,
  onDownloadExcel,
  onDownloadCsv,
  onGoToBaseStage,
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

  // Empty State when no base structure exists
  if (!hasFloorplan) {
    return (
      <main className="flex-1 min-w-0 h-full overflow-y-auto bg-slate-50 flex items-center justify-center p-8">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
          <div className="w-11 h-11 mx-auto rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center">
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-slate-900">暂无可算量的户型 BIM 模型</h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              请先在「1. 户型底图」上传并解析原始户型图，或在「2. AI 方案」生成改造方案，系统将依据毫米级墙体、门窗与房间多边形自动生成全套工程算量与 Excel 预算底表。
            </p>
          </div>
          <div className="pt-2 flex items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={onGoToBaseStage}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              前往户型底图
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            {onLoadSample88 && (
              <button
                type="button"
                onClick={onLoadSample88}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                载入 88.7㎡ 样板工程
              </button>
            )}
          </div>
        </div>
      </main>
    );
  }

  const { metrics } = report;

  return (
    <main className="flex-1 min-w-0 h-full overflow-y-auto bg-slate-50">
      <div className="max-w-[1200px] mx-auto px-6 py-6 space-y-6">
        {/* Header Row: Context + Sync / Export Actions */}
        <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-slate-200">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span>{report.projectName}</span>
              <span aria-hidden="true">·</span>
              <span>{report.proposalName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                套内 {metrics.usableAreaM2.toFixed(2)}㎡ / 净墙高 {metrics.netWallHeightM.toFixed(2)}m
              </span>
            </div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              自动工程算量与预算底表（BOQ）
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {report.proposalId && (!hasDeepConstructionPlans || isConstructionStale) && (
              <button
                type="button"
                onClick={onSyncConstructionPlans}
                className="px-3.5 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {hasDeepConstructionPlans ? '深化图已变更，同步重算' : '同步 A-05~A-08 深化算量'}
              </button>
            )}
            <button
              type="button"
              onClick={onDownloadCsv}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-slate-500" />
              导出 CSV
            </button>
            <button
              type="button"
              onClick={onDownloadExcel}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              导出 Excel 预算底表 (.xlsx)
            </button>
          </div>
        </div>

        {/* 4-Column Flat KPI Summary Strip */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="text-xs text-slate-500">预估工程总造价（含管理费）</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {formatCurrency(report.grandTotal)}
            </div>
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              单方 ¥{report.costPerM2.toLocaleString('zh-CN')}/㎡ · 直接费 {formatCurrency(report.directCost)}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="text-xs text-slate-500">拆改墙体净算量</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              拆 {metrics.demolishWallAreaM2.toFixed(1)}
              <span className="text-sm font-normal text-slate-400 mx-1">/</span>
              建 {metrics.newWallNetAreaM2.toFixed(1)}
              <span className="text-xs font-normal text-slate-500 ml-1">㎡</span>
            </div>
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              拆长 {metrics.demolishWallLengthM.toFixed(2)}m · 新建已扣门洞 {metrics.newWallDeductedOpeningAreaM2.toFixed(2)}㎡
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="text-xs text-slate-500">墙面乳胶漆 / 地面铺贴与防水</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {metrics.wallPaintNetAreaM2.toFixed(1)}
              <span className="text-xs font-normal text-slate-500 ml-1">㎡ 乳胶漆</span>
            </div>
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              砖 {metrics.publicTileAreaM2.toFixed(1)} · 地板 {metrics.bedroomWoodAreaM2.toFixed(1)} · 防水 {metrics.waterproofTotalAreaM2.toFixed(1)}㎡
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="text-xs text-slate-500">全屋定制与踢脚线</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {metrics.kitchenCabinetLinearM.toFixed(1)}
              <span className="text-xs font-normal text-slate-500 ml-0.5 mr-2">m橱</span>
              {metrics.wardrobeProjectionAreaM2.toFixed(1)}
              <span className="text-xs font-normal text-slate-500 ml-0.5">㎡柜</span>
            </div>
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              踢脚线 {metrics.skirtingTotalLengthM.toFixed(1)}m · 其他定制 {metrics.otherCustomCabinetAreaM2.toFixed(1)}㎡
            </div>
          </div>
        </section>

        {/* Cost Structure Proportion Strip (Flat, Clean, No Pills) */}
        {report.categoryTotals.length > 0 && report.directCost > 0 && (
          <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-800">分部工程造价构成</span>
              <span className="text-slate-500 font-mono tabular-nums">
                共 {report.items.length} 项清单 · 点击表格单价列可按本地工价直接改价
              </span>
            </div>
            <div className="h-2.5 w-full rounded-sm overflow-hidden flex bg-slate-100">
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
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-slate-600">
              {report.categoryTotals.map((ct) => (
                <div key={ct.category} className="flex items-center gap-1.5 font-mono tabular-nums">
                  <span
                    className="w-2.5 h-2.5 rounded-xs shrink-0"
                    style={{ backgroundColor: CATEGORY_COLORS[ct.category] }}
                  />
                  <span className="font-sans text-slate-700">{ct.label}</span>
                  <span className="text-slate-900 font-medium">{formatCurrency(ct.subtotal)}</span>
                  <span className="text-slate-400">({ct.sharePercent.toFixed(1)}%)</span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* View Mode Switcher + Filter Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTab('boq')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'boq'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              工程量预算底表 ({report.items.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('rooms')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'rooms'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              逐房间与拆改明细 ({report.roomBreakdowns.length} 室)
            </button>
            {allProposalReports.length >= 2 && (
              <button
                type="button"
                onClick={() => setActiveTab('compare')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'compare'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                多方案造价对比 ({allProposalReports.length} 套)
              </button>
            )}
          </div>

          {activeTab === 'boq' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 bg-white border border-slate-200 rounded-lg p-1">
                <button
                  type="button"
                  onClick={() => setCategoryFilter('all')}
                  className={`px-2.5 py-1 text-xs rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    categoryFilter === 'all'
                      ? 'bg-slate-900 text-white font-medium'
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
                      className={`px-2.5 py-1 text-xs rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        categoryFilter === cat.id
                          ? 'bg-slate-900 text-white font-medium'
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
                  placeholder="筛选项目或计算式..."
                  className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 w-48"
                />
              </div>
            </div>
          )}
        </div>

        {/* ================================================================ */}
        {/* TAB 1: Main Engineering BOQ Spreadsheet Table                    */}
        {/* ================================================================ */}
        {activeTab === 'boq' && (
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    <th className="py-2.5 px-3 w-14">序号</th>
                    <th className="py-2.5 px-3 min-w-[300px]">工程项目与 BIM 计算依据</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">BIM 净量</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">损耗</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">结算量</th>
                    <th className="py-2.5 px-2 text-center whitespace-nowrap">单位</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap w-32">综合单价 (¥)</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap w-32">合价 (¥)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {groupedItems.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-400">
                        没有匹配的工程算量项目，请尝试调整筛选条件。
                      </td>
                    </tr>
                  ) : (
                    groupedItems.map((group) => (
                      <React.Fragment key={group.meta.id}>
                        {/* Category Header Row */}
                        <tr className="bg-slate-50/80 border-t border-slate-200">
                          <td className="py-2 px-3 font-mono font-semibold text-slate-500">
                            {group.meta.code}
                          </td>
                          <td colSpan={5} className="py-2 px-3">
                            <span className="font-semibold text-slate-900">{group.meta.label}</span>
                            <span className="text-[11px] text-slate-500 ml-2">
                              {group.meta.description}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right text-[11px] text-slate-500">小计</td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                            {formatCurrency(group.subtotal)}
                          </td>
                        </tr>

                        {/* Line Items */}
                        {group.rows.map((item) => {
                          const isCustomPrice = unitPriceOverrides[item.id] !== undefined;
                          return (
                            <tr
                              key={item.id}
                              className="hover:bg-slate-50/70 transition-colors align-top"
                            >
                              <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400">
                                {item.code}
                              </td>
                              <td className="py-2.5 px-3 space-y-0.5">
                                <div className="flex items-baseline gap-2">
                                  <span className="font-medium text-slate-900">{item.name}</span>
                                  <span className="text-[11px] text-slate-400">· {item.sourceTag}</span>
                                </div>
                                <div className="text-[11px] text-slate-500">{item.spec}</div>
                                <div className="text-[11px] font-mono tabular-nums text-slate-600">
                                  算式：{item.formula}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                                {formatQty(item.netQuantity, item.unit)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                                {item.wastePercent > 0 ? `+${item.wastePercent.toFixed(1)}%` : '—'}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                                {formatQty(item.billedQuantity, item.unit)}
                              </td>
                              <td className="py-2.5 px-2 text-center text-slate-500 whitespace-nowrap">
                                {item.unit}
                              </td>
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-1">
                                  {isCustomPrice && (
                                    <button
                                      type="button"
                                      onClick={() => onUpdateUnitPrice(item.id, null)}
                                      title={`恢复默认单价 ¥${item.defaultUnitPrice}`}
                                      className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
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
                                    className={`w-20 px-2 py-1 text-right font-mono tabular-nums text-xs rounded border focus:outline-none focus:border-blue-500 ${
                                      isCustomPrice
                                        ? 'border-blue-300 bg-blue-50/40 text-blue-900 font-medium'
                                        : 'border-slate-200 bg-white text-slate-800'
                                    }`}
                                  />
                                </div>
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                                {formatCurrency(item.subtotal)}
                              </td>
                            </tr>
                          );
                        })}
                      </React.Fragment>
                    ))
                  )}
                </tbody>
                <tfoot className="bg-slate-50 border-t border-slate-200 text-xs">
                  <tr>
                    <td colSpan={6} className="py-2.5 px-4 text-right text-slate-600">
                      直接工程费合计
                    </td>
                    <td colSpan={2} className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {formatCurrency(report.directCost)}
                    </td>
                  </tr>
                  <tr className="border-t border-slate-100">
                    <td colSpan={6} className="py-2 px-4 text-right text-slate-500">
                      工程管理与监理费 ({report.settings.managementFeePercent}%)
                    </td>
                    <td colSpan={2} className="py-2 px-4 text-right font-mono tabular-nums text-slate-700">
                      {formatCurrency(report.managementFee)}
                    </td>
                  </tr>
                  <tr className="border-t border-slate-200 bg-slate-100/80">
                    <td colSpan={6} className="py-3 px-4 text-right font-semibold text-slate-900">
                      工程预估总造价（折合 ¥{report.costPerM2.toLocaleString('zh-CN')}/㎡）
                    </td>
                    <td colSpan={2} className="py-3 px-4 text-right font-mono tabular-nums text-base font-bold text-blue-700">
                      {formatCurrency(report.grandTotal)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        )}

        {/* ================================================================ */}
        {/* TAB 2: Room-by-Room Breakdown + Wall Changes + Custom Cabinets   */}
        {/* ================================================================ */}
        {activeTab === 'rooms' && (
          <div className="space-y-5">
            {/* Room Geometric & Finish Takeoff Table */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">逐房间几何与饰面算量明细</h2>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    墙面乳胶漆 / 墙砖已逐室扣除边界门窗洞口面积；踢脚线已扣除地面层门洞{report.settings.deductSkirtingBehindTallCabinets ? '与通顶柜体背墙' : ''}宽度。
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  共 {report.roomBreakdowns.length} 个空间 · {metrics.usableAreaM2.toFixed(2)}㎡
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                      <th className="py-2.5 px-3">房间</th>
                      <th className="py-2.5 px-3 text-right">面积(㎡)</th>
                      <th className="py-2.5 px-3 text-right">周长(m)</th>
                      <th className="py-2.5 px-3 text-right">扣门窗(㎡)</th>
                      <th className="py-2.5 px-3 text-right">墙面乳胶漆(㎡)</th>
                      <th className="py-2.5 px-3 text-right">厨卫墙砖(㎡)</th>
                      <th className="py-2.5 px-3">地面材种</th>
                      <th className="py-2.5 px-3 text-right">防水面积(㎡)</th>
                      <th className="py-2.5 px-3 text-right">踢脚线(m)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {report.roomBreakdowns.map((r) => (
                      <tr key={r.roomId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3 font-sans">
                          <div className="font-medium text-slate-900">{r.roomLabel}</div>
                          <div className="text-[11px] text-slate-400">
                            {r.isWetZone ? '湿区' : '干区'} · 净高 {r.wallHeightM.toFixed(2)}m
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-900 font-medium">
                          {r.areaM2.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-700">
                          {r.perimeterM.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-500">
                          {r.deductedOpeningAreaM2 > 0
                            ? `-${r.deductedOpeningAreaM2.toFixed(2)} (${r.deductedOpeningCount}洞)`
                            : '0.00'}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-900">
                          {r.netWallPaintAreaM2 > 0 ? r.netWallPaintAreaM2.toFixed(2) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-900">
                          {r.netWallTileAreaM2 > 0 ? r.netWallTileAreaM2.toFixed(2) : '—'}
                        </td>
                        <td className="py-2.5 px-3 font-sans">
                          <div className="text-slate-800">{FLOOR_KIND_LABELS[r.floorCategory]}</div>
                          <div className="text-[11px] text-slate-400">
                            损耗 {r.floorWastePercent.toFixed(1)}%
                            {r.floorOrderTiles ? ` · 约${r.floorOrderTiles}片` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {r.waterproofAreaM2 > 0 ? (
                            <div>
                              <div className="text-slate-900 font-medium">{r.waterproofAreaM2.toFixed(2)}</div>
                              <div className="text-[10px] font-sans text-slate-400">{r.waterproofFormula}</div>
                            </div>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {r.skirtingLengthM > 0 ? (
                            <div>
                              <div className="text-slate-900 font-medium">{r.skirtingLengthM.toFixed(2)}</div>
                              {(r.deductedDoorWidthM > 0 || r.deductedCabinetSkirtingM > 0) && (
                                <div className="text-[10px] text-slate-400">
                                  扣门{r.deductedDoorWidthM.toFixed(1)}
                                  {r.deductedCabinetSkirtingM > 0
                                    ? `/柜${r.deductedCabinetSkirtingM.toFixed(1)}`
                                    : ''}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Demolition & New Wall Itemized Table */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setShowWallDetails((v) => !v)}
                className="w-full px-4 py-3 border-b border-slate-200 flex items-center justify-between text-left hover:bg-slate-50 cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  {showWallDetails ? (
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  )}
                  <span className="text-sm font-semibold text-slate-900">
                    墙体拆改逐段算量清单（A-02 / A-03）
                  </span>
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  共 {report.wallChanges.length} 段墙体
                </span>
              </button>
              {showWallDetails && (
                <div className="overflow-x-auto">
                  {report.wallChanges.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-400">
                      当前方案无墙体拆除或新建隔墙记录。
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                          <th className="py-2 px-3">类型</th>
                          <th className="py-2 px-3">编号</th>
                          <th className="py-2 px-3">墙体构造</th>
                          <th className="py-2 px-3 text-right">长度(m)</th>
                          <th className="py-2 px-3 text-right">厚度(mm)</th>
                          <th className="py-2 px-3 text-right">核算高度(m)</th>
                          <th className="py-2 px-3 text-right">毛面积(㎡)</th>
                          <th className="py-2 px-3 text-right">扣除门洞(㎡)</th>
                          <th className="py-2 px-3 text-right">净面积(㎡)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                        {report.wallChanges.map((w, idx) => (
                          <tr key={`${w.kind}_${w.id}_${idx}`} className="hover:bg-slate-50/70">
                            <td className="py-2 px-3 font-sans font-medium">
                              <span className={w.kind === 'demolish' ? 'text-amber-700' : 'text-red-700'}>
                                {w.kind === 'demolish' ? '拆除墙体' : '新建墙体'}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-slate-500">{w.id}</td>
                            <td className="py-2 px-3 font-sans text-slate-800">{w.materialLabel}</td>
                            <td className="py-2 px-3 text-right text-slate-800">{w.lengthM.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right text-slate-600">{w.thicknessMm}</td>
                            <td className="py-2 px-3 text-right text-slate-600">{w.heightM.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right text-slate-700">{w.grossAreaM2.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right text-slate-500">
                              {w.deductedOpeningAreaM2 > 0
                                ? `-${w.deductedOpeningAreaM2.toFixed(2)} (${w.deductedOpeningCount}樘)`
                                : '0.00'}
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

            {/* Custom Millwork Cabinet Schedule */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setShowCabinetDetails((v) => !v)}
                className="w-full px-4 py-3 border-b border-slate-200 flex items-center justify-between text-left hover:bg-slate-50 cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  {showCabinetDetails ? (
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  )}
                  <span className="text-sm font-semibold text-slate-900">
                    全屋定制橱柜与衣柜清册（A-04 固定定制图块）
                  </span>
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  共 {report.customCabinets.length} 组定制柜体
                </span>
              </button>
              {showCabinetDetails && (
                <div className="overflow-x-auto">
                  {report.customCabinets.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-400">
                      当前方案尚未放置定制橱柜、衣柜或玄关柜图块。
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                          <th className="py-2 px-3">定制分类</th>
                          <th className="py-2 px-3">所在房间</th>
                          <th className="py-2 px-3">图块名称</th>
                          <th className="py-2 px-3 text-right">宽×深×高 (mm)</th>
                          <th className="py-2 px-3 text-right">延米 (m)</th>
                          <th className="py-2 px-3 text-right">投影面积 (㎡)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                        {report.customCabinets.map((c) => (
                          <tr key={c.id} className="hover:bg-slate-50/70">
                            <td className="py-2 px-3 font-sans font-medium text-slate-800">
                              {c.categoryLabel}
                            </td>
                            <td className="py-2 px-3 font-sans text-slate-600">{c.roomLabel}</td>
                            <td className="py-2 px-3 font-sans text-slate-700">{c.label}</td>
                            <td className="py-2 px-3 text-right text-slate-600">
                              {c.widthMm} × {c.depthMm} × {c.heightMm}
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

        {/* ================================================================ */}
        {/* TAB 3: Multi-Proposal BOQ & Budget Comparison Matrix             */}
        {/* ================================================================ */}
        {activeTab === 'compare' && allProposalReports.length >= 2 && (
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">多套 AI 方案工程量与造价横向对比</h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                基于同一套单价基准与层高参数实时核算各方案造价差异，辅助业主在空间体验与预算之间快速决策。
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200">
                    <th className="py-3 px-4 text-[11px] font-semibold text-slate-500 w-52">
                      对比指标
                    </th>
                    {allProposalReports.map((pr) => {
                      const isCurrent = pr.proposalId === activeProposalId;
                      return (
                        <th key={pr.proposalId || pr.proposalName} className="py-3 px-4 text-right">
                          <div className="flex flex-col items-end gap-1">
                            <span className="font-semibold text-slate-900">{pr.proposalName}</span>
                            {isCurrent ? (
                              <span className="text-[11px] font-medium text-blue-600">当前查看方案</span>
                            ) : (
                              pr.proposalId && (
                                <button
                                  type="button"
                                  onClick={() => onSelectProposal(pr.proposalId!)}
                                  className="text-[11px] font-medium text-slate-500 hover:text-blue-600 underline cursor-pointer"
                                >
                                  切换至此方案
                                </button>
                              )
                            )}
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {(
                    [
                      {
                        label: '工程预估总造价（含管理费）',
                        highlight: true,
                        render: (r: BoqReport) => formatCurrency(r.grandTotal),
                      },
                      {
                        label: '套内单方造价',
                        render: (r: BoqReport) => `¥${r.costPerM2.toLocaleString('zh-CN')}/㎡`,
                      },
                      {
                        label: '拆除墙体面积',
                        render: (r: BoqReport) => `${r.metrics.demolishWallAreaM2.toFixed(2)} ㎡`,
                      },
                      {
                        label: '新建墙体净面积（扣门洞）',
                        render: (r: BoqReport) => `${r.metrics.newWallNetAreaM2.toFixed(2)} ㎡`,
                      },
                      {
                        label: '墙面乳胶漆/腻子净面积',
                        render: (r: BoqReport) => `${r.metrics.wallPaintNetAreaM2.toFixed(2)} ㎡`,
                      },
                      {
                        label: '客餐厅/公区瓷砖面积',
                        render: (r: BoqReport) => `${r.metrics.publicTileAreaM2.toFixed(2)} ㎡`,
                      },
                      {
                        label: '卧室/书房木地板面积',
                        render: (r: BoqReport) => `${r.metrics.bedroomWoodAreaM2.toFixed(2)} ㎡`,
                      },
                      {
                        label: '厨卫/阳台防水总面积',
                        render: (r: BoqReport) => `${r.metrics.waterproofTotalAreaM2.toFixed(2)} ㎡`,
                      },
                      {
                        label: '踢脚线总米数',
                        render: (r: BoqReport) => `${r.metrics.skirtingTotalLengthM.toFixed(2)} m`,
                      },
                      {
                        label: '定制橱柜延米数',
                        render: (r: BoqReport) =>
                          `${r.metrics.kitchenCabinetLinearM.toFixed(2)} 延米${
                            r.metrics.islandLinearM > 0 ? ` (+岛${r.metrics.islandLinearM.toFixed(1)}m)` : ''
                          }`,
                      },
                      {
                        label: '定制衣柜投影面积',
                        render: (r: BoqReport) => `${r.metrics.wardrobeProjectionAreaM2.toFixed(2)} ㎡`,
                      },
                      {
                        label: '其他定制收纳柜投影面积',
                        render: (r: BoqReport) => `${r.metrics.otherCustomCabinetAreaM2.toFixed(2)} ㎡`,
                      },
                      {
                        label: '水电点位 / 灯具总数',
                        render: (r: BoqReport) =>
                          `${r.metrics.mepPointCount} 位 / ${r.metrics.luminaireCount} 盏`,
                      },
                    ] as Array<{ label: string; highlight?: boolean; render: (r: BoqReport) => string }>
                  ).map((row) => (
                    <tr
                      key={row.label}
                      className={row.highlight ? 'bg-blue-50/40 font-semibold' : 'hover:bg-slate-50/70'}
                    >
                      <td className="py-2.5 px-4 font-sans text-slate-700">{row.label}</td>
                      {allProposalReports.map((pr) => (
                        <td
                          key={`${row.label}_${pr.proposalId}`}
                          className={`py-2.5 px-4 text-right ${
                            row.highlight ? 'text-blue-700 text-sm font-bold' : 'text-slate-900'
                          }`}
                        >
                          {row.render(pr)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </main>
  );
};
