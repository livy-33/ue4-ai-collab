# 工具接入与钩子行为

## 1. 套件为各工具生成的文件

所有项目都获得 `AGENTS.md`、`.agents/rules/` 和 `.agents/skills/`。下表列出启用对应工具及 Agent 钩子时套件写入的适配内容。工具实际加载哪些文件，还取决于客户端版本和项目设置。

| 工具标识 | 项目入口 | 项目 Skills | 套件注册的 Agent 事件 |
| --- | --- | --- | --- |
| `codex` | `AGENTS.md` | `.agents/skills/` | 无 |
| `claude` | `CLAUDE.md` 通过 `@AGENTS.md` 引用根入口 | `.claude/skills/` 副本 | `.claude/settings.json` 中的 `SessionStart`、`PreToolUse`、`Stop` |
| `agy` | `AGENTS.md` 和 `.agents/rules/` | `.agents/skills/` | `.agents/hooks.json` 中的 `SessionStart`、`Stop` |
| `cursor` | `.cursor/rules/ue4-collab.mdc` | 按入口指引读取 | 无 |
| `copilot` | `.github/copilot-instructions.md` | 按入口指引读取 | 无 |

Claude Code 的命令使用 `$CLAUDE_PROJECT_DIR` 定位脚本。升级时 CLI 会合并钩子配置，替换旧版的相对路径调用，保留其他设置和无关钩子。若原有 `CLAUDE.md` 与模板冲突，需确认其已包含 `@AGENTS.md`。参见[迁移指南](migration-from-legacy.md)。

## 2. 会话内的检查

### 执行前确认及拒绝

Claude Code 的 `PreToolUse` 钩子匹配 Bash 和 PowerShell。脚本读取 `tool_input.command`，识别常见的引号、命令连接符和部分包装程序。一条命令命中多个规则时采用最严格的结果。

| 结果 | 命令示例 |
| --- | --- |
| `deny`，拒绝 | `git add .`、`git add -A`、`git commit -n`、`git push --no-verify`、`taskkill /F /IM UE4Editor.exe` |
| `ask`，请求确认 | 引擎 `BatchFiles/Build.bat`、`UnrealBuildTool`、`RunUAT`、`UE4Editor-Cmd -run=Cook`、`git reset --hard`、`git clean -f` |
| 不干预 | `git status`、`git add -- Source/Demo/Foo.cpp` |

变量展开、外部脚本和间接调用可能无法识别，脚本内部异常时默认放行。该检查用于减少误操作，不能提供安全隔离。若需要临时关闭命令检查，请在**启动 Claude Code 的父进程**中设置环境变量 `UE4_COLLAB_GUARD=off`。取消变量并重启客户端即可恢复。该开关不影响其他 Agent 事件和 Git 钩子。

### 规则体积与编译提醒

- `SessionStart` 检查 `AGENTS.md` 和 `.agents/rules/*.md`。默认超过 20,000 字节提醒，超过 24,000 字节警告。可用 `hooks.ruleBudgetWarnBytes`、`hooks.ruleBudgetMaxBytes` 配置。修改上限后需执行 `sync` 更新 Git 钩子。另有 `doctor` 对入口文件超过 12,000 字节提前提醒。
- `Stop` 从 Git 根目录检查 `Source/` 下已修改和未跟踪的源码，支持中文、空格和子目录会话。它对比当前宿主 `Binaries/Win64`、`Binaries/Mac` 或 `Binaries/Linux` 下最近更新的编辑器模块（含带数字后缀的热重载产物）、目标平台产物（当 `platforms` 或 `defaultBuildPlatform` 包含 `Android` 时自动涵盖 `Binaries/Android/*.so`）及 `hooks.deferredBuildBinaries` 中登记的额外产物路径。找不到任何产物时，相关改动会列入待编译清单；当 `defaultBuildPlatform` 非 `HostEditor` 时，提醒文案也会提示宿主编辑器仅按需编译并优先读取对应平台的 `uhtmanifest`。时间戳只能用于估计，单个模块更新可能掩盖其他模块的改动，实际编译结果仍需从构建日志核实。
- 同一会话的重复提醒通过独立状态文件去重。钩子不会自动启动编译或持有跨会话锁。将 `hooks.deferredBuild` 设为 `false` 可关闭收尾提醒。需要提醒时，Claude Code 收到 `block`，AGY 收到 `continue`。正常结束时分别返回 `{}` 和 `{"decision":"allow"}`。

## 3. 项目和全局 Skills

项目中的两份 Skills 都由套件的 `skills/` 生成。选择 `claude` 后，`doctor --target` 会比较 `.agents/skills/` 与 `.claude/skills/` 内的文件名、内容摘要，报告单边缺失或被修改的文件。若存在本地修改，先核对差异再同步。

只安装 Skills 时可用 `install-skills --scope project --target <项目路径>`，或用 `install-skills --scope global` 安装到个人目录。默认安装目标为 `~/.codex/skills/`、`~/.claude/skills/` 和 `~/.gemini/config/skills/`。用 `--tools` 选择对应工具。项目安装共用项目清单，全局安装在各目录维护 `.ue4-collab-skills-manifest.json`。两者都支持 `--dry-run` 和冲突保护。

## 4. Git 与覆盖层检查

本地 Git 钩子独立于 AI 客户端。安装后可用 `sh .githooks/install-githooks.sh --check-only` 或 PowerShell 脚本的 `-CheckOnly` 检查本机配置。未安装或绕过本地钩子时，仓库仍需依靠评审和服务端检查。

- `gitGuard.requireLfs` 默认为 `true`。提交时批量检查二进制资产的 LFS 跟踪属性、暂存对象和工作区残留指针。四个事件转发脚本共用 `lfs-forwarder.template`。设为 `false` 并运行 `sync` 后，安装脚本、提交检查和事件转发均跳过 LFS 部分。
- `gitGuard.overlayDir` 为空时禁止提交 `.uexp` 和 `.ubulk`。设置后，只允许在该目录内提交这些产物。以 `Packaging/Overlay` 和项目 `Demo` 为例，`Packaging/Overlay/Demo/Content/Items/A.uasset` 必须有同目录的 `A.uexp` 和对应的 `Content/Items/A.uasset` 源文件。删除时同样要检查是否遗留孤立文件。
- 覆盖层中的 `BluePrints/UI/`、`*_WB.uasset` 和 `*_WB.uexp` 受内置规则限制。目前模板直接定义这些匹配式，单独编辑配置中的模式数组不会改写校验逻辑。
