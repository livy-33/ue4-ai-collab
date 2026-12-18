---
name: ue4-hotfix-pak
description: >-
  UE4 热更增量 Pak 打包、命名优先级防溢出校验、跨平台 Cook 边界审计与 UnrealPak 四步校验工作流。
  用户要求制作热更 Pak、同步策划表打增量包、检查 Android/iOS 热更共享边界或准备 download_info 清单时使用。
---

# UE4 热更增量 Pak 打包与四步强制校验

本技能用于规范 UE4 增量热更 `.pak` 的生成、内容纯净度审计与发布前门禁，防止跨平台 Cook 混用、优先级溢出或误混工作区脏文件。

## 执行步骤

### 1. 读取规则与核查工作区
1. 先读 `.agents/rules/assets-hotfix-pak.md`；若涉及策划表同步，一并读 `.agents/rules/data-table-sync.md`。
2. 执行 `git status --short`，确认仅把本次目标清单内的文件纳入响应文件（`response.txt`），**严禁混入工作区其他未提交改动**。
3. 确认目标输出目录位于 `.gitignore` 忽略目录（如 `Saved/Builds/Pak/Hotfix-<YYMMDDNN>/`），严禁将 `.pak` 放入可提交目录。

### 2. 跨平台共享与命名边界核验
1. **检查文件类型决定平台归属**：
   - 若打包清单中**包含任意 `.uasset`/`.uexp`/`.ubulk`**，必须确认全部文件由同一 Git 提交针对目标平台（Win64 / Android ETC2·ASTC / iOS Metal）Cook 得到，严禁跨平台共用，并在描述中加平台后缀区分（如 `-ios` / `-android`）。
   - 若清单**仅含未 Cook 原始数据表/本地化文件**，确认是否可跨端共用，并逐渠道检查分渠道商品 ID/价格字段。
2. **命名硬约束校验**：
   - 必须全小写纯 ASCII，符合 `ue4-collab.config.json` 约定（推荐 `<project>_data_<desc>_<YYMMDDNN>_p.pak`）；
   - `<desc>` 位于序号之前、仅用 `[a-z0-9-]+`；
   - `<YYMMDDNN>` 为 **8 位纯数字**（日期 + 当日递增批次 `01`–`99`，严禁 10 位时间戳防 `int32` 溢出）；
   - 合并大型基础 Pak 时额外断言最终体积 `< 4 GiB`（`4,294,967,296` bytes）。

### 3. `UnrealPak` 四步强制校验
1. 核对所用 `UnrealPak` 与项目 `Engine/Build/Build.version` 一致。
2. 生成无 BOM UTF-8 `response.txt` 并依次执行四步校验：
   - **打包**：`UnrealPak <pak> -Create=<response.txt> -compress`
   - **健康检查**：`UnrealPak <pak> -Test`（断言全部条目 `OK` 且 `healthy`）
   - **清单与纯净度检查**：`UnrealPak <pak> -List`（核对公共挂载点、文件总数与路径，纯数据热更包断言不含 `.uasset`/`.uexp`/`.ubulk`）
   - **解包逐字节回验**：`UnrealPak <pak> -Extract <tmpDir>`，逐文件计算 SHA-256 并断言与源文件 100% 一致，验证通过后删除 `<tmpDir>`。

### 4. 生成清单片段与诚实交接
1. 输出 `download_info_snippet.txt`（仅含文件名、精确字节数与项目必需标记）与 `manifest.json`（源提交、每文件 SHA-256、Pak 大小与 SHA-256、校验结果）。
2. **未获明确部署授权时，严禁自动上传线上热更服或修改线上清单**；获授权发布时严格按「先传 Pak 并验证所有清晰度/渠道路径字节数与 SHA-256 → 最后更新清单 → 客户端复验」顺序执行。
3. 在交付回复末尾按 `.agents/rules/troubleshooting-and-handoff.md` 主动附带面向策划/测试的一句话版本变更列表。
