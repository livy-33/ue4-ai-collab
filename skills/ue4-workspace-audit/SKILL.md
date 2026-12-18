---
name: ue4-workspace-audit
description: >-
  UE4 工作区与 AI 协作环境只读体检工作流。接手新任务、换机迁移、怀疑打开了错误项目副本、
  遇到 Git LFS 损坏或修改了 AI 规则文件需要检查 24KB 截断与多工具桥接一致性时使用。
---

# UE4 工作区与 AI 协作健康体检（只读）

本技能在不改动任何业务代码或资产的前提下，快速摸清当前 UE4 工作区状态、进程锁风险、Git LFS 完整性与 AI 规范配置健康度。

## 检查项

### 1. 仓库身份与工作区卫生
- 输出仓库根绝对路径、当前分支、`HEAD` Commit、`git status --short` 摘要。
- 明确区分“已有未提交改动（须保留）”与“未跟踪文件”。

### 2. 运行中 UE4 进程与多副本冲突核查
- 列出当前运行的 `UE4Editor`、`UnrealBuildTool`、`UnrealPak`、`AutomationTool` 进程的 PID、可执行路径与完整命令行。
- 比对 `UE4Editor` 命令行中的 `.uproject` 与当前仓库路径是否一致；若指向其他历史副本目录，明确发出警告（不强杀进程）。
- 若存在 `Intermediate/Build/.../*.uhtmanifest`，输出其中记录的 `RootLocalPath`（上次实际编译引擎路径）供后续增量编译比对。

### 3. Git LFS 与 `.githooks` 机械门禁体检
- 检查 `git config --local --get core.hooksPath` 是否指向 `.githooks`，且 5 个核心钩子（`pre-commit` + 4 个 LFS 转发钩子）均为 LF 换行且具备可执行权限（Unix）。
- 抽查或运行 `git lfs status` 确认 `Content/` 关键资产不是未拉取的 `version https://git-lfs.github.com/spec/v1` 文本指针。

### 4. AI 协作规则与跨工具一致性检查
- 核查 `AGENTS.md`（目标 `< 12 KB`）与每份 `.agents/rules/*.md`（目标 `< 20 KB`，硬上限 `24,000` bytes）是否逼近或超过截断线。
- 核查多工具桥接：`CLAUDE.md` 是否引用 `@AGENTS.md`、`.agents/hooks.json` 与 `.claude/settings.json` JSON 语法是否合法、`.agents/skills/` 与 `.claude/skills/` 是否一致。
- 输出清晰的 `[PASS] / [WARN] / [FAIL]` 体检报告及最小修复命令，不擅自修改业务文件。
