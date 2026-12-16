import {
  DEFAULT_DOOR_HANDLE_DEPTH_MM,
  DEFAULT_DOOR_TRIM_WIDTH_MM,
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BimDocument,
  type DesignProposal,
  type Opening,
  type SiteChecklistItem,
  type SwingDir,
} from '../shared/bimSchema';
import { enforceAndSolveProposal } from './ergonomicSolver';
import {
  type BimIssue,
  type BimQuickFix,
  type BimVerifyAction,
  buildWaiverRecordForIssue,
} from './rules';

export interface AuditMutationResult {
  document: BimDocument;
  changed: boolean;
  summary: string;
}

/**
 * Canonical IDs dynamically managed by the `SITE-BLUE` rule engine.
 * Once the underlying BIM entity is verified/annotated and `SITE-BLUE` stops emitting
 * one of these IDs, it is considered resolved and must not be resurrected as a ghost
 * unchecked item from stale `proposal.site_checklist` snapshots.
 */
export const MANAGED_SITE_BLUE_IDS = new Set<string>([
  'site_electrical_box',
  'site_gas_pipe',
  'site_ac_hole',
  'site_floor_drain',
  'site_water_valve',
  'site_beam_check',
  'site_elevation_check',
]);

/**
 * Merges live rule-derived Blue checklist items with persisted `proposal.site_checklist`
 * so checked status & verified notes are faithfully preserved in both UI and PDF,
 * while resolved `SITE-BLUE` items automatically disappear once verified in BIM.
 */
export function mergeSiteChecklistItems(
  ruleChecklist: SiteChecklistItem[],
  persistedChecklist: SiteChecklistItem[] = []
): SiteChecklistItem[] {
  const persistedMap = new Map<string, SiteChecklistItem>();
  for (const item of persistedChecklist) {
    persistedMap.set(item.id, item);
  }
  const merged: SiteChecklistItem[] = [];
  const seen = new Set<string>();

  for (const item of ruleChecklist) {
    const saved = persistedMap.get(item.id);
    merged.push(
      saved
        ? {
            ...item,
            checked: Boolean(saved.checked),
            verifiedNote: saved.verifiedNote ?? item.verifiedNote,
          }
        : { ...item }
    );
    seen.add(item.id);
  }
  for (const saved of persistedChecklist) {
    if (!seen.has(saved.id)) {
      if (saved.ruleCode === 'SITE-BLUE' && MANAGED_SITE_BLUE_IDS.has(saved.id)) {
        continue;
      }
      merged.push({ ...saved });
    }
  }
  return merged;
}

function flipSwingDirection(dir?: SwingDir): SwingDir {
  switch (dir) {
    case 'left_in':
      return 'left_out';
    case 'right_in':
      return 'right_out';
    case 'left_out':
      return 'left_in';
    case 'right_out':
      return 'right_in';
    default:
      return 'left_out';
  }
}

function updateProposalInDoc(
  doc: BimDocument,
  proposalId: string,
  updater: (p: DesignProposal) => DesignProposal
): { doc: BimDocument; updated: boolean } {
  let updated = false;
  const nextProposals = doc.design_proposals.map((p) => {
    if (p.proposal_id !== proposalId) return p;
    const nextP = updater(p);
    if (nextP !== p) updated = true;
    return nextP;
  });
  if (!updated) return { doc, updated: false };
  return {
    doc: { ...doc, design_proposals: nextProposals },
    updated: true,
  };
}

function updateOpeningAcrossDoc(
  doc: BimDocument,
  proposalId: string,
  opts: { openingId?: string; isNew?: boolean; newIndex?: number },
  mutate: (op: Opening) => Opening
): { doc: BimDocument; updated: boolean } {
  // 1. Try proposal.new_openings first if isNew or newIndex is specified
  const targetProp = doc.design_proposals.find((p) => p.proposal_id === proposalId);
  const newOpenings = targetProp?.new_openings || [];

  const matchedNewIdx =
    typeof opts.newIndex === 'number' && newOpenings[opts.newIndex]
      ? opts.newIndex
      : opts.openingId
        ? newOpenings.findIndex((o) => o.id === opts.openingId)
        : -1;

  if (opts.isNew || (matchedNewIdx >= 0 && !doc.base_structure.openings.some((o) => o.id === opts.openingId))) {
    if (matchedNewIdx >= 0) {
      return updateProposalInDoc(doc, proposalId, (p) => ({
        ...p,
        new_openings: p.new_openings.map((o, idx) => (idx === matchedNewIdx ? mutate(o) : o)),
      }));
    }
  }

  // 2. Otherwise update base_structure.openings by id
  if (opts.openingId) {
    let found = false;
    const nextOpenings = doc.base_structure.openings.map((o) => {
      if (o.id !== opts.openingId) return o;
      found = true;
      return mutate(o);
    });
    if (found) {
      return {
        doc: {
          ...doc,
          base_structure: {
            ...doc.base_structure,
            openings: nextOpenings,
          },
        },
        updated: true,
      };
    }
  }

  return { doc, updated: false };
}

/**
 * Pure immutable reducer for executing any `BimQuickFix` emitted by the unified rule engine.
 * Designed to be wrapped in `useBimStore.commitDoc(...)` so every fix supports full Undo/Redo.
 */
export function applyQuickFixToDocument(
  doc: BimDocument,
  proposalId: string,
  quickFix: BimQuickFix
): AuditMutationResult {
  const { actionType, payload = {} } = quickFix;

  switch (actionType) {
    case 'remove_demolished_wall': {
      const wallId = String(payload.wallId || '');
      if (!wallId) return { document: doc, changed: false, summary: '缺少墙体标识' };
      const res = updateProposalInDoc(doc, proposalId, (p) => {
        const filtered = p.demolished_walls.filter((d) => d.wall_id !== wallId);
        if (filtered.length === p.demolished_walls.length) return p;
        return { ...p, demolished_walls: filtered };
      });
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? `已撤回承重墙 ${wallId} 的拆除指令` : '未找到对应拆除记录',
      };
    }

    case 'remove_new_opening':
    case 'strip_load_bearing_opening': {
      const idx = typeof payload.index === 'number' ? payload.index : -1;
      const openingId = payload.openingId ? String(payload.openingId) : undefined;
      const res = updateProposalInDoc(doc, proposalId, (p) => {
        const next = p.new_openings.filter((o, i) => {
          if (idx >= 0) return i !== idx;
          if (openingId) return o.id !== openingId;
          return true;
        });
        if (next.length === p.new_openings.length) return p;
        return { ...p, new_openings: next };
      });
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? '已移除承重墙违规新开门洞' : '未找到对应新增洞口',
      };
    }

    case 'set_new_wall_thickness': {
      const idx = typeof payload.index === 'number' ? payload.index : -1;
      const thickness = Math.max(80, Math.min(300, Number(payload.thickness) || 120));
      const res = updateProposalInDoc(doc, proposalId, (p) => {
        if (idx < 0 || !p.new_walls[idx]) return p;
        return {
          ...p,
          new_walls: p.new_walls.map((w, i) => (i === idx ? { ...w, thickness } : w)),
        };
      });
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? `已将新建隔墙厚度修正为 ${thickness}mm` : '未找到新建隔墙',
      };
    }

    case 'convert_to_sliding_door':
    case 'switch_sliding': {
      const res = updateOpeningAcrossDoc(
        doc,
        proposalId,
        {
          openingId: payload.openingId ? String(payload.openingId) : undefined,
          isNew: Boolean(payload.isNew),
          newIndex: typeof payload.newIndex === 'number' ? payload.newIndex : undefined,
        },
        (op) => ({
          ...op,
          type: 'sliding_door',
          swing_dir: null,
          source: 'verified',
        })
      );
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? '已切换为推拉门，消除 90° 门扇扫掠碰撞' : '未找到目标门洞',
      };
    }

    case 'flip_opening_swing':
    case 'flip_swing': {
      const res = updateOpeningAcrossDoc(
        doc,
        proposalId,
        {
          openingId: payload.openingId ? String(payload.openingId) : undefined,
          isNew: Boolean(payload.isNew),
          newIndex: typeof payload.newIndex === 'number' ? payload.newIndex : undefined,
        },
        (op) => ({
          ...op,
          swing_dir: flipSwingDirection(op.swing_dir),
          source: 'verified',
        })
      );
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? '已反转平开门开启方向' : '未找到目标平开门',
      };
    }

    case 'set_opening_trim':
    case 'set_frameless_trim': {
      const trimWidth = Math.max(0, Number(payload.trim_width_mm ?? 0));
      const res = updateOpeningAcrossDoc(
        doc,
        proposalId,
        {
          openingId: payload.openingId ? String(payload.openingId) : undefined,
          isNew: Boolean(payload.isNew),
          newIndex: typeof payload.newIndex === 'number' ? payload.newIndex : undefined,
        },
        (op) => ({
          ...op,
          trim_width_mm: trimWidth,
          source: 'verified',
        })
      );
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated
          ? trimWidth === 0
            ? '已切换为无框隐形门（套线=0mm）'
            : `已将门套线宽度调整为 ${trimWidth}mm`
          : '未找到目标门洞',
      };
    }

    case 'set_opening_handle_depth': {
      const handleDepth = Math.max(0, Number(payload.handle_depth_mm ?? 20));
      const res = updateOpeningAcrossDoc(
        doc,
        proposalId,
        {
          openingId: payload.openingId ? String(payload.openingId) : undefined,
          isNew: Boolean(payload.isNew),
          newIndex: typeof payload.newIndex === 'number' ? payload.newIndex : undefined,
        },
        (op) => ({
          ...op,
          handle_depth_mm: handleDepth,
          source: 'verified',
        })
      );
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? `已切换门把手厚度为 ${handleDepth}mm` : '未找到目标门洞',
      };
    }

    case 'snap_furniture_size':
    case 'snap_module': {
      const idx = typeof payload.index === 'number' ? payload.index : -1;
      const width = Number(payload.width);
      const depth = Number(payload.depth);
      const res = updateProposalInDoc(doc, proposalId, (p) => {
        const target = p.furniture_blocks[idx];
        if (!target) return p;
        return {
          ...p,
          furniture_blocks: p.furniture_blocks.map((f, i) =>
            i === idx
              ? {
                  ...f,
                  width: Number.isFinite(width) && width > 100 ? Math.round(width) : f.width,
                  depth: Number.isFinite(depth) && depth > 100 ? Math.round(depth) : f.depth,
                }
              : f
          ),
        };
      });
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? '已吸附至成品标准模数尺寸' : '未找到目标家具块',
      };
    }

    case 'set_furniture_z_max': {
      const idx = typeof payload.index === 'number' ? payload.index : -1;
      const zMax = Math.max(1200, Math.round(Number(payload.z_max_mm) || 2200));
      const res = updateProposalInDoc(doc, proposalId, (p) => {
        if (!p.furniture_blocks[idx]) return p;
        return {
          ...p,
          furniture_blocks: p.furniture_blocks.map((f, i) =>
            i === idx ? { ...f, z_max_mm: zMax } : f
          ),
        };
      });
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? `已将定制柜顶标高降至 +${zMax}mm 避让横梁` : '未找到目标柜体',
      };
    }

    case 'shift_mep_adjacent_side': {
      const mepIdx = typeof payload.mepIndex === 'number' ? payload.mepIndex : -1;
      const furnIdx = typeof payload.furnitureIndex === 'number' ? payload.furnitureIndex : -1;
      const res = updateProposalInDoc(doc, proposalId, (p) => {
        const mp = p.mep_points?.[mepIdx];
        const furn = p.furniture_blocks[furnIdx];
        if (!mp || !furn || !p.mep_points) return p;
        const rad = ((furn.rotation_deg % 360) * Math.PI) / 180;
        const shiftDist = furn.width / 2 + 160;
        const nextPos: [number, number] = [
          Math.round(furn.insert_point[0] + Math.cos(rad) * shiftDist),
          Math.round(furn.insert_point[1] + Math.sin(rad) * shiftDist),
        ];
        return {
          ...p,
          mep_points: p.mep_points.map((item, i) =>
            i === mepIdx ? { ...item, position: nextPos, source: 'manual' } : item
          ),
        };
      });
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? '已将水电点位外移至邻柜/侧方安全区' : '未找到目标点位',
      };
    }

    case 'upgrade_mep_splashproof': {
      const mepIdx = typeof payload.mepIndex === 'number' ? payload.mepIndex : -1;
      const res = updateProposalInDoc(doc, proposalId, (p) => {
        if (!p.mep_points?.[mepIdx]) return p;
        return {
          ...p,
          mep_points: p.mep_points.map((item, i) =>
            i === mepIdx
              ? {
                  ...item,
                  kind: 'socket_splashproof',
                  label: item.label.includes('防溅') ? item.label : `${item.label}(IP44防溅)`,
                  source: 'manual',
                }
              : item
          ),
        };
      });
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? '已升级为 IP44 防水防溅盒插座' : '未找到目标插座',
      };
    }

    case 'solve_layout_collisions': {
      const res = updateProposalInDoc(doc, proposalId, (p) =>
        enforceAndSolveProposal(doc.base_structure, p)
      );
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated ? '已执行布局自动防碰撞求解' : '无需调整',
      };
    }

    default:
      return {
        document: doc,
        changed: false,
        summary: `暂不支持的自动修复动作: ${actionType}`,
      };
  }
}

/**
 * Pure immutable reducer for Yellow-card inline measured-value verification.
 * Updates the referenced field in `BimDocument` and upgrades its provenance to `'verified'`,
 * causing the unified rule engine to immediately re-evaluate (either resolving or escalating to Red).
 */
export function applyVerifyActionToDocument(
  doc: BimDocument,
  proposalId: string,
  verifyAction: BimVerifyAction,
  measuredValue: number
): AuditMutationResult {
  if (!Number.isFinite(measuredValue)) {
    return { document: doc, changed: false, summary: '请输入有效的毫米数值' };
  }
  const rounded = Math.round(measuredValue);

  switch (verifyAction.targetType) {
    case 'meta': {
      if (verifyAction.field === 'slab_height_mm') {
        const clamped = Math.max(2200, Math.min(4500, rounded));
        return {
          document: {
            ...doc,
            meta: {
              ...doc.meta,
              slab_height_mm: clamped,
              slab_height_source: 'verified',
            },
          },
          changed: true,
          summary: `已核实全屋层高为 ${clamped}mm (verified)`,
        };
      }
      if (verifyAction.field === 'floor_buildup_mm') {
        const clamped = Math.max(0, Math.min(250, rounded));
        return {
          document: {
            ...doc,
            meta: {
              ...doc.meta,
              floor_buildup_mm: clamped,
              floor_buildup_source: 'verified',
            },
          },
          changed: true,
          summary: `已核实地面完成面厚度为 ${clamped}mm (verified)`,
        };
      }
      return { document: doc, changed: false, summary: '未识别的全局参数字段' };
    }

    case 'opening': {
      const res = updateOpeningAcrossDoc(
        doc,
        proposalId,
        { openingId: verifyAction.targetId },
        (op) => {
          if (verifyAction.field === 'trim_width_mm') {
            return { ...op, trim_width_mm: Math.max(0, Math.min(200, rounded)), source: 'verified' };
          }
          if (verifyAction.field === 'handle_depth_mm') {
            return { ...op, handle_depth_mm: Math.max(0, Math.min(150, rounded)), source: 'verified' };
          }
          if (verifyAction.field === 'sill_height_ld') {
            return { ...op, sill_height_ld: Math.max(0, Math.min(2200, rounded)), source: 'verified' };
          }
          // Default: height
          return { ...op, height: Math.max(400, Math.min(3000, rounded)), source: 'verified' };
        }
      );
      return {
        document: res.doc,
        changed: res.updated,
        summary: res.updated
          ? `已核实洞口 ${verifyAction.targetId} 实测值 ${rounded}mm (verified)`
          : '未找到目标洞口',
      };
    }

    case 'beam': {
      let found = false;
      const nextBeams = doc.base_structure.beams.map((b) => {
        if (b.id !== verifyAction.targetId) return b;
        found = true;
        if (verifyAction.field === 'width_lk') {
          return { ...b, width_lk: Math.max(100, Math.min(800, rounded)), source: 'verified' as const };
        }
        return { ...b, height_lg: Math.max(100, Math.min(1200, rounded)), source: 'verified' as const };
      });
      if (!found) return { document: doc, changed: false, summary: '未找到目标横梁' };
      return {
        document: {
          ...doc,
          base_structure: { ...doc.base_structure, beams: nextBeams },
        },
        changed: true,
        summary: `已核实横梁 ${verifyAction.targetId} 实测尺寸 ${rounded}mm (verified)`,
      };
    }

    case 'room': {
      const clamped = Math.max(-300, Math.min(300, rounded));
      const targetProp = doc.design_proposals.find((p) => p.proposal_id === proposalId);
      const matchedPostRoom = targetProp?.post_rooms?.find((pr) => pr.id === verifyAction.targetId);
      const linkedBaseIds = new Set<string>([
        verifyAction.targetId,
        ...(matchedPostRoom?.base_room_ids || []),
      ]);

      let foundBase = false;
      const nextRooms = doc.base_structure.rooms.map((r) => {
        if (!linkedBaseIds.has(r.id)) return r;
        foundBase = true;
        return { ...r, elevation_mm: clamped, elevation_source: 'verified' as const };
      });

      let foundPost = false;
      const nextProposals = doc.design_proposals.map((p) => {
        if (p.proposal_id !== proposalId || !p.post_rooms) return p;
        return {
          ...p,
          post_rooms: p.post_rooms.map((pr) => {
            const matches =
              pr.id === verifyAction.targetId ||
              (pr.base_room_ids?.some((bid) => linkedBaseIds.has(bid)) ?? false);
            if (!matches) return pr;
            foundPost = true;
            return { ...pr, elevation_mm: clamped, elevation_source: 'verified' as const };
          }),
        };
      });

      if (!foundBase && !foundPost) {
        return { document: doc, changed: false, summary: '未找到目标房间' };
      }
      return {
        document: {
          ...doc,
          base_structure: { ...doc.base_structure, rooms: nextRooms },
          design_proposals: nextProposals,
        },
        changed: true,
        summary: `已核实房间地面高差为 ${clamped >= 0 ? `+${clamped}` : clamped}mm (verified)`,
      };
    }

    case 'mep_node': {
      let found = false;
      const nextNodes = doc.base_structure.mep_nodes.map((n) => {
        if (n.id !== verifyAction.targetId) return n;
        found = true;
        return { ...n, source: 'verified' as const };
      });
      if (!found) return { document: doc, changed: false, summary: '未找到目标管井点位' };
      return {
        document: {
          ...doc,
          base_structure: { ...doc.base_structure, mep_nodes: nextNodes },
        },
        changed: true,
        summary: `已标记管井 ${verifyAction.targetId} 为现场已核实 (verified)`,
      };
    }

    default:
      return { document: doc, changed: false, summary: '未知的核实目标类型' };
  }
}

/**
 * Reads the current numeric value referenced by a Yellow card's `verifyAction`
 * to pre-fill the inline input field accurately.
 */
export function readCurrentVerifyValue(
  doc: BimDocument,
  proposal: DesignProposal | null,
  verifyAction: BimVerifyAction
): number {
  if (typeof verifyAction.suggestedValue === 'number' && Number.isFinite(verifyAction.suggestedValue)) {
    return verifyAction.suggestedValue;
  }
  switch (verifyAction.targetType) {
    case 'meta':
      if (verifyAction.field === 'floor_buildup_mm') {
        return doc.meta.floor_buildup_mm ?? DEFAULT_FLOOR_BUILDUP_MM;
      }
      return doc.meta.slab_height_mm ?? DEFAULT_SLAB_HEIGHT_MM;
    case 'opening': {
      const op =
        doc.base_structure.openings.find((o) => o.id === verifyAction.targetId) ||
        proposal?.new_openings.find((o) => o.id === verifyAction.targetId);
      if (!op) return 2100;
      if (verifyAction.field === 'trim_width_mm') return op.trim_width_mm ?? DEFAULT_DOOR_TRIM_WIDTH_MM;
      if (verifyAction.field === 'handle_depth_mm') return op.handle_depth_mm ?? DEFAULT_DOOR_HANDLE_DEPTH_MM;
      if (verifyAction.field === 'sill_height_ld') return op.sill_height_ld;
      return op.height;
    }
    case 'beam': {
      const b = doc.base_structure.beams.find((x) => x.id === verifyAction.targetId);
      if (!b) return 350;
      return verifyAction.field === 'width_lk' ? b.width_lk : b.height_lg;
    }
    case 'room': {
      const r = doc.base_structure.rooms.find((x) => x.id === verifyAction.targetId);
      if (r && typeof r.elevation_mm === 'number') return r.elevation_mm;
      const pr = proposal?.post_rooms?.find(
        (x) => x.id === verifyAction.targetId || x.base_room_ids?.includes(verifyAction.targetId)
      );
      return pr?.elevation_mm ?? 0;
    }
    default:
      return 0;
  }
}

/**
 * Pure immutable reducer for persisting Blue site-checklist item toggle & verified note
 * directly onto `proposal.site_checklist`.
 */
/**
 * Pure immutable reducer for waiving a yellow BIM warning with a hardened numeric snapshot.
 * Only yellow issues can be waived; red issues are rejected.
 */
export function applyYellowIssueWaiver(
  doc: BimDocument,
  proposalId: string,
  issue: BimIssue,
  reason: string,
  now = Date.now()
): BimDocument {
  if (issue.severity !== 'yellow') return doc;
  const record = buildWaiverRecordForIssue(issue, reason, now);
  const res = updateProposalInDoc(doc, proposalId, (p) => ({
    ...p,
    waived_issue_ids: {
      ...(p.waived_issue_ids || {}),
      [issue.id]: record,
    },
  }));
  return res.doc;
}

/**
 * Pure immutable reducer for removing a previously saved yellow issue waiver.
 */
export function removeYellowIssueWaiver(
  doc: BimDocument,
  proposalId: string,
  issueId: string
): BimDocument {
  const res = updateProposalInDoc(doc, proposalId, (p) => {
    if (!p.waived_issue_ids || !(issueId in p.waived_issue_ids)) return p;
    const next = { ...p.waived_issue_ids };
    delete next[issueId];
    return {
      ...p,
      waived_issue_ids: Object.keys(next).length > 0 ? next : undefined,
    };
  });
  return res.doc;
}

/**
 * Pure immutable reducer for persisting Blue site-checklist item toggle & verified note
 * directly onto `proposal.site_checklist`.
 */
export function applySiteChecklistToggle(
  doc: BimDocument,
  proposalId: string,
  allRuleItems: SiteChecklistItem[],
  itemId: string,
  patch: { checked?: boolean; verifiedNote?: string }
): BimDocument {
  const res = updateProposalInDoc(doc, proposalId, (p) => {
    const merged = mergeSiteChecklistItems(allRuleItems, p.site_checklist || []);
    const nextList = merged.map((item) =>
      item.id === itemId
        ? {
            ...item,
            checked: patch.checked !== undefined ? patch.checked : item.checked,
            verifiedNote: patch.verifiedNote !== undefined ? patch.verifiedNote : item.verifiedNote,
          }
        : item
    );
    return {
      ...p,
      site_checklist: nextList,
    };
  });
  return res.doc;
}
