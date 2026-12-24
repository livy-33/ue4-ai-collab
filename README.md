# ue4-ai-collab — UE4 大型项目跨工具 AI 协作规范套件

> Shared UE4 project rules, reusable Skills and Git/Agent hooks for Codex, Claude Code, Antigravity, Cursor and GitHub Copilot.

让 Codex、Claude Code、Antigravity（AGY）、Cursor 和 GitHub Copilot 在同一个 UE4 仓库里共用编译、资产和提交规范。CLI 在项目根目录生成 `AGENTS.md`，按任务引用 `.agents/rules/` 下的 9 份规则和 `.agents/skills/` 下的 4 个工作流程。团队可以随项目提交这些文件。

**从 v1.0 升级请先用 `sync --dry-run`。** v1.1.0 开始记录生成文件的内容摘要。没有旧记录且与新模板不同的托管文件会被标记为冲突。处理方法见[迁移指南](docs/migration-from-legacy.md)。

## 快速上手

CLI 和 Agent 钩子使用 Node.js 18 及以上版本，无需安装 npm 依赖。Git 钩子需要 Git 和 POSIX shell（Windows 可用 Git for Windows），默认还需要 Git LFS。

先克隆套件并预览即将生成的文件。请把示例路径换成目标 UE4 仓库根目录。

```bash
git clone https://github.com/livy-33/ue4-ai-collab.git
cd ue4-ai-collab
node ./bin/ue4-collab.mjs doctor --self
node ./bin/ue4-collab.mjs init --target "E:/Projects/MyUE4Game" --dry-run
```

确认预览后执行初始化。

```bash
node ./bin/ue4-collab.mjs init --target "E:/Projects/MyUE4Game"
```

`init` 默认从根目录的 `.uproject` 推断项目名，使用 UE 4.27.2，并生成全部工具入口和两类钩子。可用 `--name`、`--ue`、`--module`、`--editor-target`、`--default-platform`、`--overlay-dir` 或 `--tools codex,claude` 指定项目参数。运行 `node ./bin/ue4-collab.mjs --help` 查看选项。

### 在目标项目中启用 Git 钩子

先审阅生成的脚本和 `ue4-collab.config.json`。安装脚本会将本地 `core.hooksPath` 设为 `.githooks`，已有的其他钩子需要先整合。每位成员在自己的 **目标仓库根目录** 运行一次对应命令。

| 环境 | 安装命令 |
| --- | --- |
| Windows PowerShell | `powershell -ExecutionPolicy Bypass -File .githooks\Install-GitHooks.ps1` |
| macOS、Linux、Git Bash | `sh .githooks/install-githooks.sh` |

- **使用 Git LFS** 时，先安装 Git LFS 并配置目标仓库的 `.gitattributes`。套件不会自动迁移资产或创建跟踪规则。四个转发钩子会将 `post-checkout`、`post-commit`、`post-merge` 和 `pre-push` 交给 Git LFS。
- **项目完全不用 Git LFS** 时，将配置中的 `gitGuard.requireLfs` 设为布尔值 `false`，在套件仓库运行下方的 `sync` 后再安装。安装脚本和 `pre-commit` 跳过 LFS 检查，四个转发钩子直接放行。构建残留、交付包、凭据和覆盖层检查仍生效。已有 LFS 资产的项目请保持默认值，以免推送时漏传大文件。

### 同步与体检

修改项目配置或更新套件后，在 **套件仓库** 执行。先查看预览，再决定是否写入。

```bash
node ./bin/ue4-collab.mjs sync --target "E:/Projects/MyUE4Game" --dry-run
node ./bin/ue4-collab.mjs sync --target "E:/Projects/MyUE4Game"
node ./bin/ue4-collab.mjs doctor --target "E:/Projects/MyUE4Game"
```

- 将 `.agents/.ue4-collab-manifest.json` 和生成文件一同提交。同步会更新未改动的文件，保留 `AGENTS.md` 的项目自定义区，清理上游已移除且本地未修改的托管文件。
- 出现 `[CONFLICT]` 时，CLI 跳过该文件并以状态码 1 退出，其他文件仍可能已更新。先核对差异。仅在所有冲突都可覆盖时追加 `--force`，原文件会备份为 `*.ue4-collab.bak`。配置和钩子 JSON 单独合并，解析失败会中止。
- `doctor` 检查规则体积、托管文件变化、Skills 副本差异、钩子脚本与注册情况、Git 钩子换行与启用状态。只有 `FAIL` 会使体检返回非零状态，请另行查看 `WARN`。

## 钩子在什么时候生效

| 时机 | 适用范围 | 行为 |
| --- | --- | --- |
| 会话启动 | Claude Code、AGY | `SessionStart` 提醒规则文件接近或超过字节预算。 |
| 命令执行前 | Claude Code 的 Bash、PowerShell | `PreToolUse` 拒绝全量暂存、跳过提交或推送检查、强杀编辑器等常见命令。UBT、UAT、Cook、`git reset --hard` 和 `git clean -f` 等操作请求确认。 |
| 会话收尾 | Claude Code、AGY | `Stop` 根据源码和本机编辑器模块的修改时间，提醒汇总可能尚未编译的改动。 |
| 提交前 | 已安装 Git 钩子的本地仓库 | `pre-commit` 检查暂存文件路径、规则字节数、Cook 覆盖层配对，并在启用 LFS 时批量检查跟踪属性和指针。 |

命令检查只识别部分常见写法，收尾提醒也不会锁住 UBT。并行开发仍需约定统一编译时机。各工具的注册方式、限制和临时关闭方法见[兼容说明](docs/multi-tool-compatibility.md)。

## 可选安装与开发验证

只需要编译前检、热更 Pak 校验、提交交接和工作区审计这 4 个 Skills 时，可单独安装到个人工具目录。该命令不会向项目写入规则或启用 Git 钩子。

```bash
node ./bin/ue4-collab.mjs install-skills --tools agy,claude,codex --scope global
```

维护套件时，在根目录运行 `npm test`。测试使用 Node.js 自带的测试框架，在临时仓库中验证 CLI、命令判定、Agent 钩子和 Git 提交行为。请安装 Git LFS 以运行完整的 LFS 测试。目录职责与编译、热更、交付工作流见[架构说明](docs/architecture-decision.md)。
