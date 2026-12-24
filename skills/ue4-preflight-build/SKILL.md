---
name: ue4-preflight-build
description: >-
  UE4 编译前一致性核验与安全增量编译工作流。用户明确要求编译 UE4 编辑器、独立包或 Android/iOS 原生二进制，
  或汇总多个并发会话的 C++ 改动执行统一增量编译时使用；日常仅改码未要求编译时不得主动运行 UBT。
---

# UE4 编译前核验与统一增量编译

本技能用于在真正调用 `UnrealBuildTool` / `RunUAT` 前执行确定性防冲突检查，避免误用未打补丁的原版引擎、与其他会话抢 UBT 锁或因参数漂移清空 `PCH`/`.obj` 引发全量重编。

## 执行步骤

### 1. 确认编译授权与并发锁
1. 核实本轮用户已明确指令执行编译/打包；若仅要求改码，改为汇报待编译 C++ 清单并停止。
2. 检查当前机器是否存在正在运行的 `UE4Editor`、`UnrealBuildTool`、`UnrealPak` 或 `AutomationTool`：
   - 若正在运行的 `UE4Editor` 打开的是**当前仓库的 `.uproject`**，提醒用户先保存并关闭编辑器（**严禁强杀进程**），防止热重载/文件锁冲突。
   - 若已有另一个 `UnrealBuildTool` 正在构建同一仓库，必须等待其结束，禁止并行抢锁。

### 2. 读取项目配置与本机快照
1. 读取仓库根 `ue4-collab.config.json`（确认 `uprojectFile`、`defaultBuildPlatform`、`editorTarget`、`uhtManifests` / `win64UhtManifest`）与 `.agents/rules/local-environment.md`（若存在）。若 `defaultBuildPlatform` 为移动端（如 `Android`）且用户未明确要求调试/PIE/蓝图或刷新 Cook 宿主模块，不得默认先行或顺带编译宿主编辑器。
2. 按目标平台先阅读对应构建规则：`.agents/rules/build-win64.md`、`.agents/rules/build-android.md` 或 `.agents/rules/build-ios.md`。

### 3. 五项编译参数一致性强校验（防清空 PCH 与 Unity 大洗牌）
1. **引擎根目录一致性**：若对应目标的 `Intermediate/Build/.../*.uhtmanifest` 存在，解析 `RootLocalPath` 并断言与本次 `$engineRoot` 严格一致；同时核对 `Engine/Build/Build.version`。
2. **引擎补丁与 UBT 重建校验**：若项目采用专用已补丁引擎，运行补丁检查脚本并**显式断言输出为已适配状态**（不仅看退出码为 0），并确认 `UnrealBuildTool.exe` 已按补丁重建。
3. **编译器工具链与调试信息开关一致**：沿用本机固定唯一 VS/Xcode/NDK 路径，核对现有 `Binaries/` 中 `.pdb` 状态，不随意切换 `-NoDebugInfo`。
4. **复用固定 UBT 用户配置目录并关闭自适应 Unity**：指向固定共享 `BuildConfiguration.xml` 目录（不每次新建临时目录），确认配置 `<bUseAdaptiveUnityBuild>false</bUseAdaptiveUnityBuild>` 避免 `git commit` 后合并块洗牌，仅将本次 `-log=` 输出到带时间戳的新日志文件；检查 `MaxProcessorCount` 与物理内存匹配（16 GB 机建议 `<= 3`）。
5. **固定持久化 `TEMP`/`TMP`/`TMPDIR`**：在同一进程显式将临时目录指向固定持久化路径（如 `Saved/CompatibilityBuild/shared-tmp`），防止 AI 宿主临时目录失效引发 `cl.exe D8050`/`C1083`；日常增量不额外传 `-NoUBTMakefiles`。

### 4. 执行构建与诚实验收
1. 核对 `.uproject` 的 `PreBuildSteps` 是否会覆写 `*.Build.cs`，构建前后分别执行 `git status --short` 确认未产生意外脏文件。
2. 执行构建命令并捕获完整退出码与日志路径；若失败，定位日志中**首个实质错误**（区分 OOM / 工具链错选 / 源码错误，不盲目删 `Intermediate/`）。
3. 交付汇报必须分列：实际引擎路径与 `Build.version`、Git Commit、完整命令与退出码、产物路径与更新时间、以及明确的未验证项（如未启动编辑器、未 Cook、未真机测试）。
