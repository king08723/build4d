import * as XLSX from 'xlsx';
import { BOQ_CATEGORIES, type BoqReport } from './boqCalculator';

const PRICING_TIER_LABELS: Record<BoqReport['settings']['pricingTier'], string> = {
  economy: '经济实用型参考单价',
  standard: '品质改善型参考单价',
  premium: '高端全案型参考单价',
};

const FLOOR_CATEGORY_LABELS: Record<'public_tile' | 'wood_floor' | 'wet_tile', string> = {
  public_tile: '客餐厅/公区瓷砖',
  wood_floor: '卧室/书房木地板',
  wet_tile: '厨卫/阳台防滑砖',
};

function setCellFormula(
  ws: XLSX.WorkSheet,
  rowIdx0: number,
  colIdx0: number,
  formula: string,
  cachedValue: number,
  numFmt?: string
) {
  const addr = XLSX.utils.encode_cell({ r: rowIdx0, c: colIdx0 });
  ws[addr] = {
    t: 'n',
    v: cachedValue,
    f: formula,
    ...(numFmt ? { z: numFmt } : {}),
  };
}

function setColumnWidths(ws: XLSX.WorkSheet, widths: number[]) {
  ws['!cols'] = widths.map((wch) => ({ wch }));
}

function sanitizeFileSegment(raw: string, fallback: string): string {
  const cleaned = (raw || '').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

/**
 * Generates and downloads a production-ready multi-sheet Excel (.xlsx) BOQ budget workbook
 * with live Excel formulas so estimators can adjust quantities, waste rates, or unit prices
 * directly inside Microsoft Excel / WPS.
 */
export function exportBoqToExcel(
  report: BoqReport,
  allProposalReports?: BoqReport[],
  finalizedProposalId?: string | null
): void {
  const wb = XLSX.utils.book_new();

  // ==========================================================================
  // Sheet 1: 工程量预算底表 (Primary BOQ with Live Formulas)
  // ==========================================================================
  const boqRows: (string | number)[][] = [
    [`${report.projectName} — 自动工程算量与预算底表（BIM BOQ）`],
    [
      '当前方案',
      report.proposalName,
      '套内面积(㎡)',
      report.metrics.usableAreaM2,
      '层高/净高(mm)',
      `${report.settings.slabHeightMm} / ${report.settings.slabHeightMm - report.settings.floorBuildupMm}`,
      '单价档位',
      PRICING_TIER_LABELS[report.settings.pricingTier],
      '生成时间',
      report.generatedAt,
    ],
    [],
    [
      '序号',
      '工程类别',
      '工程项目名称',
      '工艺及规格说明',
      'BIM 净算量',
      '损耗率(%)',
      '含损耗结算量',
      '单位',
      '参考综合单价(元)',
      '合价(元)',
      'BIM 几何计算依据',
      '数据来源',
    ],
  ];

  const formulaBindings: Array<{
    rowIdx0: number;
    billedFormula?: string;
    billedVal: number;
    subtotalFormula: string;
    subtotalVal: number;
    isIntegerUnit: boolean;
  }> = [];

  const categoryLabelMap = new Map(BOQ_CATEGORIES.map((c) => [c.id, c.label]));
  const firstDataRow1 = 5; // 1-indexed Excel row number

  for (const item of report.items) {
    const rowIdx0 = boqRows.length;
    const rowNum1 = rowIdx0 + 1;
    const isIntegerUnit =
      item.unit === '樘' ||
      item.unit === '套' ||
      item.unit === '位' ||
      item.unit === '盏' ||
      item.unit === '块';

    boqRows.push([
      item.code,
      categoryLabelMap.get(item.category) || item.category,
      item.name,
      item.spec,
      item.netQuantity,
      item.wastePercent,
      item.billedQuantity,
      item.unit,
      item.unitPrice,
      item.subtotal,
      item.formula,
      item.sourceTag,
    ]);

    formulaBindings.push({
      rowIdx0,
      billedFormula: isIntegerUnit ? `ROUND(E${rowNum1},0)` : `ROUND(E${rowNum1}*(1+F${rowNum1}/100),2)`,
      billedVal: item.billedQuantity,
      subtotalFormula: `ROUND(G${rowNum1}*I${rowNum1},2)`,
      subtotalVal: item.subtotal,
      isIntegerUnit,
    });
  }

  const lastDataRow1 = boqRows.length;
  boqRows.push([]);

  // Summary rows at bottom of Sheet 1
  const directRowIdx0 = boqRows.length;
  const directRow1 = directRowIdx0 + 1;
  boqRows.push([
    '',
    '汇总',
    '直接工程费合计',
    '以上全部工程分项小计之和',
    '',
    '',
    '',
    '元',
    '',
    report.directCost,
    '',
    '',
  ]);

  const mgmtRowIdx0 = boqRows.length;
  const mgmtRow1 = mgmtRowIdx0 + 1;
  boqRows.push([
    '',
    '汇总',
    `工程管理与监理费 (${report.settings.managementFeePercent}%)`,
    '现场成品保护、项目管理与施工统筹',
    '',
    report.settings.managementFeePercent,
    '',
    '元',
    '',
    report.managementFee,
    `直接工程费 × ${report.settings.managementFeePercent}%`,
    '',
  ]);

  const grandRowIdx0 = boqRows.length;
  const grandRow1 = grandRowIdx0 + 1;
  boqRows.push([
    '',
    '总计',
    '工程预估总造价（含管理费）',
    `折合套内单方造价约 ¥${report.costPerM2}/㎡（按套内 ${report.metrics.usableAreaM2}㎡ 计）`,
    '',
    '',
    '',
    '元',
    '',
    report.grandTotal,
    '',
    '',
  ]);

  const wsBoq = XLSX.utils.aoa_to_sheet(boqRows);
  wsBoq['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 11 } }];

  for (const b of formulaBindings) {
    if (b.billedFormula) {
      setCellFormula(wsBoq, b.rowIdx0, 6, b.billedFormula, b.billedVal, b.isIntegerUnit ? '0' : '0.00');
    }
    setCellFormula(wsBoq, b.rowIdx0, 9, b.subtotalFormula, b.subtotalVal, '#,##0.00');
  }

  if (lastDataRow1 >= firstDataRow1) {
    setCellFormula(
      wsBoq,
      directRowIdx0,
      9,
      `SUM(J${firstDataRow1}:J${lastDataRow1})`,
      report.directCost,
      '#,##0.00'
    );
  }
  setCellFormula(
    wsBoq,
    mgmtRowIdx0,
    9,
    `ROUND(J${directRow1}*F${mgmtRow1}/100,2)`,
    report.managementFee,
    '#,##0.00'
  );
  setCellFormula(
    wsBoq,
    grandRowIdx0,
    9,
    `J${directRow1}+J${mgmtRow1}`,
    report.grandTotal,
    '#,##0.00'
  );

  setColumnWidths(wsBoq, [8, 18, 28, 38, 12, 10, 14, 8, 15, 15, 44, 18]);
  XLSX.utils.book_append_sheet(wb, wsBoq, '工程量预算底表');

  // ==========================================================================
  // Sheet 2: 造价汇总与核心指标
  // ==========================================================================
  const summaryRows: (string | number)[][] = [
    [`${report.projectName} — 工程造价与核心 BIM 算量总览`],
    [],
    ['一、核心 BIM 工程指标', '数值', '单位', '说明'],
    ['套内总面积', report.metrics.usableAreaM2, '㎡', '按改造后房间多边形汇总'],
    ['拆除墙体面积', report.metrics.demolishWallAreaM2, '㎡', `拆除总长 ${report.metrics.demolishWallLengthM}m × 层高 ${(report.settings.slabHeightMm / 1000).toFixed(2)}m`],
    ['新建墙体净面积', report.metrics.newWallNetAreaM2, '㎡', `新建总长 ${report.metrics.newWallLengthM}m，已扣门洞 ${report.metrics.newWallDeductedOpeningAreaM2}㎡`],
    ['墙面乳胶漆/腻子净面积', report.metrics.wallPaintNetAreaM2, '㎡', '干区房间周长×净高−门窗洞口面积'],
    ['顶面乳胶漆/腻子面积', report.metrics.ceilingPaintAreaM2, '㎡', '干区天棚投影面积'],
    ['客餐厅/公区瓷砖面积', report.metrics.publicTileAreaM2, '㎡', '联动 A-08 地面铺贴分区'],
    ['卧室/书房木地板面积', report.metrics.bedroomWoodAreaM2, '㎡', '联动 A-08 地面铺贴分区'],
    ['厨卫/阳台防滑地砖面积', report.metrics.wetTileAreaM2, '㎡', '联动 A-08 地面铺贴分区'],
    ['厨卫阳台防水总面积', report.metrics.waterproofTotalAreaM2, '㎡', `卫生间墙面刷至 ${report.settings.bathWaterproofHeightMm}mm，厨阳返高 ${report.settings.wetUpturnHeightMm}mm`],
    ['踢脚线总米数', report.metrics.skirtingTotalLengthM, 'm', report.settings.deductSkirtingBehindTallCabinets ? '已扣除门洞及通顶定制柜背墙' : '已扣除门洞宽度'],
    ['定制橱柜延米数', report.metrics.kitchenCabinetLinearM, '延米', report.metrics.islandLinearM > 0 ? `另含中岛吧台 ${report.metrics.islandLinearM} 延米` : '统计厨房橱柜图块'],
    ['定制衣柜投影面积', report.metrics.wardrobeProjectionAreaM2, '㎡', `按柜高 ${(report.settings.wardrobeHeightMm / 1000).toFixed(2)}m 核算`],
    ['玄关/餐边/书柜投影面积', report.metrics.otherCustomCabinetAreaM2, '㎡', `按柜高 ${(report.settings.wardrobeHeightMm / 1000).toFixed(2)}m 核算`],
    [],
    ['二、分部工程造价汇总', '项数', '造价小计(元)', '占比(%)'],
    ...report.categoryTotals.map((ct) => [ct.label, ct.itemCount, ct.subtotal, ct.sharePercent]),
    ['直接工程费合计', report.items.length, report.directCost, 100],
    [`工程管理费 (${report.settings.managementFeePercent}%)`, '', report.managementFee, ''],
    ['工程总造价（含管理费）', '', report.grandTotal, `¥${report.costPerM2}/㎡`],
  ];

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }];
  setColumnWidths(wsSummary, [28, 16, 16, 42]);
  XLSX.utils.book_append_sheet(wb, wsSummary, '造价与指标总览');

  // ==========================================================================
  // Sheet 3: 逐房间几何与饰面算量表
  // ==========================================================================
  const roomRows: (string | number)[][] = [
    [
      '房间名称',
      '区域属性',
      '套内面积(㎡)',
      '房间周长(m)',
      '墙面净高(m)',
      '墙面毛面积(㎡)',
      '扣除门窗面积(㎡)',
      '墙面乳胶漆(㎡)',
      '厨卫墙砖(㎡)',
      '顶面面积(㎡)',
      '地面分类',
      '地面材质规格',
      '铺贴损耗(%)',
      '防水面积(㎡)',
      '防水计算式',
      '扣门洞宽(m)',
      '扣通顶柜(m)',
      '踢脚线(m)',
    ],
    ...report.roomBreakdowns.map((r) => [
      r.roomLabel,
      r.isWetZone ? '湿区' : '干区',
      r.areaM2,
      r.perimeterM,
      r.wallHeightM,
      r.grossWallAreaM2,
      r.deductedOpeningAreaM2,
      r.netWallPaintAreaM2,
      r.netWallTileAreaM2,
      r.ceilingAreaM2,
      FLOOR_CATEGORY_LABELS[r.floorCategory],
      r.floorMaterialLabel,
      r.floorWastePercent,
      r.waterproofAreaM2,
      r.waterproofFormula,
      r.deductedDoorWidthM,
      r.deductedCabinetSkirtingM,
      r.skirtingLengthM,
    ]),
  ];

  const wsRooms = XLSX.utils.aoa_to_sheet(roomRows);
  setColumnWidths(wsRooms, [16, 8, 12, 12, 12, 14, 15, 14, 13, 12, 16, 26, 12, 13, 30, 12, 12, 12]);
  XLSX.utils.book_append_sheet(wb, wsRooms, '逐房间算量明细');

  // ==========================================================================
  // Sheet 4: 拆改墙体与定制柜体清单
  // ==========================================================================
  const detailRows: (string | number)[][] = [
    ['一、墙体拆改明细（A-02 / A-03）'],
    ['类型', '墙体编号', '构造说明', '长度(m)', '墙厚(mm)', '高度(m)', '毛面积(㎡)', '扣门洞(㎡)', '净面积(㎡)', '体积(m³)'],
    ...(report.wallChanges.length > 0
      ? report.wallChanges.map((w) => [
          w.kind === 'demolish' ? '拆除墙体' : '新建墙体',
          w.id,
          w.materialLabel,
          w.lengthM,
          w.thicknessMm,
          w.heightM,
          w.grossAreaM2,
          w.deductedOpeningAreaM2,
          w.netAreaM2,
          w.volumeM3,
        ])
      : [['—', '—', '当前方案无墙体拆改记录', 0, 0, 0, 0, 0, 0, 0]]),
    [],
    ['二、全屋定制柜体明细（A-04 固定图块）'],
    ['定制分类', '所在房间', '图块名称', '宽(mm)', '深(mm)', '核算高(mm)', '延米(m)', '投影面积(㎡)'],
    ...(report.customCabinets.length > 0
      ? report.customCabinets.map((c) => [
          c.categoryLabel,
          c.roomLabel,
          c.label,
          c.widthMm,
          c.depthMm,
          c.heightMm,
          c.linearMeters,
          c.projectionAreaM2,
        ])
      : [['—', '—', '当前方案未放置定制柜体图块', 0, 0, 0, 0, 0]]),
  ];

  const wsDetails = XLSX.utils.aoa_to_sheet(detailRows);
  setColumnWidths(wsDetails, [22, 14, 30, 10, 10, 11, 12, 12, 12, 10]);
  XLSX.utils.book_append_sheet(wb, wsDetails, '拆改与定制清单');

  // ==========================================================================
  // Optional Sheet 5: 多方案造价对比
  // ==========================================================================
  if (allProposalReports && allProposalReports.length >= 2) {
    const minGrandTotal = Math.min(...allProposalReports.map((r) => r.grandTotal));
    const headerNames = allProposalReports.map((r) =>
      r.proposalId && r.proposalId === finalizedProposalId ? `【已定案】${r.proposalName}` : r.proposalName
    );
    const compareRows: (string | number)[][] = [
      ['对比指标', '单位', ...headerNames],
      ...BOQ_CATEGORIES.map((cat) => [
        `${cat.code} ${cat.label}`,
        '元',
        ...allProposalReports.map(
          (r) => r.categoryTotals.find((ct) => ct.category === cat.id)?.subtotal ?? 0
        ),
      ]),
      ['直接工程费合计', '元', ...allProposalReports.map((r) => r.directCost)],
      ['工程管理费', '元', ...allProposalReports.map((r) => r.managementFee)],
      ['工程预估总造价（含管理费）', '元', ...allProposalReports.map((r) => r.grandTotal)],
      ['较最低方案差额', '元', ...allProposalReports.map((r) => Math.round(r.grandTotal - minGrandTotal))],
      ['套内单方造价', '元/㎡', ...allProposalReports.map((r) => r.costPerM2)],
      [],
      ['套内面积', '㎡', ...allProposalReports.map((r) => r.metrics.usableAreaM2)],
      ['拆除墙体面积', '㎡', ...allProposalReports.map((r) => r.metrics.demolishWallAreaM2)],
      ['新建墙体净面积（扣门洞）', '㎡', ...allProposalReports.map((r) => r.metrics.newWallNetAreaM2)],
      ['墙面乳胶漆/腻子净面积', '㎡', ...allProposalReports.map((r) => r.metrics.wallPaintNetAreaM2)],
      ['客餐厅瓷砖面积', '㎡', ...allProposalReports.map((r) => r.metrics.publicTileAreaM2)],
      ['卧室木地板面积', '㎡', ...allProposalReports.map((r) => r.metrics.bedroomWoodAreaM2)],
      ['厨卫防水总面积', '㎡', ...allProposalReports.map((r) => r.metrics.waterproofTotalAreaM2)],
      ['踢脚线总米数', 'm', ...allProposalReports.map((r) => r.metrics.skirtingTotalLengthM)],
      ['定制橱柜延米数', '延米', ...allProposalReports.map((r) => r.metrics.kitchenCabinetLinearM)],
      ['定制衣柜投影面积', '㎡', ...allProposalReports.map((r) => r.metrics.wardrobeProjectionAreaM2)],
    ];
    const wsCompare = XLSX.utils.aoa_to_sheet(compareRows);
    setColumnWidths(wsCompare, [28, 10, ...allProposalReports.map(() => 24)]);
    XLSX.utils.book_append_sheet(wb, wsCompare, '3方案造价对比总览');
  }

  const safeProject = sanitizeFileSegment(report.projectName, 'floorplan');
  const safeProposal = sanitizeFileSegment(report.proposalName || report.proposalId || '', 'base');
  const fileName = `${safeProject}_${safeProposal}_工程算量预算底表.xlsx`;
  XLSX.writeFile(wb, fileName);
}

/**
 * Exports the BOQ table to UTF-8 BOM CSV for lightweight import into ERP/costing software.
 */
export function exportBoqToCsv(report: BoqReport): void {
  const categoryLabelMap = new Map(BOQ_CATEGORIES.map((c) => [c.id, c.label]));
  const escapeCsv = (val: string | number) => {
    const s = String(val);
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const header = [
    '序号',
    '工程类别',
    '工程项目名称',
    '工艺及规格说明',
    'BIM净算量',
    '损耗率(%)',
    '结算工程量',
    '单位',
    '参考单价(元)',
    '合价(元)',
    '计算依据',
  ];

  const lines = [
    header.map(escapeCsv).join(','),
    ...report.items.map((it) =>
      [
        it.code,
        categoryLabelMap.get(it.category) || it.category,
        it.name,
        it.spec,
        it.netQuantity,
        it.wastePercent,
        it.billedQuantity,
        it.unit,
        it.unitPrice,
        it.subtotal,
        it.formula,
      ]
        .map(escapeCsv)
        .join(',')
    ),
    ['', '汇总', '直接工程费合计', '', '', '', '', '元', '', report.directCost, ''].map(escapeCsv).join(','),
    [
      '',
      '汇总',
      `工程管理费(${report.settings.managementFeePercent}%)`,
      '',
      '',
      '',
      '',
      '元',
      '',
      report.managementFee,
      '',
    ]
      .map(escapeCsv)
      .join(','),
    ['', '总计', '工程预估总造价', `单方造价 ¥${report.costPerM2}/㎡`, '', '', '', '元', '', report.grandTotal, '']
      .map(escapeCsv)
      .join(','),
  ];

  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = window.document.createElement('a');
  a.href = url;
  const safeProject = sanitizeFileSegment(report.projectName, 'floorplan');
  const safeProposal = sanitizeFileSegment(report.proposalName || report.proposalId || '', 'base');
  a.download = `${safeProject}_${safeProposal}_工程算量BOQ.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
