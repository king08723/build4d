# Build4D 神经符号全自治空间规划架构（V2）冻结技术规范（RFC）

> **文档角色（Frozen Blueprint / SSOT）**：本文件是 `feat/neuro-symbolic-v2` 跨会话接力开发的**唯一冻结架构契约**。所有后续编码会话必须严格遵守本文件定义的模块边界、TypeScript 接口字段名、枚举值与数学不变量；未经人工显式批准，严禁擅自更改核心字段名或跨阶段越界修改代码。

---

## 1. 产品自治红线与核心架构目标

### 1.1 不可妥协的产品自治边界（100% Zero Runtime Human Intervention）
- **单次无状态端到端全自动闭环**：`POST /api/jobs/generate-proposals` 必须在一次无状态请求内 100% 自主完成全部推理、求解、深化同步与审计，**严禁设计任何生成中途用户提问、交互式偏好滑块或按房间弹窗选方案（Pareto Popup）**。
- **唯一最优可编辑方案输出**：固定输出 **1 套综合实用分最高的深化方案（`proposalCount: 1`）**，随附结构化三级妥协/冲突审计报告（`audit_report: AutonomousProposalAudit`），交由设计师/业主在生成后于 2D/3D 编辑器内查阅与微调。
- **单房间局部秒级重生成隔离边界**：Stage 2 的输入必须按单个改造后房间（`post_room`）严格封闭隔离，使编辑器后续触发 `POST /api/jobs/regenerate-room` 时仅重跑目标房间的语义生成与局部求解，**绝不波及或覆盖相邻房间的既有布局**。
- **严禁触碰 `parse-floorplan` 冻结核心层**：本架构仅升级 `generate-proposals` 空间规划与求解深化链路，严禁修改 5 色语义翻译与 Python `cv-vectorizer` 矢量化文件（详见根目录 [AGENTS.md](../../AGENTS.md)）。

### 1.2 解决的四项 V1 架构根因缺陷
1. **移除 `compactBaseJson` 载荷稀释**：由 Stage 0 拓扑编译器输出房间内表面净长、门洞摆幅区间与曼哈顿管距，输入 Token 缩减 60% 以上，LLM 全程**零毫米坐标输出**。
2. **弥合拆改前后房间多边形断层**：修复 V1 中 `ergonomicSolver.ts` 在拆改前 `base.rooms` 上求解、而 `constructionSync.ts` 在正交网格重算的 `post_rooms`（忽略斜墙且重编 ID 为 `pr_01`）上排布水电的断层；Stage 1 后统一基于半边图（原生支持正交墙 + 45 度异形斜墙）重构 `post_rooms` 作为 Stage 2/3/4 唯一几何基准。
3. **升级为主动多源 CSP + 四轨静默锦标赛簇感知模拟退火（`ergonomicSolverV2`）**：在 Node.js / 浏览器纯 TS 环境下全屋耗时 `<= 300ms`，引入 100mm 占据栅格 A* 动线连通性、三点分段弹性净距曲线与功能簇刚体对齐，彻底消除 V1 被动 AABB 推挤打散组合家具或乱缩非标尺寸的问题。
4. **严禁静默删减核心家具（No-Silent-Deletion Policy）**：求解器在任何轨道下**严禁为了凑零报错而静默删除 `must_have` 核心家具**（床、主衣柜、灶台、水槽、冰箱、马桶、淋浴/洗手台）；极端极限户型无零冲突解时，必须输出最小伤害可用布局并在 `audit_report.hard_conflicts` 中显式标红。

---

## 2. 全栈代码库耦合审计与强制兼容规范

任何会话在修改或新增模块时，必须遵守下表已核实的下游耦合约束：

| 模块路径 | 既有复用资产 | 隐藏耦合点（源码实测） | 强制兼容动作 |
| --- | --- | --- | --- |
| `src/server/services/spatialPlanner.ts` | `runCotSpatialPlanning` 入口与 V1 常量 | `src/lib/__tests__/spatialPlanner.test.ts` 直接导入了 `PROPOSAL_ITEM_GEMINI_SCHEMA`、`SPATIAL_PLANNER_SYSTEM_PROMPT`、`buildBaseContextSummary`、`buildMainProposalPrompt`、`buildSingleProposalOpenAiJsonHint` | **保留全部 V1 导出符号一字不改**；新建 `spatialPlannerV2.ts`，由环境变量 `SPATIAL_PLANNER_ENGINE=v1\|v2`（及可选参数 `plannerEngine`）路由切换 |
| `src/lib/roomTopology.ts` & `src/lib/wallGeometry.ts` | `getActiveWallSegments`、`getActiveOpenings`、`extractMinimalRoomPolygonsFromWalls`（`L695-865` 半边图面提取，已支持斜墙） | `reconstructPostRenovationRooms`（`L310-570`）目前使用正交网格洪水填充，忽略斜墙且易跨垭口漏水回退；`constructionSync.ts:L456` 依赖 `post_rooms[].base_room_ids` 做标高双向同步 | 升级 `reconstructPostRenovationRooms` 优先采用半边图 + 门洞虚拟封口重构闭合面，保留 `base_room_ids` 面积权重映射，确保正交与异形斜墙户型统一生成稳定 `post_rooms` |
| `src/shared/cadBlocks.ts` 及 5 个下游消费方 | 25 个既有图块、`dxfExporter.ts:L365` 与 `CadCanvas.tsx:L3615` 动态遍历 `primitives` | 1. `bim3dCatalog.ts:L81` 用硬编码 `switch` 决定 3D 高度，未命中图块退化为 `750mm` 高（破坏 3D 梁碰/门顶校核）；2. `boqCalculator.ts:L428` 用前缀匹配定制柜算量；3. `renderCameraSolver.ts:L740` 用前缀正则定位相机焦点；4. `ergonomicRules.ts:L525` 对所有 `DINING` 强制前后双侧 750mm 拉椅净距 | 1. 新增分档/形态图块必须沿用标准前缀（`SOFA_*`、`COFFEE_TABLE_*`、`TV_CONSOLE_*`、`DINING_*`、`BED_*`、`NIGHTSTAND_*`、`WARDROBE_*`、`KITCHEN_COUNTER_*`、`FRIDGE_*`、`VANITY_*`、`SHOWER_*`、`TOILET_*`、`SHOE_CABINET_*`、`SIDEBOARD_*`、`DESK_*`、`BOOKSHELF_*`、`TATAMI_*`）；2. `bim3dCatalog.ts` 升级为元数据驱动并加全覆盖单测；3. `ergonomicRules.ts` 读取 `wallBackedSeat` 免除卡座靠墙侧拉椅校验，读取 `clearanceZone.frontMm` 区分推拉门与平开门衣柜 |
| `src/lib/ergonomicSolver.ts` | `evaluateProposalCompliance`、`evaluateClearanceZones`、`enforceAndSolveProposal` | `triColorAuditActions.ts:L430` 与 `useBimMutations.ts:L2279` 在浏览器端点击「自动避让求解」时同步调用求解函数；`@flatten-js/core` 布尔求交若放入 SA 内循环会超时 | `src/lib/solver/*` 必须为 **100% 纯 TypeScript（零 Node 原生/sharp 依赖）**，SA 内循环使用零分配 OBB 分离轴定理（SAT）与 `Uint8Array` 位图 A*，仅在终局精修和审计时调用 `@flatten-js/core` |
| `src/lib/constructionSync.ts` / `mepAutoGenerator.ts` / `ceilingSolver.ts` | `computeUpstreamFingerprint`、`source === 'manual'` 手动锁定合并、A-08 铺贴求解 | `mepAutoGenerator.ts:L445` 盲打双侧床头插座，遇到单侧贴墙床或紧邻高柜时易触发 `MEP-04` 柜体遮挡红牌；`ceilingSolver.ts` 未绑定功能簇焦点轴线 | 为水电与吊顶求解器增加可选语义输入（`focalAxes?: ClusterFocalAxis[]`，缺省时自动回退至现有几何启发式，保证旧方案点击「同步深化图」完全兼容） |
| `src/server/providers/visionAdapter.ts` | Gemini `responseSchema` 流式输出、OpenAI SSE 空闲超时与三级 HTTP 400 自动降级 | Gemini `Schema` 不支持动态字典 Key（`Record<string, T>`）与复杂多态 `oneOf`；BYOK 网关高并发易报 HTTP 429 | 所有 Gemini `Schema` 仅用固定字段 `Type.OBJECT` + `Type.ARRAY` + 字符串 `enum` + `nullable: true` + `propertyOrdering`；Stage 2 内置 `pLimit(3)` 受控并发信号量与确定性 JSON 修复层 |
| `src/shared/bimSchema.ts` & `src/shared/bimNormalizer.ts` | `DesignProposal`、`normalizeBimDocument`、`useAiPipeline.ts` `{ proposals: DesignProposal[] }` 契约 | `useAiPipeline.ts:L459` 读取 `payload.proposals[0]`；旧存档从 SQLite / localStorage 加载时经过 `normalizeBimDocument` | 保持 API 返回 `{ proposals: [winnerProposal] }` 不变；所有新增字段在 `DesignProposal` 与 `FurnitureBlock` 上均为可选字段（`?`），并在 `bimNormalizer.ts` 中做幂等安全清洗 |

---

## 3. 冻结核心 TypeScript 接口契约（Stage 0 – Stage 4）

### 3.1 Stage 0 — 几何与语义墙段拓扑编译器（`src/lib/topologyCompiler.ts`）

```ts
import type {
  BaseStructure,
  BimMeta,
  DesignProposal,
  MepNodeType,
  Point2D,
  RoomFinishOffset,
  RoomFunctionKind,
} from '../shared/bimSchema';

export interface WallOpeningInterval {
  opening_id: string;
  kind:
    | 'door'
    | 'entry_door'
    | 'sliding_door'
    | 'archway'
    | 'window'
    | 'bay_window'
    | 'french_window';
  s_start_mm: number;
  s_end_mm: number;
  width_mm: number;
  sill_height_mm: number;
  swing_into_this_room: boolean;
  door_keepout_depth_mm: number;
}

export interface WallMepDistanceSummary {
  nearest_sewage_stack?: { node_id: string; dist_mm: number };
  nearest_flue?: { node_id: string; dist_mm: number; crosses_load_bearing: boolean };
  nearest_water_or_drain?: { node_id: string; dist_mm: number };
}

export interface SemanticWallSegment {
  segment_id: string;         // 格式: "<room_id>_<cardinal>_<source_wall_id>_<idx>"
  source_wall_id: string;
  room_id: string;
  cardinal_hint: 'N' | 'S' | 'E' | 'W' | 'NE' | 'NW' | 'SE' | 'SW';
  inner_start: Point2D;       // 已扣半墙厚与 RoomFinishOffset.wall_mm 的室内完成面起点
  inner_end: Point2D;         // 室内完成面终点
  inward_normal: Point2D;     // 指向房间内部的单位法向量
  back_rotation_deg: number;  // 家具背贴该墙（本地 -Y 贴墙，+Y 朝室内）时的 rotation_deg
  clear_length_mm: number;
  usable_solid_spans_mm: Array<{ s0: number; s1: number; length_mm: number }>;
  is_load_bearing: boolean;
  is_exterior_or_shear: boolean;
  demolishable: boolean;
  has_window: boolean;
  has_door: boolean;
  usable_for_tall_cabinet: boolean;
  usable_for_bed_head: boolean;
  openings: WallOpeningInterval[];
  manhattan_mep_dist_mm: WallMepDistanceSummary;
}

export interface RoomPortalEdge {
  portal_id: string;
  opening_id?: string;
  kind: 'hinged_door' | 'sliding_door' | 'entry_door' | 'open_span';
  room_a_id: string;          // 入户门外侧记为 'EXTERIOR'
  room_b_id: string;
  threshold_center: Point2D;
  threshold_segment: [Point2D, Point2D];
  clear_passage_mm: number;
}

export interface CompiledRoomTopology {
  room_id: string;
  label: string;
  function_kind: RoomFunctionKind;
  base_room_ids: string[];
  area_m2: number;
  elevation_mm: number;
  is_wet_zone: boolean;
  polygon: Point2D[];
  primary_clear_box: { minX: number; minY: number; maxX: number; maxY: number };
  primary_clear_width_mm: number;
  primary_clear_depth_mm: number;
  is_concave: boolean;
  has_oblique_wall: boolean;
  finish_offset: RoomFinishOffset;
  net_ceiling_height_mm: number;
  wall_segments: SemanticWallSegment[];
  portals: RoomPortalEdge[];
  adjacent_room_ids: string[];
  mep_nodes_in_or_near: Array<{
    id: string;
    type: MepNodeType;
    center: Point2D;
    dist_mm: number;
    in_room: boolean;
  }>;
}

export interface CompiledFloorplanTopology {
  usable_area_m2: number;
  slab_height_mm: number;
  demolishable_wall_ids: string[];
  load_bearing_wall_ids: string[];
  rooms: CompiledRoomTopology[];
  portals: RoomPortalEdge[];
}
```

### 3.2 领域资产注册表（`src/lib/domain/*` & `src/shared/cadBlocks.ts`）

#### A. `CadBlockDefinition` 扩展可选元数据（`src/shared/cadBlocks.ts`）
```ts
export type CatalogSizeTier = 'compact' | 'standard' | 'generous';

export type Block3DFamily =
  | 'sofa'
  | 'sofa_l'
  | 'coffee_table'
  | 'tv_console'
  | 'dining_table'
  | 'dining_banquette'
  | 'island'
  | 'bed'
  | 'tatami_bed'
  | 'nightstand'
  | 'tall_cabinet'
  | 'desk'
  | 'toilet'
  | 'vanity'
  | 'shower'
  | 'kitchen_counter'
  | 'fridge'
  | 'low_appliance'
  | 'washer_tower'
  | 'wall_ac';

export interface CadBlockDefinition {
  // ...保留全部既有字段...
  sizeTier?: CatalogSizeTier;
  /** 形态替换组 ID（如 'wardrobe_1800' 下包含平开门 WARDROBE_1800 与推拉门 WARDROBE_SLIDING_1800） */
  morphGroup?: string;
  doorClearanceMode?: 'swing' | 'sliding' | 'none';
  /** 为 true 时（如靠墙卡座餐桌），本地 -Y 背侧紧贴实墙，免除背侧拉椅净距校核 */
  wallBackedSeat?: boolean;
  /** 元数据驱动的 3D 构件族，供 bim3dCatalog.ts 统一生成精确 3D 高度与子部件 */
  family3d?: Block3DFamily;
}
```

#### B. 中国住宅三点弹性净距曲线表（`src/lib/domain/ergonomicBenchmarksZh.ts`）
```ts
export interface ElasticClearanceCurve {
  id: string;
  label_zh: string;
  hard_min_mm: number;        // Tier 0 物理安全死线（低于此值计入硬冲突）
  compromise_min_mm: number;  // Tier 1 实用妥协下限（[compromise_min, comfort_target) 为温和线性代价）
  comfort_target_mm: number;  // 舒适基准值（>= 此值零惩罚）
  weight_compromise: number;
  weight_tight: number;
}
```

基准静态初始值（支持在离线校准检查点微调）：
- `kitchen_aisle`: `[700, 800, 950]`
- `bed_accessible_side`: `[420, 480, 550]`
- `wardrobe_swing_front`: `[520, 580, 680]`
- `wardrobe_sliding_front`: `[420, 460, 550]`
- `dining_chair_pullout`: `[580, 680, 800]`
- `toilet_front`: `[420, 500, 600]`
- `toilet_side_center`: `[350, 380, 450]`
- `vanity_front`: `[480, 550, 650]`
- `shower_entry_front`: `[450, 520, 600]`
- `primary_ldk_walkway`: `[700, 820, 1000]`
- `sofa_to_coffee_table`: `[320, 380, 450]`

#### C. 30 类参数化功能簇（`src/lib/domain/clusterTemplates.ts`）与 45 类房间原型（`src/lib/domain/archetypeRegistry.ts`）
- `CLUSTER_TEMPLATES`（不少于 30 个）：涵盖会客簇（4）、就餐与岛台簇（4）、睡眠与榻榻米簇（5）、衣柜与储物簇（4）、厨房洗切炒与高柜簇（5）、卫浴与洗烘簇（5）、书房与玄关簇（3），每个簇显式声明 `members`（主锚点构件 + 从属刚体/半刚体偏移构件）、`tiers: { compact, standard, generous }` 真实图块映射及 Track B `morphVariants`。
- `ROOM_ARCHETYPE_REGISTRY`（不少于 45 个）：覆盖客餐厨 LDK（9）、主卧套房（7）、紧凑次卧/儿童房/榻榻米/长辈房（8）、独立书房/多功能房（4）、厨房（7）、卫生间二/三分离与紧凑暗卫（6）、玄关与阳台（4），每个原型定义适用净尺寸上下界、必选/可选簇组合与主轴朝向偏好。

### 3.3 Stage 1 — 宏观结构拆改与分区 IR（`src/shared/spatialIrSchema.ts`）

```ts
export interface ParametricWallPointAnchor {
  anchor_kind: 'on_wall_ratio' | 'align_wall_endpoint';
  wall_id: string;
  /** on_wall_ratio 时取值 0..1 */
  ratio?: number | null;
  offset_mm?: number | null;
  /** align_wall_endpoint 时取值 'start' | 'end' */
  endpoint?: 'start' | 'end' | null;
  /** align_wall_endpoint 时正交投射到的目标墙 ID */
  project_onto_wall_id?: string | null;
}

export interface MacroRenovationIR {
  strategy_summary_zh: string;
  demolish_actions: Array<{
    wall_id: string;
    mode: 'full' | 'partial_span';
    start_ratio?: number | null;
    end_ratio?: number | null;
    reason_zh: string;
  }>;
  new_partitions: Array<{
    temp_wall_id: string;
    start_anchor: ParametricWallPointAnchor;
    end_anchor: ParametricWallPointAnchor;
    thickness_mm: number;
    material: 'light_brick' | 'gypsum_board' | 'glass_partition';
    purpose_zh: string;
  }>;
  opening_modifications: Array<{
    action: 'add_door' | 'convert_to_sliding' | 'flip_swing' | 'close_opening';
    target_wall_id: string;
    target_opening_id?: string | null;
    anchor_mode?: 'center' | 'offset_from_start' | 'offset_from_end' | null;
    offset_mm?: number | null;
    door_type?: 'door' | 'sliding_door' | 'archway' | null;
    width_mm?: number | null;
    swing_dir?: 'left_in' | 'right_in' | 'left_out' | 'right_out' | null;
  }>;
  room_function_overrides: Array<{
    base_room_id: string;
    target_function: RoomFunctionKind;
    target_label_zh: string;
  }>;
}
```
*注：所有可选字段同时兼容 `undefined` 与 `null`，以便 1:1 映射 Gemini `@google/genai` 的 `nullable: true` `Schema` 与 OpenAI `json_object`。*

### 3.4 Stage 2 — 并发单房间语义场景图 IR（`src/shared/spatialIrSchema.ts`）

```ts
export type RelativeRelationKind =
  | 'opposite_aligned'
  | 'in_front_of'
  | 'flanking_left'
  | 'flanking_right'
  | 'adjacent_along_wall'
  | 'perpendicular_corner'
  | 'avoid_facing_portal';

export interface SemanticFurnitureNode {
  node_id: string;
  cluster_id?: string | null;
  semantic_role: string;
  block_name: string;
  size_tier: 'compact' | 'standard' | 'generous';
  requirement_level: 'must_have' | 'optional';
  wall_anchor: {
    mode: 'flush_wall' | 'freestanding_coupled';
    preferred_segment_id?: string | null;
    fallback_segment_ids: string[];
    along_wall_preference:
      | 'center'
      | 'near_start'
      | 'near_end'
      | 'near_window'
      | 'away_from_door';
  };
  facing_target?: {
    kind: 'node' | 'wall_segment' | 'room_interior';
    target_id?: string | null;
  } | null;
  relative_constraints: Array<{
    relation: RelativeRelationKind;
    target_id: string;
    preferred_gap_mm?: number | null;
  }>;
}

export interface CirculationIntent {
  primary_path_pairs: Array<{ from_id: string; to_id: string }>;
  keep_window_access_clear: boolean;
  privacy_shield_from_portal_id?: string | null;
}

export interface RoomSemanticLayoutIR {
  room_id: string;
  selected_archetype_id: string;
  layout_rationale_zh: string;
  preferred_tier: 'compact' | 'standard' | 'generous';
  nodes: SemanticFurnitureNode[];
  circulation_intent: CirculationIntent;
}
```

### 3.5 Stage 3 — 自治主动求解器与四轨锦标赛（`src/lib/solver/ergonomicSolverV2.ts`）

#### 三点分段弹性惩罚公式（纯文本规范）
```text
给定实测完成面净距 d (mm) 与曲线 [hard_min, compromise_min, comfort_target]:

1) d < hard_min:
   tier0Violations += 1
   penalty = 100000 + 50 * (hard_min - d) * (hard_min - d)

2) hard_min <= d < compromise_min:
   v = (compromise_min - d) / max(1, compromise_min - hard_min)
   penalty = weight_compromise + weight_tight * (v * v)

3) compromise_min <= d < comfort_target:
   u = (comfort_target - d) / max(1, comfort_target - compromise_min)
   penalty = weight_compromise * u

4) d >= comfort_target:
   penalty = 0
```

#### 四轨静默锦标赛选优公式（中国住宅实用主义偏好）
- **Track A（标准舒适轨）**：原始形态 + 标准档位 + 追求 `comfort_target_mm`。
- **Track B（形态智变轨）**：平开门衣柜切换推拉门衣柜（`WARDROBE_SLIDING_*`）、常规餐桌椅切换靠墙卡座（`DINING_BANQUETTE_*`）、生成室内门改推拉/外开建议。
- **Track C（实用妥协轨）**：启用 `[compromise_min_mm, comfort_target_mm)` 实用通道带（如 800–850mm 厨房过道、次卧双人床单侧贴实墙并省去贴墙侧可选床头柜），100% 保住核心家具尺寸与储物量。
- **Track D（模数降档与最小伤害兜底轨）**：沿 `clusterTemplates` 降档（`generous -> standard -> compact`），仅裁剪 `optional` 节点；**绝对禁止删除任何 `must_have` 节点**。

```text
TrackUtilityScore =
    1000
  - 450 * tier0HardConflictCount
  + 180 * preservedMustHaveRatio          (恒为 1.0，由不变量强校验)
  +  75 * storageCapacityRetentionRatio
  +  45 * optionalItemsRetentionRatio
  -  35 * normalizedTightWarningPenalty
  -  12 * normalizedPracticalCompromisePenalty
  +  25 * tier2AestheticAndAxisScore
```

### 3.6 Stage 4 — 三级自治审计报告与语义焦点轴线（`src/shared/bimSchema.ts` & `src/lib/autonomousAudit.ts`）

```ts
export type AutonomousAuditLevel = 'hard_conflict' | 'tight_warning' | 'practical_compromise';

export interface AutonomousAuditEntry {
  id: string;
  level: AutonomousAuditLevel;
  room_id: string;
  room_label: string;
  rule_code: string;
  winning_track: 'A' | 'B' | 'C' | 'D';
  actual_mm?: number;
  standard_mm?: number;
  focus_point: Point2D;
  dimension_line?: { p1: Point2D; p2: Point2D; actualMm: number; requiredMm: number };
  related_block_names: string[];
  summary_zh: string;
  suggested_manual_fix_zh?: string;
}

export interface ProposalSelfScores {
  overall: number;
  feasibility: number;
  ergonomics: number;
  circulation: number;
  storage_efficiency: number;
  daylight_sightline: number;
}

export interface AutonomousProposalAudit {
  engine_version: 'neuro_symbolic_v2';
  generated_at: number;
  upstream_fingerprint: string;
  solver_elapsed_ms: number;
  winning_track_by_room: Record<string, 'A' | 'B' | 'C' | 'D'>;
  scores: ProposalSelfScores;
  hard_conflicts: AutonomousAuditEntry[];
  tight_warnings: AutonomousAuditEntry[];
  practical_compromises: AutonomousAuditEntry[];
}

export interface ClusterFocalAxis {
  room_id: string;
  cluster_id: string;
  kind: 'living_seating' | 'dining_table' | 'bed_headboard' | 'study_desk' | 'kitchen_work_line';
  center: Point2D;
  primary_dir: Point2D;
  anchor_furniture_indices: number[];
  surviving_nightstand_indices?: number[];
}
```

`DesignProposal` 新增可选字段（`src/shared/bimSchema.ts`）：
- `audit_report?: AutonomousProposalAudit`
- `room_semantic_irs?: Record<string, RoomSemanticLayoutIR>`
- `focal_axes?: ClusterFocalAxis[]`
- `planner_engine?: 'v1' | 'v2'`

`FurnitureBlock` 新增可选字段（`src/shared/bimSchema.ts`）：
- `semantic_node_id?: string`
- `cluster_id?: string`
- `semantic_role?: string`
- `requirement_level?: 'must_have' | 'optional'`
- `morphed_from?: string`
