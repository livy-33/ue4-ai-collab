---
trigger: model_decision
description: UE4 Windows x64 宿主环境准备、专用引擎副本补丁隔离、UBT 重建、编译前五项一致性与防洗牌检查、PowerShell 脚本边界、Win64 Editor 按需增量编译与独立游戏包验收规范
---

# Win64 编辑器与独立游戏包构建规范（UE {{UE_VERSION}}）

先核对 `.agents/rules/local-environment.md`（若尚未建档则参照 `local-environment.template.md`），区分「本机日常增量开发」与「新机器初始化」。若项目在 `ue4-collab.config.json` 中将 `defaultBuildPlatform` 设为移动端（如 `Android`），日常增量开发默认**不编译 Win64 编辑器**，仅在用户明确要求本机/网络调试、PIE 预览、调整蓝图/UMG，或新机器初始化 / C++ 反射改动导致 Cook 需刷新宿主编辑器模块时按需执行第 3 节。

---

## 1. 独立可写引擎与短路径原则

1. **禁止直接修改共享官方引擎安装目录**：如需对引擎源码（头文件、UBT `.cs`、Android/iOS 构建模板）打补丁，必须将官方 UE `{{UE_VERSION}}` 完整复制到独立可写目录（如 `D:\UE4Compat`），避免使用指向官方安装的硬链接。
2. **使用短且无空格的纯 ASCII 路径**：引擎、仓库、SDK 与 Gradle/UBT 缓存均应放在无空格、无中文、非同步盘/网络盘的短路径下（防止历史 `PreBuildSteps` 未加引号的 `copy` 命令或 UHT/aapt 路径截断报错）。
3. **工具链版本严格匹配**：使用当前 UE 版本验证过的 MSVC 工具集与 Windows SDK（例如 UE4.18–4.22 常用 VS2017 v141，UE4.25–4.27 常用 VS2019 v142），不要默认认为新版 VS2022/v143 是等价替代。
4. **引擎头文件补丁 ABI 约束**：在不重编引擎核心 DLL 的前提下向引擎公开头补充辅助方法时，**严禁新增成员变量或虚函数**（避免破坏类内存布局），新增辅助方法须保持 `FORCEINLINE` 防止缺少 DLL 导出引发链接失败。
5. **Windows 协作脚本解释器边界**：若本机选用 PowerShell 7（`pwsh`）执行协作与复现脚本，复现命令应显式带上 `-NoLogo -NoProfile` 并在同一进程内设置环境变量；仓库既有的 `.cmd` 或 Windows PowerShell 5.1（`powershell.exe`）启动器**不要为了“统一解释器”擅自改写**，除非单独验证兼容性。

---

## 2. 编译前必检：防止误用原版引擎与清空增量缓存

同一台机器常同时装有官方原版引擎与专用已补丁引擎。**严禁仅凭桌面快捷方式或默认 Epic 安装目录直接运行 UBT**——误用错误引擎不仅会触发莫名编译失败，还会在报错前由 UBT 提前删除现有 `PCH` 与 `.obj` 缓存，导致后续百余动作全量重编。

启动 `UnrealBuildTool` 前必须执行三项只读检查：

1. **交叉核对 `.uhtmanifest` 的缓存引擎路径**：
   ```powershell
   $uhtManifest = Join-Path $projectRoot 'Intermediate\Build\Win64\{{EDITOR_TARGET}}\Development\{{EDITOR_TARGET}}.uhtmanifest'
   if (Test-Path -LiteralPath $uhtManifest) {
       $cachedEngine = (Get-Content -LiteralPath $uhtManifest -Raw | ConvertFrom-Json).RootLocalPath
       if ($cachedEngine -and ($cachedEngine.TrimEnd('\') -ne $engineRoot.TrimEnd('\'))) {
           throw "选定引擎 ($engineRoot) 与缓存引擎 ($cachedEngine) 不一致，停止构建以免清空 PCH！"
       }
   }
   ```
2. **核验引擎补丁状态与退出码语义**：若项目使用引擎补丁校验脚本（如 `-CheckOnly`），必须**显式断言输出为已适配状态**（不要只看退出码为 0，很多检查脚本对原版文件也返回 0）。
3. **确认 UBT 已按补丁重建**：修改引擎 `Engine/Source/Programs/UnrealBuildTool/**/*.cs` 不会自动更新 `UnrealBuildTool.exe`，须确认目标二进制已重新编译并更新到 `Engine/Binaries/DotNET/UnrealBuildTool.exe`（禁止用 Epic Launcher「验证文件」修复专用副本，以免补丁被还原）。

---

## 3. 多会话汇总后的统一增量编译（五项参数锁定与防洗牌配置）

遵守 `.agents/rules/multi-session-collab.md` 的「先改码、待确认再统一增量编译」与「高扇出头文件改前预警」纪律。获准编译时，**以下五项参数与防洗牌配置必须在同一机器的所有会话中严格一致**，任一项漂移都会导致 `cl.exe` 命令行变化、临时目录失效或 Unity 块大洗牌，从而触发 40–150+ 项重编：

| 参数 | 锁定要求 | 漂移后果 |
| --- | --- | --- |
| 1. 引擎根目录 | 与 `*.uhtmanifest` 中 `RootLocalPath` 逐字一致 | 清空 `SharedPCH` 与全部 `.obj` |
| 2. 编译器安装路径 | 本机固定单一 VS BuildTools/IDE 路径，禁止两套 VS 混用 | 编译器路径/宏变化触发全量重编 |
| 3. 调试信息开关 | 不在已有缓存的工作区随意增删 `-NoDebugInfo`（核对现存 `.pdb` 状态） | 编译标志不一致触发全量重编 |
| 4. UBT 用户配置目录与自适应 Unity | 复用固定共享目录（如 `Saved\CompatibilityBuild\shared-ue-user`），并在 `BuildConfiguration.xml` 中配置 `<bUseAdaptiveUnityBuild>false</bUseAdaptiveUnityBuild>`；仅将本次 `-log=` 写入独立时间戳文件 | 新建临时配置会触发全量 Makefile 与 include 扫描；开启自适应 Unity 会在每次 `git commit` 清空工作区后触发几十个 `Module.*.cpp` 合并块大洗牌重编 |
| 5. 持久化 `TEMP`/`TMP`/`TMPDIR` | 调用 UBT 前在同一进程显式将 `TEMP`/`TMP`/`TMPDIR` 指向固定持久化目录（如 `Saved\CompatibilityBuild\shared-tmp`，预先创建）；日常增量不额外传 `-NoUBTMakefiles`，并尽量避免无谓的 `.h` 反射宏（`UCLASS`/`USTRUCT`/`UFUNCTION`）改动 | AI 宿主或临时沙盒重启清理旧临时目录后，`Makefile.ubt` 缓存的旧 `TMP` 失效引发 `cl.exe D8050` / `C1083` 报错 |

### 内存与并发度控制
- 大型 UE4 模块单个 Unity 编译单元（`Module.*.cpp`）峰值内存可达 **1.5–3.0 GB**。
- 在共享 `BuildConfiguration.xml` 中合理设置 `MaxProcessorCount`（16 GB 内存机建议 `2`–`3` 并发，32 GB 及以上按需提高），避免打满物理内存引发严重磁盘换页或 `cl.exe` OOM（**切勿把 OOM 误判为源码错误，也勿盲目清 `Intermediate/`**）。

### 标准调用模板（Windows PowerShell）

```powershell
$sharedTmp = Join-Path $projectRoot 'Saved\CompatibilityBuild\shared-tmp'
New-Item -ItemType Directory -Path $sharedTmp -Force | Out-Null
$env:TEMP = $sharedTmp; $env:TMP = $sharedTmp; $env:TMPDIR = $sharedTmp

$ubtExe = Join-Path $engineRoot 'Engine\Binaries\DotNET\UnrealBuildTool.exe'
$buildLog = Join-Path $projectRoot ("Saved\CompatibilityBuild\ubt-editor-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + ".log")
# 仅在首次初始化或增删源码文件时执行 -projectfiles，日常修改可跳过
# & $ubtExe -projectfiles "-project=$projectFile" -game -progress
& $ubtExe {{EDITOR_TARGET}} Win64 Development "-project=$projectFile" -noxge -NoHotReload "-log=$buildLog"
if ($LASTEXITCODE -ne 0) { throw "Win64 Editor 编译失败，请检查 $buildLog 中首个实质错误。" }
```

---

## 4. Win64 编辑器与独立游戏包验收边界

1. **编辑器验收**：
   - UBT 退出码 0，确认 `Binaries/Win64/` 中主模块 DLL、编辑器插件 DLL 与 `UE4Editor.modules` 已更新；
   - 首次以明确引擎路径启动：`& "$engineRoot\Engine\Binaries\Win64\UE4Editor.exe" $projectFile -log "-abslog=<独立日志>"`；
   - 核对日志中的实际项目路径、Engine Version 与模块加载，确认无 `missing or built with a different engine version`；
   - 区分可选性能分析 DLL 警告（如 `aqProf.dll`、`VSPerf*.dll`、`VtuneApi*.dll` 缺失属常见非致命提示）与真正模块加载失败。
2. **Win64 独立游戏包（Standalone）**：
   - Editor DLL 生成**不等于**独立游戏 EXE 构建通过；独立包须另行编译 `{{PROJECT_NAME}} Win64 Development/Shipping` 并使用 `RunUAT.bat BuildCookRun -platform=Win64 -build -cook -stage -pak -package -archive` 重新 Cook Windows 资产（严禁混入移动端已 Cook 覆盖层）。
3. **诚实汇报**：完整记录引擎路径、Git Commit/未提交差异、编译器/SDK 版本、实际命令、退出码、日志与未验证范围。
