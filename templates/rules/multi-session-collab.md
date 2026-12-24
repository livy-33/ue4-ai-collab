---
trigger: model_decision
description: UE4 大型项目多人与多 AI 会话并行开发防冲突规范（工作区所有权、先改码待确认统一增量编译、五项 UBT 参数锁定与防洗牌、UE4Editor 进程与二进制资产锁、高扇出头文件改前预警、按路径精确暂存）
---

# UE4 多人 / 多 AI 会话并行开发防冲突规范

大型 UE4 仓库同时存在多模块 C++、海量二进制 `.uasset`/`.umap`、昂贵的 Unity/PCH 编译缓存与高耦合全局头文件。当多个开发者或多个 AI 会话（Codex / Claude Code / AGY / Cursor）并发操作同一仓库或同一工作区时，必须严格遵守以下防冲突协议。

---

## 1. 会话启动前三项必检（Read-Only Preflight）

任何会话在修改源码、编辑资产、Cook 或构建前，先执行只读快照核对：

1. **确认工作区身份**：记录仓库绝对路径、`git rev-parse --abbrev-ref HEAD`、`git rev-parse HEAD` 与 `git status --short`。
2. **识别并尊重既有改动**：如果工作区已有未提交改动（可能是用户或其他 AI 会话的在制工作），**必须记录并原样保留**，不得擅自 `git checkout -- .`、`git reset --hard`、`git clean` 或将其无声混入本会话提交。
3. **检查运行中进程锁**：排查本机是否正在运行 `UE4Editor`、`UnrealBuildTool`、`UnrealPak` 或 `AutomationTool`：
   - Windows PowerShell：
     ```powershell
     Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'UE4Editor|UnrealBuildTool|UnrealPak|UAT' } |
       Select-Object ProcessId, Name, ExecutablePath, CommandLine
     ```
   - macOS / Linux：
     ```bash
     ps -ef | grep -E 'UE4Editor|UnrealBuildTool|UnrealPak|RunUAT' | grep -v grep
     ```
   - 严禁仅凭窗口标题或同版本号就认为编辑器打开的是当前仓库；必须以命令行里的 `.uproject` 绝对路径与当前日志路径交叉核对。

---

## 2. 防止并行 C++ 修改踩爆编译缓存（「先改码、后汇总统一增量编译」）

UE4 的 Unity Build（如 `Module.<Name>.*_of_N.cpp`）和 SharedPCH 极其敏感。多会话各自触发 UBT 会导致两大灾难：① 并发争抢 `Intermediate/` 文件锁直接报错；② 任一参数微小漂移就会让 UBT 先清空旧 `PCH`/`.obj` 再触发百余动作的全量重编。

### 强制协作节奏
1. **默认只改码不自动编译，且尊重项目默认目标平台**：AI 会话完成 C++（`.h`/`.cpp`/`.inl`/`.cs`）修改后，**除非用户本轮明确指令立刻编译或打包，否则禁止自动启动 `UnrealBuildTool`**。若项目在 `ue4-collab.config.json` 中将 `defaultBuildPlatform` 设为移动端（如 `Android`），日常增量开发默认不顺带编译宿主编辑器，仅在明确要求本机/网络调试、PIE/蓝图调整或 C++ 反射改动导致 Cook 需刷新宿主模块时按需编译。
2. **会话收尾汇报待编译清单**：在回复中列出本次改动的 C++ 文件路径、是否涉及公共头文件/反射宏（`UCLASS`/`USTRUCT`/`UPROPERTY`/`UFUNCTION`）变化，等待用户确认所有并行会话改完与编译目标后再统一触发一次增量总编译。
3. **复用完全一致的五项编译参数与防洗牌配置**（详见 `.agents/rules/build-win64.md`）：
   - 同一引擎根目录（与 `Intermediate/Build/.../*.uhtmanifest` 的 `RootLocalPath` 一致）；
   - 同一编译器工具链路径（同一机器禁止混用不同 VS/Xcode 安装目录）；
   - 一致的调试信息开关（不得随意增删 `-NoDebugInfo`）；
   - 固定的共享 UBT 用户配置目录，并在 `BuildConfiguration.xml` 中配置 `<bUseAdaptiveUnityBuild>false</bUseAdaptiveUnityBuild>`（避免 UBT 跟随 `git status` 踢出/并回 `.cpp` 导致每次 `git commit` 后触发大量 Unity 合并块大洗牌，同时不要每次新建临时配置目录）；
   - 固定持久化 `TEMP`/`TMP`/`TMPDIR`（指向仓库内固定临时目录，防止 AI 宿主临时目录清理后 `Makefile.ubt` 缓存失效引发 `cl.exe D8050`/`C1083`），日常增量不随意传 `-NoUBTMakefiles`。
4. **并行会话如需真正隔离编译**：必须使用独立 Git Worktree 或完全独立的工作区副本（绝不可对共用 `Source/` 或 `Intermediate/` 的目录软链接/Junction 并行构建）。

---

## 3. 二进制资产（`.uasset` / `.umap`）与 `UE4Editor` 锁冲突治理

UE4 二进制资产无法像代码一样三方文本合并，极易产生静默覆盖或损坏：

1. **严禁强杀正在运行的 `UE4Editor`**：如果目标 `.uasset` 被编辑器锁定，禁止 `Stop-Process -Force` / `kill -9`。应明确告知用户冲突资产路径，或保留离线同步计划，待用户保存并关闭编辑器后再处理。
2. **禁止多会话同时修改同一 `.uasset`/`.umap`**：在多代理并行分工（如 Subagent / 多终端）时，按模块与资产路径划分独占写权限；多个任务若需修改同一蓝图/地图，必须串行合入。
3. **严禁把 Cook 产物反拷进 `Content/`**：`Saved/Cooked/<Platform>/...` 下的 `.uasset`/`.uexp`/`.ubulk` 是剥离编辑器数据的运行时产物，覆写回 `Content/` 会永久破坏编辑器可编辑性。
4. **验证对象与当前仓库一致**：在历史副本（如 `Project_Build`）中打开的编辑器状态，不可作为当前 Git 工作区提交的验收证明。

---

## 4. 高扇出公共头文件改前预警与构建模板保护

1. **修改高扇出（多关联）头文件前必须先检索、预警并等待确认**：
   - 接手需求或准备修改 `.h`（或被多处包含的 `.inl`）前，**先检索其被 `#include` 的范围**，重点关注 PCH、全局 UI/业务枚举头、核心 GameInstance/PlayerController/Manager 基类头、高频数据表头，以及增改 `UCLASS`/`USTRUCT`/`UPROPERTY`/`UFUNCTION` 会触发 UHT 重生成 `.generated.h` 并级联重编的反射头文件。
   - 一旦确认该头文件关联多个 `.cpp`（会导致大量 Unity 合并块或 PCH 重编），**必须在动手改码前先向用户明确预警**：列出受影响的头文件及牵连范围，明确说明会造成大量 `.cpp` 重编、编译耗时较长。
   - 同时优先评估并给出低影响替代方案（例如：将实现收敛到单个 `.cpp` 或匿名命名空间、使用前向声明替代 `#include`、采用 PIMPL、通过蓝图软路径加载或复用枚举末尾预留占位项），待用户确认接受大范围重编或选定低影响方案后再修改。
2. **核对 `.uproject` 的 `PreBuildSteps` 与 `*.Build.cs` 模板**：
   - UBT 执行 `PreBuildSteps` 时按**宿主平台**（Host Platform，而非目标平台）选取脚本（例如 Windows 上编译 Android 仍执行 `Win64` 步骤）。
   - 如果项目通过 `PreBuildSteps` 将模板 `Build.cs` 覆盖到 `Source/<Module>/<Module>.Build.cs`，修改依赖或编译选项时**必须同步修改模板与目标文件**，否则下次编译改动会被静默冲掉。

---

## 5. Git 暂存与提交隔离规范

1. **严禁 `git add .` 或 `git add -A`**：在多人/多会话共用工作区时，全量暂存会把其他会话的半成品、测试临时配置或未验证文件一并提交。
2. **按路径显式暂存并核对 Diff**：只 `git add -- <明确文件列表>`，提交前核对 `git status --short`、`git diff --cached --stat` 与 `git lfs status`。
3. **本机快照不污染共享规范**：个人机器的引擎路径、本地 SDK 路径、本机签名 keystore 路径仅记录在本机 `local-environment.md` 中，**严禁**把个人路径硬编码进团队共享的 `AGENTS.md`、`.Build.cs`、`.ini` 或脚本默认值。
4. **保持 `.githooks` 始终启用**：提交时不得习惯性附加 `--no-verify` 绕过门禁；若确有评审通过的例外，必须在提交说明中写明原因。
