# 主流 AI 编程工具接入与兼容矩阵

本框架以 **`AGENTS.md` + `.agents/`** 为唯一真源，通过轻量薄桥接层适配市面上主流 AI 开发工具。

## 1. 能力支持矩阵

| 工具 | 常驻入口 | 按需规则发现 | Skills 目录 | 生命周期 Hooks | 本框架自动适配方式 |
| --- | --- | --- | --- | --- | --- |
| **OpenAI Codex** | `AGENTS.md`（层级向上发现） | 按 `AGENTS.md` 索引表按需读取 `.agents/rules/*.md` | `.agents/skills/*/SKILL.md`（原生读 `agents/openai.yaml`） | 依赖 `.githooks/` 机械兜底 | 原生零转换直接生效 |
| **Claude Code** | `CLAUDE.md`（用 `@AGENTS.md` 引用） | `.claude/rules/` 或按 `AGENTS.md` 索引按需读 `.agents/rules/` | `.claude/skills/*/SKILL.md`（项目） / `~/.claude/skills/`（全局） | `.claude/settings.json`（`Stop` / `PreToolUse` / `SessionStart`） | `init` 自动生成 `CLAUDE.md`、`settings.json` 钩子片段并同步 `.claude/skills/` |
| **Antigravity (AGY)** | `AGENTS.md`（单文件硬上限 `24,000 B`） | 原生支持 `.agents/rules/*.md`（`trigger: model_decision`） | `.agents/skills/*/SKILL.md`（项目） / `~/.gemini/config/skills/`（全局） | `.agents/hooks.json`（`Stop` / `PreToolUse` / `SessionStart`） | 原生发现，CLI `doctor` 强制巡检 `< 24 KB` 上限 |
| **Cursor** | `.cursor/rules/*.mdc` + 支持 `AGENTS.md` | `.cursor/rules/` 或按索引读取 `.agents/rules/` | 按需遵循 `SKILL.md` | 依赖 `.githooks/` | `init` 生成 `alwaysApply: true` 的薄桥接 `.mdc` |
| **GitHub Copilot** | `.github/copilot-instructions.md`（新版本亦支持 `AGENTS.md`） | 按指引按需读取 `.agents/rules/` | 按需遵循 `SKILL.md` | 依赖 `.githooks/` | `init` 生成薄桥接 `copilot-instructions.md` |

## 2. 跨工具关键差异与规避策略

### 2.1 规则文件体积上限（24 KB 陷阱）
- Antigravity 会对超过 **24,000 bytes** 的规则文件按行截断尾部内容；若把重要红线写在文件末尾，AI 会完全看不到。
- **对策**：根 `AGENTS.md` 严格控制在 **12 KB 以内**，每份 `.agents/rules/*.md` 严格控制在 **20 KB 以内**；每次修改规范后运行 `ue4-collab doctor` 自动校验字节数。

### 2.2 Claude Code 与 `AGENTS.md` 的桥接
- Claude Code 默认加载 `CLAUDE.md` 而不是 `AGENTS.md`。
- **对策**：`init` 生成的 `CLAUDE.md` 首行使用 `@AGENTS.md`（Claude Code 原生文件导入语法），让 Claude 自动载入同一份真源，避免手动同步两份大文档。

### 2.3 双协议 Agent Hooks（AGY vs Claude Code）
- Antigravity 与 Claude Code 都支持 `Stop` 生命周期钩子，但输入/输出 JSON 字段略有差异：
  - **AGY**：输入包含 `terminationReason`、`continuationActive`、`artifactDirectoryPath`、`workspacePaths`；阻止结束返回 `{"decision":"continue","reason":"..."}`，放行返回 `{"decision":"allow"}`。
  - **Claude Code**：输入包含 `hook_event_name`、`stop_hook_active`、`session_id`、`cwd`；阻止结束返回 `{"decision":"block","reason":"..."}`，放行返回 `{}`（退出码 0）。
- **对策**：本框架提供的 `.agents/hooks/check-deferred-build.mjs` 自动检测 stdin JSON 的字段特征（`stop_hook_active` / `hook_event_name` vs `terminationReason` / `continuationActive`），同一份脚本同时服务 AGY 和 Claude Code，且内置防循环去重与 fail-open 保护（任何异常均静默放行，不阻塞正常开发）。

### 2.4 Skills 同步策略
- `.agents/skills/` 是 Codex 与 AGY 的原生路径；Claude Code 默认扫描 `.claude/skills/`。
- `ue4-collab init` / `sync` 在包含 `claude` 目标时，会自动将 `.agents/skills/` 同步复制到 `.claude/skills/`（避免 Windows 无管理员权限创建符号链接失败，也确保 Git 跨平台检出一致）。
- 若开发者个人希望在所有项目全局启用通用技能，可执行：
  ```bash
  node ./bin/ue4-collab.mjs install-skills --tools agy,claude,codex --scope global
  ```
  对应默认全局路径：
  - **AGY**：`~/.gemini/config/skills/`
  - **Claude Code**：`~/.claude/skills/`
  - **Codex**：`~/.codex/skills/`

### 2.5 最低公共分母：`.githooks/`
无论团队成员使用的是哪一款 AI 工具（哪怕未来换成新工具，或是人工操作），只要按规范执行一次 `.githooks` 安装，所有提交都会经过同一套 POSIX `pre-commit` 与 Git LFS 转发钩子检查，从底层彻底杜绝脏提交和大文件漏传。
