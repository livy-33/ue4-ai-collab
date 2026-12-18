# ue4-ai-collab — UE4 大型项目跨工具 AI 协作规范套件

> **Cross-tool AI collaboration governance kit for large Unreal Engine 4 teams** — supports **Codex**, **Claude Code**, **Antigravity (AGY)**, **Cursor**, and **GitHub Copilot** via a single source of truth (`AGENTS.md` + `.agents/`), reusable Agent Skills, and deterministic Git/Agent hooks.

面向大型 **Unreal Engine 4** 项目团队的通用 AI 协作治理框架，抽象自大型跨端商业 UE4 项目的实战防踩坑经验。旨在让多位开发者与多个并行 AI 会话（**Codex、Claude Code、Antigravity / AGY、Cursor、GitHub Copilot**）在同一 UE4 仓库中高效协作而不互相踩坏编译缓存、锁定资产、污染 Git/LFS 或误发构建产物。

- **GitHub 仓库**：`https://github.com/livy-33/ue4-ai-collab`
- **运行要求**：仅需 `Node.js >= 18`（零第三方 npm 依赖，克隆即用）

```bash
git clone https://github.com/livy-33/ue4-ai-collab.git
cd ue4-ai-collab
node ./bin/ue4-collab.mjs doctor --self
```

## 为什么选择「项目注入 + Skills + 机械门禁」混合最优解？

详细对比与设计推导见 [架构选型决策文档](docs/architecture-decision.md)，核心结论如下：

| 方案 | 能否防多会话并发冲突 | 团队 Git 自动同步 | 上下文开销 | 跨工具一致性 |
| --- | --- | --- | --- | --- |
| 纯 Skills（仅按需触发） | **弱**（改普通 Bug 时不会触发构建/提交 Skill，极易误跑 UBT 清空 PCH 或 `git add .`） | 差（全局目录因机而异） | 低 | 中 |
| 纯项目注入（单一大文档） | 中（容易超 24 KB 截断线导致尾部红线静默丢失） | 强 | **高** | 中（Claude 不自动读 `AGENTS.md`） |
| **本方案：混合三层架构（最优解）** | **强**（常驻薄入口 + 生命周期 Hook + Git pre-commit 三重兜底） | **强**（随仓库版本化） | **极低**（入口 <12 KB，规则/技能渐进加载） | **极高**（唯一真源 + 自动薄桥接） |

### 四层协同架构

1. **第一层 · 常驻薄入口（`AGENTS.md` < 12 KB）**：随项目 Git 版本化，仅放**无条件全局红线**（多会话延迟统一增量编译、四项编译参数锁定、编辑器文件锁、源资产 vs Cook 产物边界、诚实验证原则、统一提交规范）与按需路由索引表。
2. **第二层 · 渐进式知识模块（`.agents/rules/*.md` + `.agents/skills/*`）**：
   - 9 份领域规则文件（单文件严格 `< 20 KB`，预留安全余量以防 AGY 等工具 24 KB 截断）；
   - 4 个标准 Open Agent Skills（`ue4-preflight-build`、`ue4-hotfix-pak`、`ue4-commit-and-handoff`、`ue4-workspace-audit`），既随项目注入到 `.agents/skills/`，也支持一键安装到全局工具目录。
3. **第三层 · 确定性机械门禁（`.githooks/` + Agent Hooks）**：
   - POSIX 跨平台 `.githooks/pre-commit` + 4 个 Git LFS 转发钩子（无论成员使用哪款 AI 或纯手工提交均生效）；
   - 零依赖双协议 Agent 钩子（`.agents/hooks/check-deferred-build.mjs`），同时兼容 **Antigravity** 与 **Claude Code**，防止多会话各自触发 UBT 抢锁。
4. **第四层 · 多 AI 工具自动桥接层**：以 `AGENTS.md` + `.agents/` 为**唯一真源（Single Source of Truth）**，CLI 一键生成各工具薄入口（`CLAUDE.md`、`@AGENTS.md`、`.claude/settings.json`、`.claude/skills/`、`.cursor/rules/ue4-collab.mdc`、`.github/copilot-instructions.md`），避免多份规则各自漂移。

## 目录结构

```text
ue4-ai-collab/
├── bin/ue4-collab.mjs             # 零依赖 CLI：init / sync / install-skills / doctor
├── docs/
│   ├── architecture-decision.md   # 架构选型：项目注入 vs Skills vs 混合三层
│   ├── multi-tool-compatibility.md# Codex / Claude Code / AGY / Cursor / Copilot 接入矩阵
│   └── migration-from-legacy.md   # 老 UE4 项目渐进式接入指南
├── templates/
│   ├── ue4-collab.config.json     # 项目元数据配置模板（项目名、UE版本、模块、覆盖层边界）
│   ├── AGENTS.md                  # 常驻薄入口模板（<12 KB）
│   ├── adapters/                  # CLAUDE.md / Cursor / Copilot / AGY Hooks / Claude Hooks
│   ├── rules/                     # 9 份按需路由规则模板（均 <20 KB）
│   ├── hooks/                     # 跨工具 Agent 生命周期钩子脚本
│   └── githooks/                  # 跨平台 POSIX Git 门禁 + LFS 转发 + 安装脚本
└── skills/                        # 4 个通用 UE4 标准化 Skills（含 agents/openai.yaml）
```

## 快速上手（无需 `npm install`，仅需 Node.js >= 18）

### 1. 向目标 UE4 项目一键注入规范（推荐团队方式）

```bash
node ./bin/ue4-collab.mjs init \
  --target "E:/Projects/MyUE4Game" \
  --name "MyUE4Game" \
  --ue "4.27.2" \
  --tools all \
  --with-githooks \
  --with-agent-hooks
```

注入后在目标 UE4 仓库中启用 Git 门禁：
- **Windows PowerShell**：`powershell -ExecutionPolicy Bypass -File .githooks\Install-GitHooks.ps1`
- **macOS / Linux / Git Bash**：`sh .githooks/install-githooks.sh`

### 2. 单独将通用 UE4 Skills 安装到本机全局 AI 工具（可选）

适合尚未改造仓库、但希望先在个人机器的 Codex / Claude Code / Antigravity 中获得 UE4 编译前检、热更 Pak 校验与提交审计能力的场景：

```bash
node ./bin/ue4-collab.mjs install-skills --tools agy,claude,codex --scope global
```

### 3. 运行健康体检（防 24 KB 截断、防桥接漂移、防钩子换行损坏）

```bash
# 检查模板库自身
node ./bin/ue4-collab.mjs doctor --self

# 检查已注入的目标 UE4 项目
node ./bin/ue4-collab.mjs doctor --target "E:/Projects/MyUE4Game"
```

### 4. 升级已接入项目的通用骨架

编辑 `ue4-collab.config.json` 或上游规范迭代后，可执行增量同步（默认保留目标项目已有 `local-environment.md` 与标记为自定义的内容，支持 `--dry-run` 预览）：

```bash
node ./bin/ue4-collab.mjs sync --target "E:/Projects/MyUE4Game" --dry-run
```

## 解决的 8 类 UE4 大型项目核心冲突

1. **多会话并行改 C++ 互相踩爆 PCH / 抢 UBT 锁**：实行「先改码、待确认再统一增量编译」+ 锁定 4 项编译参数（引擎路径、编译器路径、调试信息开关、共享配置目录）+ Stop Hook 防遗漏提醒。
2. **多引擎副本与运行中 `UE4Editor.exe` 混淆**：强制用 `.uhtmanifest` 交叉校验引擎根路径、用进程命令行校验打开的 `.uproject`，严禁强杀正在锁定 `.uasset` 的编辑器。
3. **误提交 Cook 产物、打包成品、凭据与损坏的 Git LFS 指针**：`.githooks/pre-commit` 在暂存区级机械拦截 `Saved/`、`Intermediate/`、`*.pak`/`*.apk`/`*.keystore`、孤立 `.uexp`/`.ubulk` 及未拉取的 LFS 指针，并附带 4 个 LFS 转发钩子避免 `core.hooksPath` 破坏大文件推送。
4. **`PreBuildSteps` / `.Build.cs` / 全局头文件修改引发连锁重编**：明确 `.uproject` 的 `PreBuildSteps` 按宿主平台触发规则、模板与实际 `Build.cs` 同步规范，以及全局 UI 枚举/公共头文件预留策略。
5. **移动端热更 Pak 优先级溢出与跨平台 Cook 混用**：规范 8 位日期批次命名防 `int32` 溢出、区分可跨端共用原始表与禁止混用的 ETC2/ASTC Cook 产物、明确覆盖层目录白名单。
6. **Android 11+ 分区存储（Scoped Storage）静默写入失败**：禁止运行时持久化直接使用 `FPaths::ProjectSavedDir()`，统一抽象应用专属外部沙盒路径。
7. **跨机器构建“口头成功”与验证失真**：严格划分「开发提交 / 发布候选 / 线上发布」三阶段边界，强制区分“编译通过 / 打包成功 / 真机验收”。
8. **团队交付与追踪断层**：统一 Git Commit「完成任务列表」格式与面向策划/测试的一句话版本变更播报模板。
