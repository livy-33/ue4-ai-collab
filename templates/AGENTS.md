# {{PROJECT_NAME}}：AI 协作入口与 UE4 核心红线（UE {{UE_VERSION}}）

本文件为仓库常驻唯一入口（严格控制在 12 KB 以内，远低于 24 KB 规则截断阈值），提供项目基线、团队防冲突全局红线及按需规则/技能索引。执行对应领域的任务前，**必须先按下方路由表读取对应规则文件或技能再操作**。

> **跨工具提示**：本文件是 Codex、Antigravity（AGY）、Claude Code（经 `CLAUDE.md` 导入）、Cursor 与 Copilot 的**唯一真源（Single Source of Truth）**。修改通用规范请只修改本文件与 `.agents/`，勿在其他桥接文件中复制粘贴正文。

先按用户要求明确：宿主系统、目标平台、架构、构建配置（Development / Shipping）及验收范围（原生编译 / 启动包 / 全量 Cook / 真机运行）。未指定时默认目标为{{DEFAULT_BUILD_TARGET_DESC}}，项目入口为 `{{UPROJECT_FILE}}`。

---

## 1. 按需规则与技能路由表

| 任务场景 | 先读规则（`.agents/rules/`） | 推荐技能（`.agents/skills/`） |
| --- | --- | --- |
| 多人/多 AI 会话防冲突、编辑器文件锁、暂存隔离 | `multi-session-collab.md` | `ue4-workspace-audit` |
| 本机路径/工具链快照核对、新机器迁移初始化 | `local-environment.md`（参考 `local-environment.template.md`） | `ue4-workspace-audit` |
| Win64 编辑器与独立包编译、引擎补丁、UBT 增量编译 | `build-win64.md` | `ue4-preflight-build` |
| Android NDK/SDK/Gradle、依赖固定、签名、分区存储、APK 命名 | `build-android.md` | `ue4-preflight-build` |
| Mac 宿主与 iOS 真机/模拟器项目外构建、签名、Metal、日志 | `build-ios.md` | `ue4-preflight-build` |
| 源资产 vs Cook 产物边界、热更增量 Pak、跨端共享、三阶段发布 | `assets-hotfix-pak.md` | `ue4-hotfix-pak` |
| 策划表/配表安全同步、防静默覆盖与增量 Pak 四步校验 | `data-table-sync.md` | `ue4-hotfix-pak` |
| 新增游戏内功能 UI（UMG 规范）、通用弹窗复用、CJK 复合字体 | `ui-and-fonts.md` | — |
| 跨机故障排查、诚实验证边界、Git Commit 与发群版本变更单 | `troubleshooting-and-handoff.md` | `ue4-commit-and-handoff` |

---

## 2. 项目基线事实（可按项目实情维护）

- **引擎基线**：UE `{{UE_VERSION}}`（每次构建前以目标引擎 `Engine/Build/Build.version` 核实真实版本与 Changelist；若项目使用带兼容补丁的专用可写引擎副本，不得误用官方原版引擎，也不得手改 `.modules` 的 BuildId 绕过兼容检查）。
- **构建产物与 LFS**：根级 `Binaries/`、`Intermediate/`、`Saved/` 不入库；`gitGuard.requireLfs` 默认为 `true`，此时插件二进制、`.uasset`/`.umap`/贴图/音频/数据表受 Git LFS 管理。若项目完全不使用 LFS 并明确设为 `false`，跳过本文及配套规则、技能中的 LFS 专项操作。任何操作前确认文件不是 `version https://git-lfs.github.com/spec/v1` 未拉取指针。
- **配置与补丁源**：项目配置见 `ue4-collab.config.json`；历史遗留批处理/旧 CI 脚本仅作参考，未核实路径和上传动作前**严禁直接执行**。
- **诚实验证原则**：严禁把“编辑成功 / DLL 生成 / 静态语法检查通过”表述为“跨机器全量构建或真机运行通过”。已完成项与未执行项必须分列写明。

---

## 3. 团队防冲突全局红线（所有会话无条件遵守）

### 3.1 多会话并行开发与「先改码、待确认再统一增量编译」
- **禁止擅自自动启动 `UnrealBuildTool`**：完成 C++ 修改后，除非用户本轮明确指令“立即编译/打包”，否则**不得自动触发 UBT 编译**。应先汇报本次改动的 C++ 文件清单与影响面，等待用户汇总多会话修改并确认目标平台后再统一做一次增量编译（避免多会话抢 UBT 锁、无效编译非目标平台或互相清空 PCH 触发百余文件全量重编）。
- **编译前必检 5 项参数一致性与防洗牌配置**：每次执行 UBT 前，必须先核对 `Intermediate/Build/.../*.uhtmanifest` 的 `RootLocalPath`，并确保与本机缓存完全一致的五项参数不漂移：① 引擎根目录（且已打完必需补丁、UBT 已重建）；② 编译器工具链路径；③ 调试信息开关（如 `-NoDebugInfo` 不得随意切换）；④ 固定共享 `BuildConfiguration.xml` 用户目录，并配置 `<bUseAdaptiveUnityBuild>false</bUseAdaptiveUnityBuild>` 防止 `git commit` 后合并块大洗牌；⑤ 固定持久化 `TEMP`/`TMP`/`TMPDIR`（防止 AI 宿主临时目录清理后 `Makefile.ubt` 缓存失效引发 `cl.exe D8050`/`C1083`），日常增量不随意传 `-NoUBTMakefiles`。
- **高扇出头文件改前预警与构建模板保护**：修改 `.h` 或公共 `.inl` 前，须先检索其 `#include` 影响范围（重点关注 PCH、全局枚举、高频基类/Manager 及会触发 UHT 重生成 `.generated.h` 并级联重编的 `UCLASS`/`USTRUCT`/`UPROPERTY`/`UFUNCTION` 改动）；一旦确认关联多个 `.cpp`，**动手前必须先向用户预警大范围重编耗时，并优先给出低影响替代方案（收敛到单 `.cpp`、前向声明、路径注册/预留枚举），待确认后再改**。若 `.uproject` 的 `PreBuildSteps` 会覆盖 `*.Build.cs`（UBT 按**宿主平台**选取），修改构建规则必须同步模板文件。

### 3.2 多副本工作区核验与 `UE4Editor` 进程锁保护
- 操作、保存资产、Cook 或验收前，先记录当前仓库绝对路径、分支、`HEAD` 及 `git status --short`。
- 若本机存在运行中的 `UE4Editor`，必须核对其可执行路径与命令行中的 `.uproject` 绝对路径，**不得仅凭窗口标题或同版本引擎就认定是当前仓库**；更**严禁强杀正在运行或锁定 `.uasset` 的编辑器进程**，以免丢失他人/用户未保存资产。
- 历史副本或独立构建目录中的运行结果，不得直接作为当前 Git 提交的验收证据。

### 3.3 Git 卫生、源资产唯一真源与 `.githooks` 机械门禁
- **保留他人/既有未提交改动**：操作前先检查 `git status --short`，严禁为图省事执行全仓 `git reset --hard`、`git clean -fdx` 或把历史副本整树覆盖回工作区。
- **严禁 `git add .` 盲目全量暂存**：必须按路径精确暂存本次任务涉及的文件，提交前核对 `git status --short`、`git diff --stat` 与 `git lfs status`。
- **严格区分源资产与派生/交付二进制**：
  - `Content/` 源资产（`*.uasset`、`*.umap`、原始数据表等）是唯一真源，启用 LFS 时必须命中 `.gitattributes` 的 Git LFS 规则；
  - `Saved/`、`Intermediate/`、根级 `Binaries/`、`*.pak`/`*.apk`/`*.obb`/`*.aab`/`*.ipa`、`*.psd`、本地运行残留及签名私钥/凭据（`*.keystore`/`*.jks`/`*.p12`/`*.mobileprovision`/`.env`）**严禁入库**；
  - Cook 产物（`*.uexp`/`*.ubulk`）禁止反拷进 `Content/`；若项目存在经批准的固定覆盖层目录，必须成对维护 `.uasset`/`.uexp` 并同步提交对应 `Content/` 源资产。
- **强制启用跨平台 `.githooks/`**：通过仓库脚本配置 `core.hooksPath = .githooks`（含 `pre-commit` 与 4 个按项目配置启用的 Git LFS 转发钩子）；常规提交禁止 `--no-verify`。

### 3.4 跨平台热更、移动端存储与 UI 规范红线
- **跨平台 Cook 严禁混用**：仅含未 Cook 原始数据表/本地化文件的 Pak 可按规范跨端共享；含 `.uasset`/`.uexp`/`.ubulk` 的 Pak 必须由同一源提交按目标平台（Win64 / Android ETC2·ASTC / iOS Metal）分别 Cook，绝不可跨端混装。
- **热更 Pak 命名与优先级**：全小写纯 ASCII，递增序号采用 8 位日期批次（`YYMMDDNN`）避免 `int32` 优先级溢出；发布必须遵守「先传 Pak 并双路校验字节数/SHA-256 → 最后更新清单」顺序。未获明确授权不得自动上传线上热更服。
- **Android 11+（Scoped Storage）本地文件持久化**：目标 SDK >= 30 且关闭外部私有目录映射时，禁止运行时持久化直接使用 `FPaths::ProjectSavedDir()` / `GameSavedDir()`，必须统一走应用专属沙盒目录封装。
- **新增游戏内功能 UI**：默认采用标准 UMG 蓝图 + C++ `BIND_WIDGET` 契约，常规弹窗复用项目通用弹窗组件，不改 `BIND_WIDGET` 契约即可支持纯 Cook 热更；避免用纯 Slate 硬编码或 UFS 裸图替代常规业务界面。

### 3.5 统一提交注释与版本变更追踪
- 每次 `git commit` 统一采用「`<type>(<scope>): <中文简要总述>` + `本次完成任务列表：`（带任务 ID 或核查后标注 `[额外任务]`）+ `验证状态：`」格式（详模板见 `.agents/rules/troubleshooting-and-handoff.md`）。
- 交付测试包（APK/IPA）或热更增量 `.pak` 后，回复末尾主动附带可直接复制发策划/测试群的一句话版本变更列表，且**严格核实任务编号，不得编造 ID**。

---

## 4. 本项目补充约定（团队自定义区）

> 在下方补充本项目特有的硬约束（保持简洁，详细流程请拆入 `.agents/rules/*.md`，确保本文件总大小始终 `< 12 KB`）。

<!-- ue4-collab:project-custom-start -->
- （示例）主开发分支：`main` / `dev/*`，合入发布分支前需通过团队评审。
- （示例）本机路径、外置签名密钥指纹与共享交付地址请维护在 `.agents/rules/local-environment.md`，不写入本共享文件。
<!-- ue4-collab:project-custom-end -->
