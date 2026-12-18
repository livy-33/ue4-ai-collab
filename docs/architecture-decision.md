# 架构选型决策：项目注入 vs Skills vs 混合三层最优解

## 1. 核心问题定义

在大型 UE4 项目（通常包含数十万行 C++、上万个二进制 `.uasset`/`.umap`、定制或补丁引擎、多平台 Cook/打包链路与多人并行分支）中，引入 Codex、Claude Code、Antigravity（AGY）、Cursor、Copilot 等多种 AI 工具时，真正的痛点不是“AI 不会写 UE4 代码”，而是**多开发者、多 AI 会话并行操作带来的隐性冲突**：

- 会话 A 刚改完业务 C++，会话 B 顺手用不同参数跑了 `UnrealBuildTool.exe`，导致共享 `PCH` / `.obj` 被清空、触发 150+ Unity 文件全量重编并锁死工作区；
- 某位成员的 AI 用了 `git add .`，把 `Saved/Cooked/*.uexp`、本地 `OptionFile.dat`、`*.pak` 或未拉取的 Git LFS 文本指针提交进分支，拖垮整组；
- 某成员电脑开了另一个历史副本的 `UE4Editor.exe`，AI 误以为是当前仓库而做验收，或直接强杀进程导致策划未保存的蓝图丢失；
- 不同成员使用的 AI 工具不同（有人用 Codex，有人用 Claude Code，有人用 AGY），如果规则散落或各自手写一份 `CLAUDE.md` / `AGENTS.md`，几周后必然漂移打架。

基于以上痛点，我们对三种主流组织形态进行对比。

---

## 2. 三种形态深度对比

### 方案 A：纯 Skills 形态（仅以 Skill 包分发）

**机制**：所有规范打包为 `SKILL.md` 放入 `~/.codex/skills`、`~/.claude/skills`、`~/.gemini/config/skills` 或项目 `.agents/skills/`，依赖模型在认为相关时按需读取（Progressive Disclosure）。

- **优点**：不占常驻上下文 Token；适合封装多步骤 Runbook 和配套脚本。
- **致命缺陷（为何不能作为唯一载体）**：
  1. **无法保障“无条件红线”生效**：当开发者只让 AI “修一个背包排序空指针”时，AI 不会主动触发 `ue4-build-rules` 或 `ue4-git-hygiene` 技能，却可能在改完代码后“好心”自动运行 UBT 或执行 `git add .`，直接引发冲突。
  2. **缺乏仓库级强制版本同步**：全局安装的 Skill 存在本机用户目录下，新成员 `git clone` 仓库后不会自动获得，团队更新某条红线（如新增覆盖层禁区或升级签名指纹）时无法随 Git Pull 自动生效。
  3. **无法表达项目专属事实**：每个 UE4 项目的模块名、引擎版本、热更 Pak 命名正则、Overlay 路径、策划表路径都不一样，纯全局 Skill 只能写泛泛的建议，落地约束力弱。

### 方案 B：纯项目注入（仅往仓库放规则文档）

**机制**：把全部 UE4 规范写进目标仓库的 `AGENTS.md` / `CLAUDE.md` 中，每次会话全量注入。

- **优点**：随 Git 同步，全员一致，打开会话即生效。
- **致命缺陷**：
  1. **触发工具截断与注意力稀释**：例如 Antigravity 对单个常驻规则文件有 **24,000 字节（24 KB）硬截断上限**及 20,000 token 聚合预算；过长的规则不仅末尾会被静默丢弃，还会抬高所有工具的首字延迟（TTFT）并稀释模型对关键红线的遵循率。
  2. **跨工具入口分裂**：Codex 和 AGY 原生读 `AGENTS.md`，但 Claude Code 默认读 `CLAUDE.md`（不自动读 `AGENTS.md`），Cursor 偏好 `.cursor/rules/*.mdc`，Copilot 读 `.github/copilot-instructions.md`。如果分别复制粘贴，维护成本高且必然漂移。
  3. **缺少可执行闭环与机械硬拦截**：文档属于“软约束”，模型在长会话压缩或复杂工具调用中仍可能遗忘某条检查（如提交了 `.uexp` 或漏拉 LFS 指针），必须配合机械脚本兜底。

### 方案 C：混合分层架构（项目薄注入 + 标准化 Skills + 机械 Hooks + 跨工具适配器）✅ **最优解**

将“必须每次无条件遵守的约束”与“按任务触发的复杂流程”彻底解耦，并加上确定性的机械防线：

| 层级 | 载体 | 加载方式 | 职责边界 | 体积/开销 |
| --- | --- | --- | --- | --- |
| **L1 常驻薄入口** | 仓库根 `AGENTS.md` + 各工具薄桥接（`CLAUDE.md` 等） | 每次会话必载 | 仅放不可妥协的全局防冲突红线 + L2 路由索引表 | 严格 `< 12 KB`（远低于 24 KB 截断线） |
| **L2A 领域规则** | `.agents/rules/*.md`（含 `trigger: model_decision`） | 按任务路由读取 | Win64/Android/iOS 构建细节、热更/覆盖层、策划表、UI/字体、跨机排错 | 每文件严格 `< 20 KB` |
| **L2B 可执行技能** | `.agents/skills/*/SKILL.md`（兼支持全局安装） | 渐进式按需触发 | 高频多步工作流：编译前检、Pak 四步校验、提交与交接审计、工作区体检 | 仅激活时加载 |
| **L3 机械门禁** | `.githooks/` + `.agents/hooks/`（AGY/Claude 兼容） | 确定性脚本触发 | 提交前拦截脏文件/LFS 指针/覆盖层越界；会话收尾提醒延迟汇总编译 | 0 常驻 Token，毫秒级运行 |

---

## 3. 单一真源（SSOT）与多工具零漂移设计

为了同时适配 Codex、Claude Code、Antigravity、Cursor、Copilot 而不产生多份互相矛盾的文档，本框架严格遵守 **Single Source of Truth（唯一真源）** 原则：

1. **所有正文只维护在 `AGENTS.md`、`.agents/rules/`、`.agents/skills/` 三处**；
2. **`CLAUDE.md` 不抄写规则正文**，仅通过 Claude Code 原生的 `@AGENTS.md` 导入语法引用根入口，并补充 10 行以内 Claude 专属路由说明（指向 `.agents/rules/` 与 `.claude/skills/`）；
3. **`.cursor/rules/ue4-collab.mdc` 与 `.github/copilot-instructions.md`** 同样只做极薄桥接，指示代理以 `AGENTS.md` 为最高准则并按其路由表读取 `.agents/rules/`；
4. **Skills 双模式分发**：
   - 项目内注入到 `.agents/skills/`（Codex、AGY 原生发现；Claude Code 通过 `.claude/skills/` 同步副本或符号链接发现）；
   - 也支持通过 `ue4-collab install-skills --scope global` 安装到个人机器全局目录，便于在尚未改造的旧 UE4 仓库临时使用；
5. **CLI 体检（`ue4-collab doctor`）**：自动检查所有规则文件是否超过 24,000 字节、桥接文件是否完整、`.githooks` 是否启用且为 LF 换行、JSON 钩子是否合法，从工程层面防止文档腐化。

## 4. 本机快照与团队规范解耦原则

大型 UE4 团队的常见反模式是把“某台构建机的绝对路径（如 `D:\UE418Compat`、`C:\Users\Alice\...`）”直接写死进团队规则里，导致其他同事和 CI 机器上的 AI 误用路径。

本框架将信息严格拆分为两类：
- **团队共享契约（入库，所有机器一致）**：`AGENTS.md`、`ue4-collab.config.json`、`.agents/rules/*.md`（不含个人路径）、`.agents/skills/`、`.githooks/`；
- **本机路径与工具链快照（按模板在本地维护，或明确标为有日期的单机快照）**：`.agents/rules/local-environment.md`（建议加入 `.gitignore` 或明确按机器名区分），且所有构建命令优先从 `.uhtmanifest`、环境变量或本机快照动态核验，绝不跨机盲抄路径。
