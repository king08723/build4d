# Build4D Agent 开发与防回归规范（parse-floorplan）

本文件定义了修改 `parse-floorplan` 多源户型识别与矢量化链路时，所有编码 Agent 必须严格遵守的防回归铁律。

---

## 1. 架构分层：Core 冻结 vs. Per-Type Profile 隔离

- **冻结核心层（非必要不改动，改动须跨全类别验证）**：
  - 5 色语义核心契约：`CORE_5COLOR_CONTRACT`（[semanticFloorplanTranslator.ts](file:///Users/jyy/Documents/antigravityProjects/build4d/src/server/services/semanticFloorplanTranslator.ts)）
  - 5 色 HSV 切片与 ECC 配准：[registration.py](file:///Users/jyy/Documents/antigravityProjects/build4d/services/cv-vectorizer/app/registration.py)
  - 几何矢量化主干与 BIM 拓扑装配：[vectorizer.py](file:///Users/jyy/Documents/antigravityProjects/build4d/services/cv-vectorizer/app/vectorizer.py)、[bim_rules.py](file:///Users/jyy/Documents/antigravityProjects/build4d/services/cv-vectorizer/app/bim_rules.py)、[cvToBimAdapter.ts](file:///Users/jyy/Documents/antigravityProjects/build4d/src/server/services/cvToBimAdapter.ts)
- **按输入类别隔离层（优先调优落点）**：
  - Python CV Profile 参数表：[profiles.py](file:///Users/jyy/Documents/antigravityProjects/build4d/services/cv-vectorizer/app/profiles.py)（4 类：`cad` / `marketing_color` / `photo` / `sketch`）
  - TypeScript 语义 Prompt Delta：[floorplanProfiles.ts](file:///Users/jyy/Documents/antigravityProjects/build4d/src/server/services/floorplanProfiles.ts)
  - 几何拓扑能力（如「异形图」非正交斜墙）属于通用核心几何维度，禁止塞入 `source_type` 枚举。

---

## 2. 四条防回归铁律

### 铁律一：先查中间产物定根因，严禁盲改
排查任何户型识别失败或质量退化时，**必须先检查中间产物**再动代码：
1. `normalized.png` + `classification_reason`（定位 Stage 1 预处理/分类问题）
2. `semantic.png`（定位 Stage 2 5 色语义翻译问题）
3. `ocr.json`（定位 Stage 2B RapidOCR 漏检/误识问题）
4. `vectorize.json`（定位 Stage 3-4 CV 矢量化或定尺装配问题）

可通过以下命令对单图生成完整诊断产物（输出到 `debug_outputs/eval-runs/<timestamp>/<id>/`）：
```bash
npm run test:floorplan:e2e -- --case=<case_id>
```

### 铁律二：爆炸半径锁定到单一 Profile
- 针对某类图片（如 `marketing_color`、`photo`、`sketch`）的调优，必须优先修改对应 Profile 的短 Prompt Delta 或 `profiles.py` 参数。
- 严禁在 `vectorizer.py`、`bim_rules.py` 或 `CORE_5COLOR_CONTRACT` 中散落 `if source_type == ...` 的特判分支。

### 铁律三：禁止单图过拟合
- 严禁基于文件名、单张图固定像素坐标、单张图特有文案或硬编码尺寸写补丁。
- 任何阈值或规则改动必须对应一类可复现的通用视觉或几何物理特征，并能通过单元测试与跨类别回归验证。

### 铁律四：交付前必须提供修改前后跨类别回归对比
修改 `parse-floorplan` 相关任何文件后，标记完成前必须执行并附上结果：
1. 确定性单测与类型检查：
   ```bash
   npm run test:cv
   npm run test:pipeline
   npm run lint
   ```
2. 0 API 成本跨类别黄金回归（需本地启动 `npm run dev:cv`）：
   ```bash
   npm run test:floorplan:cv
   ```
   - 任何 `tier: "gate"` 样本失败均视为阻断回归，必须修复后才能交付。
   - 弱项类别（`tier: "watchlist"`）修复稳定并录制缓存后，应将其晋升为 `tier: "gate"`。
3. 若改动了 Stage 1 预处理器或 Stage 2 Prompt，必须额外对受影响类别执行选择性 E2E 验证（并在确认提升后使用 `--record` 刷新黄金缓存）：
   ```bash
   npm run test:floorplan:e2e -- --category=<category> --limit=2
   ```

---

## 3. 空间规划 V2（`generate-proposals` 神经符号管线）跨会话接力规范

当任务涉及 `generate-proposals` 空间规划、拆改分区、主动布局求解器（`ergonomicSolverV2`）或三级自治审计报告开发时：
1. **开场必读**：动代码前必须先读取 [PROGRESS.md](file:///Users/jyy/Documents/antigravityProjects/build4d/docs/neuro-symbolic-v2/PROGRESS.md) 与冻结架构契约 [RFC-V2-ARCHITECTURE.md](file:///Users/jyy/Documents/antigravityProjects/build4d/docs/neuro-symbolic-v2/RFC-V2-ARCHITECTURE.md)。
2. **严锁批次边界**：单次会话仅允许新建或修改当前指定批次（如 `PR #1A`）授权的文件，严禁跨批次超前改代码，严禁触碰上文第 1 节 `parse-floorplan` 冻结核心层。
3. **收尾必更**：测试全绿后必须按 `PROGRESS.md` 第 2 节「每棒会话强制收尾四步铁律」更新交接记录并生成原子 Git Commit 检查点。
