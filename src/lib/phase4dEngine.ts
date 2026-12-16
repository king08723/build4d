import type * as THREE from 'three';
import type { ConstructionPhase } from '../shared/bimSchema';
import type { BimIssue } from './rules/types';

export interface Phase4dStep {
  phase: ConstructionPhase;
  step: number;
  label: string;
  shortLabel: string;
  hint: string;
}

export const CONSTRUCTION_PHASE_STEPS: Phase4dStep[] = [
  {
    phase: 'demolition',
    step: 1,
    label: '1. 拆改阶段',
    shortLabel: '拆改',
    hint: '原始承重结构保护、非承重墙拆除与垃圾清运',
  },
  {
    phase: 'masonry',
    step: 2,
    label: '2. 砌筑阶段',
    shortLabel: '砌筑',
    hint: '新建轻质砖隔墙、新开门洞过梁与包立管',
  },
  {
    phase: 'mep_rough',
    step: 3,
    label: '3. 水电隐蔽',
    shortLabel: '水电',
    hint: '强弱电开槽布管、冷热水路定位与地漏排水坡度',
  },
  {
    phase: 'tiling',
    step: 4,
    label: '4. 瓦工贴砖',
    shortLabel: '瓦工',
    hint: '厨卫防水闭水、墙地砖完成面找平与过门石收口',
  },
  {
    phase: 'carpentry',
    step: 5,
    label: '5. 木工吊顶',
    shortLabel: '木工',
    hint: '全屋吊顶龙骨封板、窗帘盒预留与中央空调风口定位',
  },
  {
    phase: 'painting',
    step: 6,
    label: '6. 油漆腻子',
    shortLabel: '油漆',
    hint: '墙面冲筋找平、阴阳角顺直与乳胶漆面层涂刷',
  },
  {
    phase: 'installation',
    step: 7,
    label: '7. 安装交付',
    shortLabel: '安装',
    hint: '室内门、全屋定制柜、洁具五金、灯具与家电进场安装',
  },
];

export const PHASE_ORDER: Record<ConstructionPhase, number> = {
  demolition: 1,
  masonry: 2,
  mep_rough: 3,
  tiling: 4,
  carpentry: 5,
  painting: 6,
  installation: 7,
};

/**
 * Pure visibility-only 4D timeline switcher (zero geometry rebuild, 60fps).
 * When `activePhase === null`, restores every phase-tagged mesh to visible.
 */
export function applyPhase4dVisibility(
  root: THREE.Object3D,
  activePhase: ConstructionPhase | null,
  onlyCurrentPhase: boolean
): void {
  const targetOrder = activePhase ? PHASE_ORDER[activePhase] : null;
  root.traverse((obj) => {
    const phase = obj.userData?.phase as ConstructionPhase | undefined;
    if (!phase) return;
    if (targetOrder === null) {
      obj.visible = true;
      return;
    }
    const order = PHASE_ORDER[phase] ?? 1;
    obj.visible = onlyCurrentPhase ? order === targetOrder : order <= targetOrder;
  });
}

export function inferIssuePhase(issue: BimIssue): ConstructionPhase {
  if (issue.phase) return issue.phase;
  if (issue.ruleCode.startsWith('STR-')) return 'demolition';
  if (issue.ruleCode.startsWith('MEP-')) return 'mep_rough';
  if (issue.ruleCode.startsWith('STEP-')) return 'tiling';
  if (issue.ruleCode.startsWith('AC-') || issue.ruleCode.startsWith('BEAM-')) return 'carpentry';
  if (issue.ruleCode.startsWith('DOOR-') || issue.ruleCode.startsWith('ARC-')) return 'installation';
  return 'installation';
}

export function countIssuesForPhase(
  issues: BimIssue[],
  phase: ConstructionPhase
): { red: number; yellow: number; blue: number } {
  let red = 0;
  let yellow = 0;
  let blue = 0;
  for (const issue of issues) {
    if (issue.waived) continue;
    if (inferIssuePhase(issue) !== phase) continue;
    if (issue.severity === 'red') red += 1;
    else if (issue.severity === 'yellow') yellow += 1;
    else if (issue.severity === 'blue') blue += 1;
  }
  return { red, yellow, blue };
}
