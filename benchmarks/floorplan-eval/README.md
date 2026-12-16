# Build4D 多源户型识别与 2D 彩平图验证集指南

本目录用于存放本地 **10~15 张脱敏真实户型测试样本**（已被 `.dockerignore` 排除，不会打入生产容器），用于离线量化对比重构前后准确率与跨模型出图稳定性。

## 推荐样本配比（共 15 张）

1. **A. 清晰电子线稿 / CAD 导出（3 张）**：白底标准 CAD、黑底 AutoCAD 截图、含外围多级尺寸链图。
2. **B. 开发商营销彩平图（5 张）**：含木纹/瓷砖铺贴底纹、重度 2.5D 软装家具、水印与图例指南针。
3. **C. 手机拍照户型图（4 张）**：含 10°~25° 倾斜透视、局部阴影、浅色桌面无深色边界。
4. **D. 手绘草稿图（3 张）**：签字笔/铅笔草图、纸本折痕、手写尺寸标注。

## `manifest.json` 示例

```json
[
  {
    "id": "sample_01_marketing",
    "imageFile": "samples/01_marketing.jpg",
    "expectedSourceType": "marketing_color",
    "totalWidthMm": 11800,
    "walls": [
      { "id": "W1", "start": [0, 0], "end": [11800, 0], "thickness": 240, "is_load_bearing": true, "demolishable": false }
    ],
    "rooms": [
      { "id": "R1", "original_label": "客厅" }
    ],
    "openingsCount": 6,
    "predictionJsonFile": "outputs/01_pred.json",
    "generatedFloorplanImageFile": "outputs/01_colored.png"
  }
]
```

## 运行评估

```bash
npx tsx scripts/eval-pipeline.ts --dir=benchmarks/floorplan-eval
```
