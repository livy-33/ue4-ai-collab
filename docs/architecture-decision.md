# 架构决策与目录职责

## 1. 为什么同时使用项目规则、Skills 和钩子

多人并行修改 UE4 项目时，单个会话很难掌握其他会话的状态。一次使用不同编译参数的 UBT 调用可能使共享的 PCH 缓存失效。一次全量暂存也可能带入别人的资产、签名文件或 Cook 产物。不同 AI 客户端又从不同位置读取项目说明。

| 设计选择 | 适用场景 | 局限 |
| --- | --- | --- |
| 全局安装 Skills | 个人在多个仓库复用编译前检和交付流程 | 随个人环境安装，团队成员可能使用不同版本。日常改代码时未必触发构建相关技能。 |
| 所有规则写入一个项目入口 | 通过 Git 统一下发引擎版本、模块名和团队约定 | 文档过长可能被客户端截断，且文字约定无法直接检查暂存区。 |
| 项目入口引用分领域的规则和 Skills，另配钩子 | 多个客户端共享项目规范，命令执行和提交时可检查常见错误 | 需要维护客户端适配、安装本地 Git 钩子，并在升级时处理本地修改。 |

套件采用第三种方案。将全局协作约定和规则索引留在 `AGENTS.md`，让各工具入口引用同一份正文。默认体积预算给根入口预留 12,000 字节，单份规则超过 20,000 字节时提醒，超过 24,000 字节时体检失败。入口、客户端和 Git 钩子的具体行为见[兼容说明](multi-tool-compatibility.md)。

## 2. 修改哪个文件

| 套件源文件 | 目标项目中的位置或用途 |
| --- | --- |
| [CLI](../bin/ue4-collab.mjs) | `init`、`sync`、`install-skills` 和 `doctor`。版本来自 `package.json`。 |
| [项目配置模板](../templates/ue4-collab.config.json) | `ue4-collab.config.json`，记录引擎、模块、工具、覆盖层及交付约定。 |
| [入口模板](../templates/AGENTS.md) 与 [适配器](../templates/adapters/) | `AGENTS.md`，以及 Claude Code、AGY、Cursor、Copilot 的入口或钩子配置。 |
| [领域规则](../templates/rules/) | `.agents/rules/`，提供按任务查阅的构建、资产、UI 和排错说明。 |
| [Skills](../skills/) | `.agents/skills/` 与可选的 `.claude/skills/` 副本。 |
| [Agent 钩子](../templates/hooks/) | `.agents/hooks/`，包括会话事件脚本、命令判定和共享的协议与路径处理。 |
| [Git 钩子](../templates/githooks/) | `.githooks/`，包括提交检查、由同一模板生成的 4 个 LFS 转发钩子及两种安装脚本。 |

通用规则在套件中修改，再运行 `sync` 更新各项目。团队约定写入项目配置或 `AGENTS.md` 自定义区，本机路径放到单独的 `local-environment.md`。同步依据清单里的内容摘要判断文件是否被手动修改，避免新模板直接覆盖团队的工作。详见[迁移指南](migration-from-legacy.md)。

## 3. UE4 工作流

- **并行开发与构建**。修改高扇出头文件前先检索 `#include` 影响面并向用户预警；修改 C++ 后汇总待编译文件，确认目标平台后再统一执行增量编译（支持通过 `defaultBuildPlatform` 将默认构建目标设为移动端、宿主编辑器按需编译）。核对引擎根目录、编译器路径、调试信息开关、共享 UBT 配置目录（建议关闭自适应 Unity）与固定持久化 `TEMP`/`TMP`。若 `PreBuildSteps` 会复制 `*.Build.cs`，同时检查源模板。运行编辑器时核实进程对应的 `.uproject`，避免把另一个副本的结果当作当前项目验收。参见[多会话协作](../templates/rules/multi-session-collab.md)及 [Win64](../templates/rules/build-win64.md)、[Android](../templates/rules/build-android.md)、[iOS](../templates/rules/build-ios.md) 规则。
- **源资产与热更**。区分 `Content/` 源资产、内置覆盖层和交付包。按目标平台分别 Cook，纯原始表数据包可按项目规则评估跨端复用。交付前检查 Pak 的完整性、挂载点、文件清单和解包内容。参见[热更与覆盖层](../templates/rules/assets-hotfix-pak.md)、[策划表同步](../templates/rules/data-table-sync.md)和 [UI 与字体](../templates/rules/ui-and-fonts.md)。
- **验收与交接**。分开记录开发提交、发布候选和线上发布。明确写出实际运行的静态检查、编译、打包与真机测试，以及待验证项。参见[排错与交接](../templates/rules/troubleshooting-and-handoff.md)。

## 4. 如何验证套件

在套件根目录运行 `npm run doctor:self` 和 `npm test`。[测试](../test/)使用临时项目验证同步冲突、命令判定、钩子输入输出及真实 Git 提交。[CI](../.github/workflows/ci.yml) 配置在 Linux、macOS 和 Windows 上运行 Node.js 24，并在 Linux 上覆盖 Node.js 18。Linux 作业用 ShellCheck 检查生成的 POSIX 脚本，Windows 作业验证 PowerShell 安装脚本。以上测试不需要安装 UE4，也不验证某个游戏项目能否编译或运行。
