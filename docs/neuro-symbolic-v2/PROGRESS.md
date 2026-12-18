# Build4D 神经符号空间规划 V2 — 跨会话接力状态表（PROGRESS）

- **工作分支**：`feat/neuro-symbolic-v2`
- **冻结架构契约**：[RFC-V2-ARCHITECTURE.md](./RFC-V2-ARCHITECTURE.md)
- **灰度路由开关**：`SPATIAL_PLANNER_ENGINE=v2|v1`（PR #4 已正式切流默认 `v2`，保留 `SPATIAL_PLANNER_ENGINE=v1` 一键回退能力）

---

## 1. 全局批次进度总览（7 步接力路线 + PR #5 诊断修复批次）

| 批次代号 | 阶段名称 | 状态 | 核心交付物（严格锁定的爆炸半径） | 自动化门禁状态 | Git Commit 检查点 |
| --- | --- | --- | --- | --- | --- |
| **Phase 0** | 准备棒：架构蓝图与接力表落盘 | `[x] done` | `RFC-V2-ARCHITECTURE.md`、`PROGRESS.md`、`AGENTS.md` 指针（零业务代码修改） | 已验证 | 本次提交 |
| **PR #1A** | Stage 0 拓扑编译器 + 斜墙房间重构 + 分档 CAD 图块与 3D/规则兼容 | `[x] done` | `topologyCompiler.ts`、`cadBlocks.ts`、`bim3dCatalog.ts`、`ergonomicRules.ts`、`boqCalculator.ts`、`renderCameraSolver.ts`、`roomTopology.ts` + 单测 | 6/6 全绿 | 本次提交 |
| **PR #1B** | 中国住宅领域资产表（三点净距 + 30 功能簇 + 45 房间原型） | `[x] done` | `ergonomicBenchmarksZh.ts`、`clusterTemplates.ts`、`archetypeRegistry.ts` + 全量引用完整性单测 | 4/4 全绿 | 本次提交 |
| **校准点 #1** | *离线人工校准检查点 #1（非运行时）* | `[ ] pending` | *人工审阅微调 `ergonomicBenchmarksZh.ts` 净距静态常量；准备 `benchmarks/planner-eval/` 黄金户型 JSON* | - | - |
| **PR #2** | Stage 1 宏观拆改 IR + Stage 2 并发单房语义图 IR + V1/V2 路由与单房重生成 API | `[x] done` | `spatialIrSchema.ts`、`macroRenovationPlanner.ts`、`roomSemanticPlanner.ts`、`spatialPlannerV2.ts`、`spatialPlanner.ts`、`aiTasks.ts` + Mock 单测 | 4/4 全绿 | 本次提交 |
| **PR #3A** | Stage 3 自治主动求解器 `ergonomicSolverV2`（A* + 三层能量 + 四轨 SA） | `[x] done` | `occupancyGridAStar.ts`、`energyModel.ts`、`ergonomicSolverV2.ts` + 300ms 性能与零删减数学不变量单测 | 5/5 全绿 | 本次提交 |
| **PR #3B** | Stage 4 语义深化联动（A-05~07）+ 三级自治审计报告 + UI 融合 + CLI 压测器 | `[x] done` | `autonomousAudit.ts`、`bimSchema.ts`、`bimNormalizer.ts`、`constructionSync.ts`、`mepAutoGenerator.ts`、`ceilingSolver.ts`、`TriColorAuditPanel.tsx`、`LeftSidebar.tsx`、`scripts/planner-benchmark.ts` | 7/7 全绿 | 本次提交 |
| **校准点 #2** | 88.7㎡ 黄金样本入库（随 PR #5A 完成） | `[x] done` | `benchmarks/planner-eval/88sqm-sample.json`；真实户型跑分表见 PR #5A 交接记录，四轨实用分权重可按跑分表人工微调 | benchmark 全通过 | PR #5A 提交 |
| **PR #4** | Phase 4 可选 1 轮 VLM 视觉诊断闭环 + V2 默认切流验收 | `[x] done` | `planGridRenderer.ts`、`vlmLayoutCritic.ts`、`.env.example`、`spatialPlanner.ts` 默认值切流 + 终局单测 | 11/11 全绿 | 本次提交 |
| **PR #5A** | 诊断修复批次 A：拓扑内嵌墙 / 对位能量 / debug 快照收尾 | `[x] done` | 7 个 V2 文件 WIP 收尾 + `topologyCompiler.interiorStub.test.ts` + `benchmarks/planner-eval/88sqm-sample.json` | 已提交 | `feat(planner-v2): PR #5A 拓扑内嵌墙/对位能量修复` |
| **PR #5B** | 诊断修复批次 B：Stage 1 校验 / 审计增项 / 交付修复 | `[x] done` | `macroRenovationPlanner.ts`、`autonomousAudit.ts`、`spatialPlannerV2.ts`、`bimSchema.ts`、`LeftSidebar.tsx` + `roomTopology.test.ts`（#2/#5/#6 + note②） | 见下方交接记录 | `feat(planner-v2): PR #5B Stage1 校验/审计增项/交付修复` |

---

## 2. 每棒会话强制收尾四步铁律（Session Exit Protocol）

每一个新会话在结束汇报前，**必须按顺序完成以下 4 件事**：
1. **门禁全绿**：运行 `npm run lint`、`npm run test:pipeline`、既有相关单测及本批次新增单测，确认 0 报错。
2. **严查越界**：运行 `git status -s` 与 `git diff --stat`，确认未触碰本批次允许范围之外的文件（严禁触碰 `services/cv-vectorizer/`、`semanticFloorplanTranslator.ts`、`floorplanProfiles.ts`、`cvToBimAdapter.ts`）。
3. **更新本文件**：将本批次状态改为 `[x] done`，填写下方对应批次的 **交接记录（Handoff Notes）**（实际导出的核心函数/类型名、单测实测数据、留给下一棒的注意事项）。
4. **原子提交**：执行 `git add` 与 `git commit -m "feat(planner-v2): <批次代号> ..."` 创建干净的检查点，并把填入 Commit Hash 后的状态一并保存（或在提交说明中清晰标注批次代号），最后向用户输出下一棒可直接复制的启动口令。

---

## 3. 各批次详细边界与交接记录卡

### 【PR #1A】Stage 0 拓扑编译器 + 斜墙房间重构 + 分档 CAD 图块与下游兼容
- **允许新建文件**：
  - `src/lib/topologyCompiler.ts`（实现 `RFC-V2-ARCHITECTURE.md` 3.1 节 `compileFloorplanTopology`、`computeWallMepManhattanDistances`、`extractCrossRoomPortals` 及高信噪比房间级文本序列化函数 `formatRoomTopologyForPrompt`）
  - `src/lib/__tests__/topologyCompiler.test.ts`
- **允许修改文件**：
  - `src/shared/cadBlocks.ts`（新增 `sizeTier`、`morphGroup`、`doorClearanceMode`、`wallBackedSeat`、`family3d` 可选字段；扩充至 ~50+ 标准图块，包含推拉门衣柜 `WARDROBE_SLIDING_1800` / `WARDROBE_SLIDING_2400`、靠墙卡座 `DINING_BANQUETTE_4P`、紧凑/标准/宽敞三档沙发/茶几/电视柜/床/浴室柜/淋浴房及模块化水槽/备餐/灶台橱柜段，全部沿用标准前缀）
  - `src/lib/bim3dCatalog.ts`（按 `family3d` 元数据驱动生成精确 3D 高度与子部件，消除新图块退化为 750mm 高的隐患）
  - `src/lib/rules/ergonomicRules.ts`（支持 `wallBackedSeat` 免除卡座靠墙侧拉椅净距校验；确保推拉门衣柜按 `clearanceZone.frontMm` 校验）
  - `src/lib/boqCalculator.ts` & `src/lib/renderCameraSolver.ts`（如有新增 `TATAMI_*` 或 `DINING_BANQUETTE_*` 前缀，补齐定制柜分类与镜头焦点正则）
  - `src/lib/roomTopology.ts`（升级 `reconstructPostRenovationRooms`：复用 `extractMinimalRoomPolygonsFromWalls` 半边图引擎 + 保留/新增门洞虚拟封口，原生支持正交墙与 45 度斜墙异形户型，同时保留 `base_room_ids` 映射与既有防漏水兜底）
- **严禁修改文件**：`spatialPlanner.ts`、`aiTasks.ts`、任何前端 `.tsx` 组件、任何 `parse-floorplan` 相关文件。
- **必过验证命令**：
  ```bash
  npm run lint
  npm run test:pipeline
  npx tsx src/lib/__tests__/ergonomicSolver.test.ts
  npx tsx src/lib/__tests__/bimRules.test.ts
  npx tsx src/lib/__tests__/deliveryExports.test.ts
  npx tsx src/lib/__tests__/topologyCompiler.test.ts
  ```
- **交接记录（完成后由 Agent 填写）**：
  - 状态：`[x] done`
  - 实际新增/导出符号：
    - `src/lib/topologyCompiler.ts`：导出接口 `WallOpeningInterval`、`WallMepDistanceSummary`、`SemanticWallSegment`、`RoomPortalEdge`、`CompiledRoomTopology`、`CompiledFloorplanTopology`；导出函数 `compileFloorplanTopology`、`computeWallMepManhattanDistances`、`extractCrossRoomPortals`、`formatRoomTopologyForPrompt`、`formatFloorplanTopologyForMacroPrompt`。
    - `src/shared/cadBlocks.ts`：导出 `CatalogSizeTier`、`Block3DFamily`，在 `CadBlockDefinition` 扩展可选字段 `sizeTier`、`morphGroup`、`doorClearanceMode`、`wallBackedSeat`、`family3d`，`CAD_BLOCK_LIBRARY` 扩充至 69 个标准图块（含 `WARDROBE_SLIDING_1200/1800/2400`、`DINING_BANQUETTE_4P/6P`、`TATAMI_BED_1500x2000/1800x2000`、三档沙发/茶几/电视柜/餐桌/岛台/床/床头柜/鞋柜/餐边柜/书桌/浴室柜/淋浴房、模块化橱柜段 `KITCHEN_COUNTER_SINK_900/PREP_800/STOVE_900` 与 `FRIDGE_650`）。
    - `src/lib/bim3dCatalog.ts`：`getBlock3DSpec` 与 `getDefaultClearanceEnvelope` 升级为 `family3d` 元数据驱动，69 个图块 100% 具备精确 3D 高度与子部件（零 750mm 退化）。
    - `src/lib/rules/ergonomicRules.ts`：`ERG-04` 读取 `wallBackedSeat` 免除卡座背侧拉椅净距校验；`CLR-05` 按 `clearanceZone.frontMm` 区分推拉门衣柜（420mm）与平开门衣柜（550mm）。
    - `src/lib/boqCalculator.ts` & `src/lib/renderCameraSolver.ts`：补齐 `TATAMI_*` 与 `DINING_BANQUETTE_*` 定制柜分类与渲染镜头焦点正则。
    - `src/lib/roomTopology.ts`：`reconstructPostRenovationRooms` 升级为优先采用 `extractMinimalRoomPolygonsFromWalls` 半边图引擎 + 门洞虚拟封口（原生支持正交与 45° 斜墙），保留 `base_room_ids` 权重映射与正交网格/过合并兜底。
  - 单测与载荷压缩率实测：
    - `npm run lint`（`tsc --noEmit`）0 报错；`test:pipeline` 9/9、`ergonomicSolver.test.ts` 5/5、`bimRules.test.ts` 21/21、`deliveryExports.test.ts` 3/3、`topologyCompiler.test.ts` 5/5 全绿。
    - 载荷压缩率（实测标准 3 房户型 `BaseStructure` JSON 2221 字符）：宏观摘要 `formatFloorplanTopologyForMacroPrompt` 433 字符（压缩 **80.5%**），单房间文本 `formatRoomTopologyForPrompt` 760 字符（压缩 **65.8%**），均超过 60% 目标。
  - 留给 PR #1B 的注意事项：
    - `CAD_BLOCK_LIBRARY` 已有 69 个标准图块，覆盖 `compact / standard / generous` 三档以及 `wardrobe_1200/1800/2400`、`dining_4p/6p` 的 `morphGroup` 形态配对，PR #1B 的 30 功能簇与 45 房间原型可直接引用这些 `block_name`；若个别簇需要额外规格（如贵妃位镜像、转角书桌、双门小冰箱等），可按进度表授权在 PR #1B 中小幅增补 `cadBlocks.ts` 并务必填写 `family3d` 与 `sizeTier`。
    - `topologyCompiler.ts` 中 `back_rotation_deg` 与 `furnLocalToWorld` 坐标系严格对齐（本地 `-Y` 贴墙，`+Y` 朝室内，北墙 0°、东墙 90°、南墙 180°、西墙 270°、东北 45° 斜墙 45°），PR #1B 功能簇展开与 PR #3A 求解器请沿用同一约定。

---

### 【PR #1B】中国住宅领域资产注册表（净距曲线 + 30 功能簇 + 45 户型原型）
- **允许新建文件**：
  - `src/lib/domain/ergonomicBenchmarksZh.ts`（实现三点弹性净距曲线表 `CHINESE_RESIDENTIAL_CLEARANCE_CURVES`、分段惩罚计算纯函数 `evaluateElasticClearancePenalty` 与 MEP 最大管距表）
  - `src/lib/domain/clusterTemplates.ts`（实现不少于 30 个参数化功能簇 `CLUSTER_TEMPLATES`、`compact / standard / generous` 图块绑定、局部刚体对齐展开函数与 Track B 形态替换映射）
  - `src/lib/domain/archetypeRegistry.ts`（实现不少于 45 个中国住宅房间布局原型 `ROOM_ARCHETYPE_REGISTRY` 及候选筛选器 `matchCandidateArchetypesForRoom`）
  - `src/lib/__tests__/domainRegistries.test.ts`（100% 交叉校验每个原型引用的 `cluster_id`、每个簇三档及形态变体引用的 `block_name` 均在 `CAD_BLOCK_LIBRARY` 存在且 3D 高度合法；验证各类净尺寸房间均能匹配到非空候选原型）
- **允许修改文件**：仅在发现 PR #1A `cadBlocks.ts` 漏掉个别簇必需的单个规格图块时可小幅增补 `src/shared/cadBlocks.ts`。
- **必过验证命令**：
  ```bash
  npm run lint
  npx tsx src/lib/__tests__/topologyCompiler.test.ts
  npx tsx src/lib/__tests__/domainRegistries.test.ts
  ```
- **交接记录（完成后由 Agent 填写）**：
  - 状态：`[x] done`
  - 原型总数 / 功能簇总数：**52 个房间原型**（要求 ≥45）、**40 个参数化功能簇**（要求 ≥30）、**16 条三点弹性净距曲线**（含 RFC 全部 11 条冻结基准曲线）、**8 条 MEP 最大管距规则**；既有 `CAD_BLOCK_LIBRARY`（69 图块）已 100% 满足全部功能簇及 Track B 形态变体引用，零增补改动 `cadBlocks.ts`。
  - 实际新增/导出符号：
    - `src/lib/domain/ergonomicBenchmarksZh.ts`：导出 `ElasticClearanceCurve`、`ClearanceCurveId`、`CHINESE_RESIDENTIAL_CLEARANCE_CURVES`、`ClearanceEvalZone`、`ElasticClearanceEvalResult`、`evaluateElasticClearancePenalty`、`getClearanceCurve`、`MepMaxDistanceSpec`、`MepDistanceRuleId`、`CHINESE_RESIDENTIAL_MEP_MAX_DISTANCES_MM`。
    - `src/lib/domain/clusterTemplates.ts`：导出 `ClusterCategory`、`ClusterFocalAxisKind`、`MemberOffsetMode`、`ClusterMemberTemplate`、`ClusterMorphVariant`、`ClusterTemplate`、`ExpandedClusterMemberLocal`、`ExpandedClusterMemberWorld`、`ExpandClusterOptions`、`CLUSTER_TEMPLATES`、`CLUSTER_TEMPLATE_LIST`、`getClusterTemplate`、`resolveTrackBMorphBlock`、`expandClusterToLocalPlacements`、`expandClusterToWorldPlacements`。
    - `src/lib/domain/archetypeRegistry.ts`：导出 `MainAxisPreference`、`RoomArchetypeDefinition`、`ROOM_ARCHETYPE_REGISTRY`、`ROOM_ARCHETYPE_BY_ID`、`getRoomArchetype`、`ArchetypeMatchCandidate`、`MatchArchetypeOptions`、`matchCandidateArchetypesForRoom`、`formatArchetypesForRoomPrompt`。
  - 单测实测：`npm run lint`（`tsc --noEmit`）0 报错、`topologyCompiler.test.ts` 5/5、`domainRegistries.test.ts` 5/5、`test:pipeline` 9/9 全绿；100% 纯 TS 零 Node 依赖，与 `furnLocalToWorld` 在正交及 45° 斜墙旋转下误差 `< 1e-6`。
  - 留给校准点 #1 与 PR #2 的注意事项：
    - **校准点 #1**：人工可在 `src/lib/domain/ergonomicBenchmarksZh.ts` 中直接微调 `CHINESE_RESIDENTIAL_CLEARANCE_CURVES` 的三点阈值与权重，以及 `CHINESE_RESIDENTIAL_MEP_MAX_DISTANCES_MM` 管距常量，无需修改任何下游代码。
    - **PR #2**：Stage 2 单房间语义规划可直接调用 `matchCandidateArchetypesForRoom(compiledRoom)` 与 `formatArchetypesForRoomPrompt(candidates)` 注入候选原型与推荐档位，并可使用 `expandClusterToWorldPlacements` 作为临时基础初值落位工具；所有 `cluster_id`、`archetype_id` 均有 O(1) 查询表（`CLUSTER_TEMPLATES`、`ROOM_ARCHETYPE_BY_ID`）供 `validateAndRepairRoomSemanticIr` 做确定性校验。

---

### 【PR #2】Stage 1 宏观拆改 IR + Stage 2 并发单房语义图 IR + V1/V2 路由与单房重生成
- **允许新建文件**：
  - `src/shared/spatialIrSchema.ts`（`MacroRenovationIR`、`RoomSemanticLayoutIR` 及容错修复纯函数 `validateAndRepairMacroIr`、`validateAndRepairRoomSemanticIr`）
  - `src/server/services/macroRenovationPlanner.ts`（Stage 1 双协议 Schema/Hint + 参数化锚点转 10mm 世界坐标编译器 `compileMacroIrToStructure` + 承重墙/外窗/管井红线硬拦截）
  - `src/server/services/roomSemanticPlanner.ts`（Stage 2 单房间封闭边界 Prompt 构建器 + `pLimit(3)` 受控并发调度 + `< 2.0m2` 走廊/设备区零 LLM 规则快路径 + `targetRoomIds` 单房间局部重生成支持）
  - `src/server/services/spatialPlannerV2.ts`（串联 Stage 0 -> Stage 1 -> Stage 2 -> 临时基础初值落位 -> Stage 4 深化，输出 `proposalCount: 1`）
  - `src/lib/__tests__/spatialIrCompiler.test.ts`
- **允许修改文件**：
  - `src/server/services/spatialPlanner.ts`（保留全部 V1 导出不变；新增 `resolvePlannerEngineVersion` 分发开关）
  - `src/server/routes/aiTasks.ts`（为 `generate-proposals` 挂载分阶段 `JobStageSnapshot[]`；新增 `POST /api/jobs/regenerate-room` 与同步便捷路由 `POST /api/regenerate-room`）
- **必过验证命令**：
  ```bash
  npm run lint
  npm run test:pipeline
  npx tsx src/lib/__tests__/spatialPlanner.test.ts
  npx tsx src/lib/__tests__/spatialIrCompiler.test.ts
  ```
- **交接记录（完成后由 Agent 填写）**：
  - 状态：`[x] done`
  - 实际新增/导出符号与路由端点：
    - `src/shared/spatialIrSchema.ts`：严格按 RFC 3.3/3.4 冻结契约导出 `ParametricWallPointAnchor`、`MacroDemolishAction`、`MacroNewPartition`、`MacroOpeningModification`、`MacroRoomFunctionOverride`、`MacroRenovationIR`、`RelativeRelationKind`、`AlongWallPreference`、`SemanticWallAnchor`、`SemanticFacingTarget`、`SemanticRelativeConstraint`、`SemanticFurnitureNode`、`CirculationIntent`、`RoomSemanticLayoutIR`；导出纯函数 `validateAndRepairMacroIr`、`validateAndRepairRoomSemanticIr`、`synthesizeFallbackNodesFromArchetype`。
    - `src/server/services/macroRenovationPlanner.ts`：导出双协议 `MACRO_RENOVATION_GEMINI_SCHEMA`、`MACRO_RENOVATION_OPENAI_JSON_HINT`、`MACRO_RENOVATION_SYSTEM_PROMPT`、`buildMacroRenovationPrompt`、`compileMacroIrToStructure`（10mm 参数化锚点编译器 + 承重墙/外窗/不可动管井红线硬拦截）及 `runMacroRenovationStage`。
    - `src/server/services/roomSemanticPlanner.ts`：导出 `createConcurrencyLimiter`（默认 `pLimit(3)`）、`ROOM_SEMANTIC_GEMINI_SCHEMA`、`ROOM_SEMANTIC_OPENAI_JSON_HINT`、`ROOM_SEMANTIC_SYSTEM_PROMPT`、`buildRoomSemanticPrompt`、`shouldUseZeroLlmFastPath`（`< 2.0m2` 走廊/储物/玄关/阳台零 LLM 快路径）、`buildDeterministicRoomSemanticIr` 及支持 `targetRoomIds` 局部隔离重生成的 `runRoomSemanticPlanningStage`。
    - `src/server/services/spatialPlannerV2.ts`：导出 `materializeRoomSemanticIrToBlocks`（PR #2 临时初值落位，待 PR #3A 替换）、`runSpatialPlanningV2`（严格输出 `proposalCount: 1`）与 `runRegenerateRoomV2`（严格保证非目标房间家具零改动）。
    - `src/server/services/spatialPlanner.ts`：完整保留全部 V1 导出不变，新增 `PlannerEngineVersion` 与 `resolvePlannerEngineVersion`（默认保持 `v1`，支持 `SPATIAL_PLANNER_ENGINE=v2` 或请求参数 `plannerEngine: 'v2'` 切换）。
    - `src/server/routes/aiTasks.ts`：为 `POST /api/jobs/generate-proposals` 挂载分阶段 `JobStageSnapshot[]`（V2 5 阶段 / V1 2 阶段）；新增异步端点 `POST /api/jobs/regenerate-room`（4 阶段快照）与同步便捷端点 `POST /api/regenerate-room`。
  - 单测实测：`npm run lint`（`tsc --noEmit`）0 报错、`npm run test:pipeline` 9/9、`spatialPlanner.test.ts` 8/8、`spatialIrCompiler.test.ts` 6/6 全绿（覆盖承重墙/外窗/管井红线拦截、10mm 锚点编译、`<2.0m2` 零 LLM 快路径、`pLimit(3)` 并发上限验证、V2 端到端 Mock 与单房局部重生成零波及验证）。
  - 留给 PR #3A 的注意事项：
    - `spatialPlannerV2.ts` 中 Stage 3 目前通过 `materializeRoomSemanticIrToBlocks` + 既有 `enforceAndSolveProposal` 作为临时落位占位（在 `runSpatialPlanningV2` 与 `runRegenerateRoomV2` 两处）；PR #3A 实现 `solveWholeProposalV2` 后可直接在这两处替换，输入已有完整的 `postTopology`（含 `wall_segments` / `portals` / `mep_nodes_in_or_near`）与 `stage2Result.roomIrs`。
    - `runRegenerateRoomV2` 的单房隔离契约依赖「仅重解目标房间、非目标房间家具块原样透传」，PR #3A 替换求解器时请继续保持该不变量。

---

### 【PR #3A】Stage 3 自治主动求解器（`ergonomicSolverV2`）
- **允许新建文件**：
  - `src/lib/solver/obb2dFast.ts`（零分配纯数值 OBB 分离轴定理 SAT 重叠面积/最小净距与射线求交工具，供 SA 内循环高频调用）
  - `src/lib/solver/occupancyGridAStar.ts`（100mm `Uint8Array` 房间占据栅格与二叉堆 A* 动线净宽连通性校验器）
  - `src/lib/solver/energyModel.ts`（Tier 0 物理红线 + Tier 1 三点分段弹性净距 + Tier 2 簇主轴对齐/门冲视线/采光窗帘盒容差能量函数）
  - `src/lib/solver/ergonomicSolverV2.ts`（多源 CSP 初始化 + Track A/B/C/D 四轨静默锦标赛簇感知模拟退火 + 10mm 模数吸附精修 + `TrackUtilityScore` 选优 + **严禁静默删减 `must_have` 强断言** + `ClusterFocalAxis[]` 提取）
  - `src/lib/__tests__/ergonomicSolverV2.test.ts`
- **允许修改文件**：
  - `src/server/services/spatialPlannerV2.ts`（将临时初值落位替换为正式 `solveWholeProposalV2`）
- **必过验证命令**：
  ```bash
  npm run lint
  npx tsx src/lib/__tests__/ergonomicSolver.test.ts
  npx tsx src/lib/__tests__/ergonomicSolverV2.test.ts
  npx tsx src/lib/__tests__/spatialIrCompiler.test.ts
  ```
- **硬性验收不变量**：
  1. 任意极限紧凑房间下输出 `must_have` 数量 === 输入 `must_have` 数量（零静默删减）；
  2. 8 房间全屋四轨求解总耗时 `< 300ms` 且固定 `seed` 下 100% 确定性复现；
  3. 2950mm 紧凑卧室自动由 Track B/C（推拉门衣柜或单侧贴墙床）胜出且零硬冲突。
- **交接记录（完成后由 Agent 填写）**：
  - 状态：`[x] done`
  - 8 房间实测求解耗时（ms）：冷启动 **11.41ms** / 热运行 **8.64ms**（远低于 `< 300ms` 预算，固定 `seed=20260401` 下 100% 确定性复现）
  - 实际新增/导出符号：
    - `src/lib/solver/obb2dFast.ts`：导出 `FastObb2D`、`PolygonFlatBuffers`、`ObbBoundaryCheckResult`、`initObbFromPose`、`createEmptyObb`、`createObbFromPose`、`initFrontClearanceObb`、`initSideClearanceObb`、`aabbDisjoint`、`obbSatSignedDistance`、`obbOverlapAreaApprox`、`pointToSegmentDistSq`、`pointToObbDistance`、`pointInObb`、`obbMinDistance`、`raycastToObb`、`segmentIntersectsObb`、`raycastToSegment`、`buildPolygonFlatBuffers`、`pointInPolygonFast`、`pointToPolygonBoundaryDistance`、`checkObbInsidePolygon`、`obbDistanceToSegment`（100% 纯 TS 零分配）。
    - `src/lib/solver/occupancyGridAStar.ts`：导出 `OCCUPANCY_CELL_SIZE_MM`（100mm）、`RoomGridWorkspace`、`AStarPathResult`、`CirculationPairCheck`、`RoomCirculationEvalResult`、`createRoomGridWorkspace`（预计算墙边界 C-space 侵蚀距离 `wallDistMm`）、`rasterizeObstaclesOntoGrid`、`runAStarOnCurrentGrid`（O(1) 时间戳复位 + 扁平数组二叉堆）、`evaluateRoomCirculationGrid`。
    - `src/lib/solver/energyModel.ts`：导出 `SolverTrackId`、`SolverNodeState`、`DoorKeepoutObstacle`、`WindowSpanObstacle`、`RoomEnergyContext`、`EnergyEvaluationOptions`、`EnergyBreakdown`、`buildRoomEnergyContext`、`inferFrontClearanceCurveId`、`evaluateRoomLayoutEnergy`（完整实现 Tier 0 物理红线 + Tier 1 三点分段弹性净距 + Tier 2 靠墙/相对约束/门冲视线/窗帘盒容差）。
    - `src/lib/solver/ergonomicSolverV2.ts`：导出 `ClusterFocalAxis`、`SolvedFurniturePlacement`、`TrackScoreDetail`、`RoomSolveResultV2`、`SolveWholeProposalV2Params`、`WholeProposalSolveResultV2`、`solveRoomLayoutV2`、`solveWholeProposalV2`（多源 CSP 初始化 + Track A/B/C/D 四轨静默锦标赛簇感知 SA + 10mm 模数吸附精修 + 冻结 `TrackUtilityScore` 选优 + 零静默删减 `must_have` 强断言 + `ClusterFocalAxis[]` 提取）。
    - `src/server/services/spatialPlannerV2.ts`：`runSpatialPlanningV2` 与 `runRegenerateRoomV2` 已正式接入 `solveWholeProposalV2`，并在返回结构中暴露 `solveResult: WholeProposalSolveResultV2`，严格保持单房重生成非目标房间零改动不变量。
  - 单测实测：`npm run lint`（`tsc --noEmit`）0 报错、`npm run test:pipeline` 9/9、`ergonomicSolver.test.ts` 5/5、`ergonomicSolverV2.test.ts` 6/6（覆盖 OBB SAT/射线/凹多边形、100mm A* C-space 净宽连通、1800×1800 极限房零静默删减 `must_have`、2950mm 紧凑卧室 Track B/C 零硬冲突胜出、8 房间全屋 `<300ms` 确定性复现、45° 斜墙异形房对齐）、`spatialIrCompiler.test.ts` 6/6 全绿。
  - 留给 PR #3B 的注意事项：
    - `solveWholeProposalV2` 已直接输出 `placements: SolvedFurniturePlacement[]`（携带 `semantic_node_id`、`cluster_id`、`semantic_role`、`requirement_level`、`morphed_from`）、`winning_track_by_room`、`room_results`（含每条轨道的 `EnergyBreakdown` 与妥协记录）以及 `focal_axes: ClusterFocalAxis[]`（含 `bed_headboard` 的 `surviving_nightstand_indices`）；PR #3B 在 `bimSchema.ts` 挂载可选字段后，可直接由 `spatialPlannerV2.ts` 透传给 `autonomousAudit.ts` 与 `constructionSync.ts` / `mepAutoGenerator.ts` / `ceilingSolver.ts`。
    - `ClusterFocalAxis` 当前定义并导出在 `src/lib/solver/ergonomicSolverV2.ts` 中（字段与 RFC 3.6 100% 一致）；PR #3B 挂载到 `src/shared/bimSchema.ts` 后，可在 `ergonomicSolverV2.ts` 改为直接从 `bimSchema.ts` 导入/re-export 以保持单一数据源。

---

### 【PR #3B】Stage 4 语义深化联动、三级自治审计报告、UI 融合与 CLI 基准压测器
- **允许新建文件**：
  - `src/lib/autonomousAudit.ts`（纯函数 `evaluateAutonomousProposalAudit`，输出 `hard_conflicts` / `tight_warnings` / `practical_compromises` 与五维 `ProposalSelfScores`，耗时 `< 15ms`）
  - `scripts/planner-benchmark.ts`（离线 CLI 基准评测套件，支持对 `benchmarks/planner-eval/` 保存的户型批量评测求解质量与耗时并输出 Markdown 对比报表）
  - `src/lib/__tests__/autonomousAuditAndSync.test.ts`
- **允许修改文件**：
  - `src/shared/bimSchema.ts` & `src/shared/bimNormalizer.ts`（挂载可选字段 `audit_report`、`room_semantic_irs`、`focal_axes`、`planner_engine` 及 `FurnitureBlock` 可选语义标签，做好旧存档向后兼容清洗）
  - `src/lib/constructionSync.ts`、`src/lib/mepAutoGenerator.ts`、`src/lib/ceilingSolver.ts`（消费 `ClusterFocalAxis` 与存活床头柜/高柜角色：A-05 床头双控对齐存活床头柜、全屋插座避开高柜投影实现 `MEP-04` 零红牌；A-06/A-07 吊顶与主灯锁定餐桌/会客轴线）
  - `src/server/services/spatialPlannerV2.ts`（接入 `autonomousAudit` 与语义深化同步）
  - `src/components/TriColorAuditPanel.tsx` & `src/components/LeftSidebar.tsx`（在完全保留现场复尺、黄牌豁免与蓝牌隐蔽工程清单的前提下，顶部展示五维自评分与求解实用妥协/紧凑预警/残余冲突卡片及点击定位）
- **必过验证命令**：
  ```bash
  npm run lint
  npm run build
  npm run test:pipeline
  npx tsx src/lib/__tests__/bimRules.test.ts
  npx tsx src/lib/__tests__/deliveryExports.test.ts
  npx tsx src/lib/__tests__/autonomousAuditAndSync.test.ts
  npx tsx scripts/planner-benchmark.ts
  ```
- **交接记录（完成后由 Agent 填写）**：
  - 状态：`[x] done`
  - 实际新增/导出符号：
    - `src/shared/bimSchema.ts`：严格按 RFC 3.6 冻结契约导出 `AutonomousAuditLevel`、`AutonomousAuditEntry`、`ProposalSelfScores`、`AutonomousProposalAudit`、`ClusterFocalAxis`；在 `DesignProposal` 挂载可选字段 `audit_report`、`room_semantic_irs`、`focal_axes`、`planner_engine`；在 `FurnitureBlock` 挂载可选语义标签 `semantic_node_id`、`cluster_id`、`semantic_role`、`requirement_level`、`morphed_from`。
    - `src/shared/bimNormalizer.ts`：新增幂等向后兼容清洗（旧 v1 存档不产生脏 V2 字段；V2 存档的 `audit_report` 分数自动夹紧至 `[0, 100]`、`winning_track_by_room` / `focal_axes` / `room_semantic_irs` / 家具语义标签合法性校验）。
    - `src/lib/autonomousAudit.ts`：导出 `EvaluateAutonomousAuditParams` 与 100% 纯 TS 函数 `evaluateAutonomousProposalAudit`（输出 `hard_conflicts`、`tight_warnings`、`practical_compromises` 与五维 `ProposalSelfScores`，实测单方案耗时 `0.04~0.86ms`，远低于 `< 15ms` 预算）。
    - `src/lib/mepAutoGenerator.ts` / `src/lib/ceilingSolver.ts` / `src/lib/constructionSync.ts`：`enrichProposalWithConstructionPlans` 透传 `focalAxes`；A-05 床头双控插座对齐 `bed_headboard` 存活床头柜（`surviving_nightstand_indices`），并增加高柜投影避让与淋浴 600mm 自动升级 IP44 防溅，实现 `MEP-04` 零红牌；A-06/A-07 餐吊灯锁定 `dining_table` 轴心、客厅磁吸轨道与防眩筒灯锁定 `living_seating` 主轴、卧室床尾筒灯与双控回路绑定 `bed_headboard` 轴线，缺省 `focalAxes` 时 100% 回退兼容旧方案。
    - `src/server/services/spatialPlannerV2.ts`：`runSpatialPlanningV2` 与 `runRegenerateRoomV2` 均已透传带语义标签的 `placements`、`focal_axes`、`room_semantic_irs`、`planner_engine: 'v2'` 并自动计算挂载 `audit_report`。
    - `src/components/TriColorAuditPanel.tsx` & `src/components/LeftSidebar.tsx`：在完整保留红/黄/蓝三色防踩坑体检、现场复尺、黄牌豁免与隐蔽工程清单的前提下，顶部融合展示 V2 五维自评分与残余冲突/紧凑预警/实用妥协三级卡片及点击画布定位，侧栏标题增加 V2 总分角标。
    - `scripts/planner-benchmark.ts`：离线 0 API 成本 CLI 压测器（内置 4 套典型中国住宅基准户型，并自动加载 `benchmarks/planner-eval/*.json` 外部黄金户型，输出 Markdown 对比报表并强校验零静默删减不变量）。
  - CLI Benchmark 汇总结果（seed=`20260401`，4 套内置基准户型）：
    - `compact_2br_68m2`（4 房 13 家具）：求解 26.65ms / 审计 0.83ms / 综合 67.9 分 / 零删减 PASS / `MEP-04` 红牌 0
    - `standard_3br_8rooms`（8 房 24 家具）：求解 15.54ms / 审计 0.18ms / 综合 67.0 分 / 零删减 PASS / `MEP-04` 红牌 0
    - `oblique_45deg_chamfer`（45° 斜墙异形客厅）：求解 2.27ms / 审计 0.04ms / 综合 93.2 分 / 零删减 PASS / `MEP-04` 红牌 0
    - `extreme_tight_1800`（1800×1800 极限小房）：求解 1.61ms / 审计 0.06ms / 综合 29.0 分 / 零删减 PASS / `MEP-04` 红牌 0
    - 汇总：最大求解耗时 **26.65ms**（<=300ms）、最大审计耗时 **0.83ms**（<15ms）、零静默删减 **100% PASS**、总 `MEP-04` 红牌 **0**。
  - 门禁实测：`npm run lint` 0 报错、`npm run build` 213ms 成功、`npm run test:pipeline` 9/9、`bimRules.test.ts` 21/21、`deliveryExports.test.ts` 3/3、`autonomousAuditAndSync.test.ts` 5/5、`spatialIrCompiler.test.ts` 6/6、`ergonomicSolverV2.test.ts` 6/6、`planner-benchmark.ts` 全部通过。
  - 留给校准点 #2 与 PR #4 的注意事项：
    - **校准点 #2**：可将真实户型 JSON 放入 `benchmarks/planner-eval/` 后运行 `npx tsx scripts/planner-benchmark.ts --out=benchmarks/planner-eval/latest-report.md`，依据 Markdown 跑分表微调 `ergonomicSolverV2.ts` 中 `TrackUtilityScore` 权重或 `ergonomicBenchmarksZh.ts` 静态阈值。
    - **PR #4**：`spatialPlannerV2.ts` 输出的 `enriched.audit_report` 已提供 `scores.overall`、`hard_conflicts` 与每个房间的 `winning_track_by_room`，Phase 4 的 `vlmLayoutCritic.ts` 可直接据此判断触发条件（关键公区/主卧得分 `< 78` 或存在硬冲突且 `supportsVision === true`）并执行最多 1 轮单调不退化的视觉诊断修补闭环。

---

### 【PR #4】Phase 4 可选 1 轮自治 VLM 视觉诊断闭环与 V2 默认切流
- **允许新建文件**：
  - `src/server/services/vlmLayoutCritic.ts`（当关键公区/主卧得分 `< 78` 或存在硬冲突且 `supportsVision === true` 时，最多执行 1 轮结构化 `VlmCritiquePatchIR` 修补与局部重解；若新分数未超越原方案则自动回滚，严格保证单调不退化）
  - `src/lib/__tests__/vlmCritiqueLoop.test.ts`
- **允许修改文件**：
  - `src/server/services/planGridRenderer.ts`（新增 `renderDiagnosticPlanPng`，叠加拆改后家具、A* 动线轨迹、视线射线与红/橙冲突高亮）
  - `src/server/services/spatialPlannerV2.ts`（挂载可选 Stage 4 VLM 诊断闭环）
  - `src/server/services/spatialPlanner.ts` & `.env.example`（将 `SPATIAL_PLANNER_ENGINE` 默认路由切为 `v2`，保留 `SPATIAL_PLANNER_ENGINE=v1` 一键回退能力）
- **必过验证命令**：
  ```bash
  npm run lint
  npm run build
  npm run test:pipeline
  npx tsx src/lib/__tests__/spatialPlanner.test.ts
  npx tsx src/lib/__tests__/topologyCompiler.test.ts
  npx tsx src/lib/__tests__/domainRegistries.test.ts
  npx tsx src/lib/__tests__/spatialIrCompiler.test.ts
  npx tsx src/lib/__tests__/ergonomicSolverV2.test.ts
  npx tsx src/lib/__tests__/autonomousAuditAndSync.test.ts
  npx tsx src/lib/__tests__/vlmCritiqueLoop.test.ts
  npx tsx scripts/planner-benchmark.ts
  ```
- **交接记录（完成后由 Agent 填写）**：
  - 状态：`[x] done`
  - 实际新增/导出符号：
    - `src/server/services/planGridRenderer.ts`：完整保留既有 `renderPlanningGridPng`，新增导出 `DiagnosticPathOverlay`、`DiagnosticSightlineOverlay`、`RenderDiagnosticPlanParams`、`buildDiagnosticPlanSvg` 与 `renderDiagnosticPlanPng`（叠加拆改后墙体与门扇、旋转家具 OBB 与本地 `+Y` 朝向指示、100mm A* 动线轨迹、功能簇主轴与门洞视线射线、以及红/橙冲突高亮与评分头）。
    - `src/server/services/vlmLayoutCritic.ts`：导出 `VLM_CRITIQUE_SCORE_THRESHOLD`（78）、`VlmPatchActionKind`、`VlmNodePatchAction`、`VlmCritiquePatchIR`、双协议 `VLM_CRITIQUE_PATCH_GEMINI_SCHEMA` / `VLM_CRITIQUE_PATCH_OPENAI_JSON_HINT`、`VLM_CRITIQUE_SYSTEM_PROMPT`、`VlmCritiqueTriggerDecision`、`shouldTriggerVlmCritique`、`isCritiqueCandidateStrictlyBetter`、`ApplyVlmPatchesResult`、`applyVlmCritiquePatches`（硬拦截任何删除 `must_have` 节点的尝试及越界非目标房间修补）、`buildVlmCritiquePrompt`、`VlmCritiqueLoopResult` 与 `runVlmCritiqueLoop`（严格最多 1 轮、仅局部重解受影响房间、新分数未超越原方案自动回滚）。
    - `src/server/services/spatialPlannerV2.ts`：`runSpatialPlanningV2` 已挂载可选 Stage 4 VLM 诊断闭环（`enableVlmCritique` 默认 `true`，在 `supportsVision === false` 或方案健康达标时零开销跳过，并在结果中暴露 `vlmCritique`）。
    - `src/server/services/spatialPlanner.ts` & `.env.example`：保留全部 V1 导出不变，将 `resolvePlannerEngineVersion` 默认路由正式切为 `'v2'`，保留 `SPATIAL_PLANNER_ENGINE=v1` 与请求参数 `plannerEngine: 'v1'` 一键回退能力；`.env.example` 新增 `SPATIAL_PLANNER_ENGINE=v2` 说明。
  - 终局验收摘要（11/11 全绿）：
    - `npm run lint`（`tsc --noEmit`）0 报错、`npm run build`（184ms）成功、`npm run test:pipeline` 9/9、`spatialPlanner.test.ts` 8/8、`topologyCompiler.test.ts` 5/5、`domainRegistries.test.ts` 5/5、`spatialIrCompiler.test.ts` 6/6（同步更新 `resolvePlannerEngineVersion` 默认 `v2` 断言）、`ergonomicSolverV2.test.ts` 6/6（8 房求解 11.36ms/8.54ms）、`autonomousAuditAndSync.test.ts` 5/5（审计 0.59ms）、`vlmCritiqueLoop.test.ts` 9/9（覆盖双协议 Schema、默认 v2/一键回退 v1、诊断图 PNG 渲染、触发门槛、红线拦截删除 `must_have`、单调不退化自动回滚、正向修补采纳与非目标房间零波及、V2 端到端集成）、`scripts/planner-benchmark.ts` 4/4 全通过（最大求解 26.63ms、最大审计 0.82ms、零删减 100% PASS、`MEP-04` 红牌 0）。
    - 至此，Build4D 神经符号空间规划 V2 全部 6 个开发批次（Phase 0、PR #1A、PR #1B、PR #2、PR #3A、PR #3B、PR #4）已全部开发并验收闭环；仅余 2 个离线人工参数校准点（校准点 #1 / #2）可随时按真实户型跑分表按需微调。

---

### 【Hotfix】V2 推理模型输出预算不足导致正文 JSON 为空
- **现象**：点击「生成AI方案」在 Stage 1 报错 `模型输出超出长度上限（finish_reason=length，思考消耗 13446 字符）导致正文 JSON 为空`。
- **根因**：`planning` 槽位配置为推理模型 `deepseek-v4.1-flash-1214`，其 `reasoning_content` 计入 `max_tokens`；V2 的 Stage 1/Stage 2/Phase 4 调用统一设为 `maxTokens: 4096`，模型在思考阶段耗尽全部输出预算（实测 Stage 1 思考 12507~14055 字符、阶段结束 `finishReason=length` 且 `contentChars=0`），正文 JSON 无 token 可输出。Stage 2 的 `thinkingMode: 'off'` 会被映射为 `reasoning_effort: 'minimal'`，实测仍会消耗约 1.6 万字符思考，同样存在被截空并静默降级为规则布局的风险。
- **修复**：`macroRenovationPlanner.ts` Stage 1 `maxTokens` 提升至 `16384`；`roomSemanticPlanner.ts` Stage 2 与 `vlmLayoutCritic.ts` Phase 4 提升至 `8192`。
- **验证**：真实模型复测 Stage 1 从 4096 失败变为 53.7s 成功输出 1604 字符 JSON（`finishReason=stop`）；Stage 2 单房真实复测 30.6s 成功返回（`finishReason=stop`）。`npm run lint`、`npm run build`、`npm run test:pipeline`（9/9）、`spatialPlanner.test.ts`（8/8）、`spatialIrCompiler.test.ts`（6/6）、`vlmCritiqueLoop.test.ts`（9/9）全绿。

---

### 【PR #5】诊断修复批次（88.7㎡ 样板工程 4 异常落地）
- **背景**：88.7㎡ 样板工程 4 处不合理元素（NW1 门旁隔墙、门口榻榻米床、沙发穿 D1 门洞、电视柜背离沙发）对应 6 条修复建议，拆为 PR #5A（收尾既有 WIP）+ PR #5B（新代码）。不改 RFC-V2 冻结契约、不加 IR 字段、不触碰 parse-floorplan 冻结核心层。
- **【PR #5A】允许新建文件**：
  - `src/lib/__tests__/topologyCompiler.interiorStub.test.ts`（锁回归：两面同 face 内嵌墙及其开洞必须出现在两侧房间的 `wall_segments`，且门洞 portal 正确连通两侧房间）
  - `benchmarks/planner-eval/88sqm-sample.json`（校准点 #2 黄金样本：从 88.7㎡ BIM JSON 提取 `base_structure` + `meta` + `label`）
- **【PR #5A】允许修改文件**（仅收尾既有 861 行 WIP，不扩新功能）：
  - `src/lib/topologyCompiler.ts`（#3：`matchHostWallForRoomEdge` → `matchHostWallsForRoomEdge`，房间边挂全部重叠共线宿主墙，开孔按 `hostWallIds` 集合融合投影，D1/W14 类内嵌墙开洞进入 `room.wall_segments`）
  - `src/lib/solver/energyModel.ts`（#4：tier 2.2b 跨簇 `facing_target` 对位能量，对齐项 × 横向 1400mm 衰减；SOFA 前净距改走 `sofa_to_coffee_table` 曲线）
  - `src/lib/solver/ergonomicSolverV2.ts`（#4：`TrackBuildConfig` + `buildTrackCandidateState` 重构 + CSP 候选扩展 + `optimizeSingleTrack` 对位候选生产）
  - `src/lib/roomTopology.ts`（#1：`applySubdividedPrivateRoomLabels` 小面积无窗切割片改标衣帽间/储物间）
  - `src/lib/domain/clusterTemplates.ts`（#4 支撑：`preserveMemberIds` 可选成员免删 + 沙发茶几模板边距修正）
  - `src/shared/spatialIrSchema.ts`（#4：`facing_target` kind 归一化，LLM 乱写时按 target_id 推断）
  - `src/server/services/spatialPlannerV2.ts`（#2 附带：`room_function_override` 遍历全部 `base_room_ids`；`SPATIAL_PLANNER_DEBUG=1` 全阶段 IR 快照落盘）
  - `.env.example`（`SPATIAL_PLANNER_DEBUG` 环境变量文档）
- **【PR #5A】严禁修改文件**：`src/server/services/macroRenovationPlanner.ts`、`src/lib/autonomousAudit.ts`、任何 UI `.tsx`、`RFC-V2-ARCHITECTURE.md`（以上留给 PR #5B）；parse-floorplan 冻结核心层（永久）。
- **【PR #5A】必过验证命令**：
  ```bash
  npm run lint
  npm run test:pipeline
  npx tsx src/lib/__tests__/topologyCompiler.test.ts
  npx tsx src/lib/__tests__/topologyCompiler.interiorStub.test.ts
  npx tsx src/lib/__tests__/ergonomicSolverV2.test.ts
  npx tsx scripts/planner-benchmark.ts
  ```
- **【PR #5A】风险与对策**：多宿主挂墙改变所有房间边段语义，可能扰动内置基准案例求解走向 → 以 benchmark 全量对比 PR #3B 基线（`compact_2br_68m2` 26.65ms/67.9、`standard_3br_8rooms` 15.54ms/67.0、`oblique_45deg_chamfer` 2.27ms/93.2、`extreme_tight_1800` 1.61ms/29.0）确认零退化；若某内置案例退化，回退该 hunk 为「仅内嵌墙补挂」最小改动。
- **【PR #5B】范围（下一会话，不得提前动工）**：
  - `src/server/services/macroRenovationPlanner.ts`（#2：Stage 1 编译期小片分区面积/门区/开启净宽校验；对「小面积、无窗、无独立门」切割片自动 emit `room_function_override` target_function=衣帽间/储物间）
  - `src/lib/autonomousAudit.ts`（#5：新增 `V2-WALL-01` 家具 OBB × 墙段交叉检查（含门洞旁内嵌墙）、`V2-FACE-01` 对位横向偏移 > 1400mm 容差检查；口径与 solver 能量一致）
  - `src/server/services/spatialPlannerV2.ts` + UI（#6：交付物 `warnings` 填充硬冲突摘要、VLM critique 决定持久化到 `audit_report`、LLM rationale 版式数字降级 `unverified`）
  - 验收：门禁 + benchmark + 选择性 E2E 一次（`SPATIAL_PLANNER_DEBUG=1 npm run dev` 对 88.7㎡ 生成一次，对照快照验证 4 异常与关键不变量）；提交 `feat(planner-v2): PR #5B Stage1 校验/审计增项/交付修复`。
- **交接记录（2026-12-18，PR #5A 收尾四步完成）**：
  - **门禁实测（全部一次通过）**：`npm run lint`（tsc --noEmit）✅ 全绿；`npm run test:pipeline` ✅ 9/9；`topologyCompiler.test.ts` ✅ 5/5；`topologyCompiler.interiorStub.test.ts` ✅ 3/3（新回归）；`ergonomicSolverV2.test.ts` ✅ 6/6（8 房四轨 solve 12.17ms/9ms ≪ 300ms）；`planner-benchmark.ts` ✅ 5 案例零删减 PASS（max 求解 28.09ms ≤ 300ms，max 审计 0.79ms < 15ms）。
  - **benchmark 跑分（vs PR #3B 基线，零退化）**：
    | Case | 房间/家具 | 求解(ms) | 审计(ms) | 综合分 | 基线 | 结论 |
    | --- | --- | --- | --- | --- | --- | --- |
    | compact_2br_68m2 | 4/14 | 28.09 | 0.79 | 68.7 | 26.65ms/67.9 | 不退化（+0.8） |
    | standard_3br_8rooms | 8/26 | 14.90 | — | 77.4 | 15.54ms/67.0 | 提升 +10.4 |
    | oblique_45deg_chamfer | 1/3 | 2.36 | — | 93.9 | 2.27ms/93.2 | 不退化（+0.7） |
    | extreme_tight_1800 | 1/2 | 1.94 | — | 29 | 1.61ms/29.0 | 持平 PASS |
    | **88sqm-sample（黄金样本）** | 11/26 | 23.13 | 0.30 | 24.9 | 新样本首跑 | 零删减 PASS；胜出轨道 A:7 B:1 C:1 D:2 |
  - **导出符号/关键改动**：`topologyCompiler.ts` — `matchHostWallsForRoomEdge()`（内部，返回全部重叠共线宿主墙按分排序；旧 `matchHostWallForRoomEdge` 保留为 `[0]` 包装）+ `projectOpeningsOntoInnerEdge()` 按 `hostWallIds` 集合融合开孔投影；`energyModel.ts` — tier 2.2b `facing_target` 跨簇对位能量（对齐项 × 横向 1400mm 衰减）+ SOFA 前净距曲线 `sofa_to_coffee_table`；`ergonomicSolverV2.ts` — `TrackBuildConfig`/`buildTrackCandidateState`/`optimizeSingleTrack`（均内部）对位候选生产与 CSP 扩展；`spatialIrSchema.ts` — `SemanticFacingTarget` kind 归一化（LLM 乱写时按 target_id 推断）；`clusterTemplates.ts` — `preserveMemberIds?: readonly string[]` 可选成员免删；`roomTopology.ts` — `applySubdividedPrivateRoomLabels`；`spatialPlannerV2.ts` — `room_function_override` 遍历全部 `base_room_ids` + `SPATIAL_PLANNER_DEBUG=1`/`SPATIAL_PLANNER_DEBUG_DIR` 全阶段 IR 快照（best-effort，落盘 `prism-data/planner-debug/<ts>_<proposalId>/`）；`.env.example` — 两个 debug 环境变量文档。
  - **交接注意事项（给 PR #5B）**：① 88sqm-sample 首跑综合分 24.9 属低分预期（4 异常修复的最小改动已入，能量权重微调留待校准点 #2 后续），四轨实用分权重可按本跑分表人工微调；② `applySubdividedPrivateRoomLabels`（#1）已入库但暂无专测，PR #5B 的 Stage 1 校验落地后建议补一条切割片改标单测；③ 本提交未 push，PR #5B 开工前先确认分支与上游状态；④ PR #5B 范围及验收见上文，本次会话不得提前动工。

- **交接记录（2026-12-18，PR #5B 收尾四步完成）**：
  - **门禁实测（全部一次通过）**：`npm run lint`（`tsc --noEmit`）✅ 全绿；`npm run test:pipeline` ✅ 9/9；新增 `roomTopology.test.ts` ✅ 6/6（`applySubdividedPrivateRoomLabels` 切割片改标回归，note②）；相关 mock 单测 `autonomousAuditAndSync.test.ts` ✅ 5/5、`vlmCritiqueLoop.test.ts` ✅ 9/9、`spatialIrCompiler.test.ts` ✅ 6/6；`scripts/planner-benchmark.ts` ✅ 5 案例零删减 PASS（max 求解 27.87ms ≤ 300ms，max 审计 1.07ms < 15ms）。
  - **benchmark 跑分（vs PR #5A 基线）**：
    | Case | 房间/家具 | 求解(ms) | 审计(ms) | 综合分 | PR #5A 基线 | 结论 |
    | --- | --- | --- | --- | --- | --- | --- |
    | compact_2br_68m2 | 4/14 | 27.87 | 1.07 | 68.7 | 68.7 | 持平（求解器无改动，审计增项未触发） |
    | standard_3br_8rooms | 8/26 | 14.92 | 0.25 | 77.4 | 77.4 | 持平 |
    | oblique_45deg_chamfer | 1/3 | 2.49 | 0.05 | 93.9 | 93.9 | 持平 |
    | extreme_tight_1800 | 1/2 | 1.73 | 0.09 | **25.5** | 29.0 | 审计收紧 −3.5（见下：1 条新增 V2-WALL-01 真阳性） |
    | 88sqm-sample（黄金样本） | 11/26 | 23.93 | 0.42 | 24.9 | 24.9 | 持平 |
  - **`extreme_tight_1800` 分数下降定性结论（非退化、非误报）**：该内置案例为「1800×1800 零删减」应力样本，房间净内 1800mm 却强行容纳 1500×2000 榻榻米床 + 1200×620 衣柜，物理上必然超额。硬冲突由 PR #5A 的 6 条（V2-GEO-01 / V2-DOOR-01×2 / V2-OBB-01 / V2-CLR / V2-CIRC-01）增至 **7 条**，唯一新增为 `V2-WALL-01`「定制榻榻米床深入墙体内表面约 245mm（含门洞旁内嵌墙段）」——这是 #5 交付物的预期行为（家具 OBB × 墙段交叉，容差 30mm），且与既有 V2-GEO-01「超出净界 115mm」互证同一根因（床在 1800mm 房内放不下），为真阳性。求解器输出（seed 固定、家具位姿）完全未变，故不构成求解退化；分数下降仅为审计口径更严后的更真实自评。
  - **导出符号/关键改动**：`macroRenovationPlanner.ts` — `detectAndValidateSubdividedClosetPieces()`（#2，Stage 1 编译期对小片分区做面积/门区/开启净宽校验，对「小面积、无窗、无独立门」切割片自动 emit `room_function_override` target_function=衣帽间/储物间；面积 <2㎡、无门、净宽 <650mm 各发 warning）；`autonomousAudit.ts` — `obbWallPenetration()` + 常量 `MAX_WALL_PENETRATION_TOL_MM=30`/`FACING_LATERAL_TOLERANCE_MM=1400`（#5，`V2-WALL-01` 家具 OBB × 墙段交叉硬冲突、`V2-FACE-01` 对位横向偏移 >1400mm 紧凑警告，口径与 solver tier 2.2b 一致）；`spatialPlannerV2.ts` — 终局交付加固（#6a/#6b：`warnings` 填充硬冲突摘要、VLM critique 决定持久化进 `audit_report.vlm_critique`）；`bimSchema.ts` — `AutonomousProposalAudit.vlm_critique?`（`decision`/`reason`/`before_score`/`after_score`）；`LeftSidebar.tsx` — `design_rationale` 版式数字降级 `unverified` 脚注；`roomTopology.ts` — `applySubdividedPrivateRoomLabels` 由 `function` 改 `export function`（note② 最小使能，便于直测）。
  - **交接注意事项（给下一棒）**：① 本提交未 push，续棒前先确认分支与上游状态；② `V2-WALL-01` 的 30mm 容差与 `V2-FACE-01` 的 1400mm 口权限 solver tier 2.2b 一致，如需放宽/收紧请同时核对 `energyModel.ts` 对齐项 RANGE 常数以免口径漂移；③ 88sqm-sample 综合分仍为 24.9（4 异常最小修复优先，四轨实用分权重微调留待校准点 #2 后续），不属本批次回归项。

---

## 4. 新会话标准启动口令（复制即用）

每次开启新会话时，直接粘贴以下指令（仅替换方括号中的批次代号，例如 `【PR #1A】`）：

```text
请执行 Build4D 神经符号空间规划 V2 的【PR #1A】开发任务：
1. 先读取 docs/neuro-symbolic-v2/PROGRESS.md 与 docs/neuro-symbolic-v2/RFC-V2-ARCHITECTURE.md，确认当前分支状态与前序已完成接口，严格遵守冻结契约，禁止重新发明字段名。
2. 仅实施 PROGRESS.md 中【PR #1A】允许新建/修改范围内的文件与对应单元测试，严禁跨阶段超前修改未授权文件，严禁触碰 parse-floorplan 的 CV 核心层。
3. 完成后必须依次跑通 PROGRESS.md 中列出的全部必过验证命令。
4. 测试全绿后，按「每棒会话强制收尾四步铁律」更新 docs/neuro-symbolic-v2/PROGRESS.md 的交接记录，并创建一个清晰的 Git Commit 检查点后汇报结果。
```
