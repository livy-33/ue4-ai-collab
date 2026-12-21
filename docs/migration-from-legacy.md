# 既有 UE4 项目接入与 v1.0 升级

在套件根目录运行下列 CLI 命令，把 `E:/Projects/MyUE4Game` 换成实际项目根目录。先查看目标项目的 `git status --short`，保留现有改动，尤其是已有的 AI 规则、设置和 Git 钩子。

## 1. 选择接入方式

**已有 `ue4-collab.config.json`** 的项目执行同步预览。

```bash
node ./bin/ue4-collab.mjs sync --target "E:/Projects/MyUE4Game" --dry-run
```

`sync` 按当前模板递归补齐旧配置缺少的字段，保留已有设置和数组，必要时更新较低的 `schemaVersion`。它默认根据 `.githooks/` 和 `.agents/hooks/` 目录是否存在决定是否同步对应组件。

**首次接入** 的项目执行初始化预览。

```bash
node ./bin/ue4-collab.mjs init --target "E:/Projects/MyUE4Game" --name MyUE4Game --ue 4.27.2 --dry-run
```

两条命令都支持 `--with-githooks`、`--with-agent-hooks` 显式加入组件，或用 `--no-githooks`、`--no-agent-hooks` 跳过本次写入。跳过不会卸载已有的钩子。确认预览后去掉 `--dry-run` 执行。已有配置的项目请勿用 `init --force` 升级，该命令会按初始化参数重新生成配置。

## 2. 处理预览中的冲突

v1.1.0 开始使用 `.agents/.ue4-collab-manifest.json` 记录生成文件的 SHA-256 摘要。比较时统一换行，忽略 `AGENTS.md` 项目自定义区的正文。v1.0 没有这份清单，首次同步时与当前模板一致的文件可直接纳入管理，有差异的文件需要核对。

| 输出 | 含义和处理 |
| --- | --- |
| `CREATE` / `UPDATE` | 创建缺失文件或更新可安全替换的文件。 |
| `MERGE` | 更新项目配置或合并钩子设置。检查合并结果及工具权限。 |
| `CONFLICT` | 同名文件与模板不同，且缺少旧记录或有本地改动。默认跳过该文件并返回状态码 1，其他文件仍会处理。 |
| `SKIP` | Agent 钩子脚本有冲突，暂不修改 Claude Code 和 AGY 的注册设置。先处理脚本冲突，再同步。 |
| `DELETE` | 此次同步范围内不再生成的托管文件，内容未被修改，执行时会删除。缩减 `tools` 也可能触发清理。 |
| `KEEP` | 不再生成的旧文件存在本地改动，保留文件并停止托管。 |

若需要保留本地规则，可把项目差异迁移到下一节的自定义区，然后仅将确认可替换的冲突文件移到仓库外备份，再运行 `sync`。首次执行 `init` 即使出现冲突，也可能已创建配置，后续请改用 `sync`。

若**全部冲突文件**均可替换，可先执行 `sync --target "E:/Projects/MyUE4Game" --force --dry-run`，核对文件列表后再去掉 `--dry-run`。强制覆盖会将冲突原件备份到相邻的 `*.ue4-collab.bak`，同名备份已存在时用数字后缀区分。请勿提交备份。出现冲突时不要直接启用新脚本，避免新旧版本混用。

`ue4-collab.config.json`、`.claude/settings.json` 和 `.agents/hooks.json` 是合并型文件，独立于内容摘要管理。待合并的 JSON 应为有效对象，不支持注释。预检出错时先修复文件，`--force` 不能跳过解析。托管路径也会做预检。旧项目若以符号链接共用 Skills 目录，请先核对链接指向和内容，再改用独立目录。

## 3. 分开维护项目约定和本机配置

- 项目名、主模块、编辑器目标、平台与 `tools` 写入 `ue4-collab.config.json`。调整后执行 `sync`。若使用固定覆盖层，检查 `gitGuard.overlayDir`，具体目录规则见[兼容说明](multi-tool-compatibility.md)。
- 引擎补丁、会重写 `*.Build.cs` 的 `PreBuildSteps`、热更渠道等团队约定，放在 `AGENTS.md` 现有的 `<!-- ue4-collab:project-custom-start -->` 与 `<!-- ue4-collab:project-custom-end -->` 之间。较长的说明可单独成文，从自定义区引用。直接修改生成的规则或 Skills 会在下次同步时触发冲突。
- 复制 `.agents/rules/local-environment.template.md` 为 `.agents/rules/local-environment.md`，记录本机引擎路径和工具链版本。建议将后者与 `*.ue4-collab.bak` 加入目标项目的 `.gitignore`，避免提交个人信息。密钥和签名口令应单独保管。

## 4. 安装、检查和交接

若团队使用 `core.autocrlf`，建议合并以下设置到目标仓库的 `.gitattributes`，让 POSIX 钩子在 Windows 上也以 LF 检出。

```gitattributes
.githooks/* text eol=lf
.githooks/*.ps1 text eol=crlf
```

1. 确认 LFS 设置，按[安装说明](../README.md#在目标项目中启用-git-钩子)在目标仓库运行对应脚本。每个本地克隆都需设置一次 `core.hooksPath`。
2. 在套件根目录运行 `node ./bin/ue4-collab.mjs doctor --target "E:/Projects/MyUE4Game"`。核对 `WARN` 和 `FAIL`，特别留意旧版钩子注册、Skills 副本差异和本地改动。
3. 在目标仓库检查 `git status --short` 和 `git diff`，按路径暂存配置、托管清单、生成文件及团队自定义规则。确认暂存内容未包含个人设置或备份，再提交给团队。
